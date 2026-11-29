"use strict";

/**
 * Cloud Functions for the wholesale-dealer app.
 *
 *  1. applyOrderAdvanceExcess  (callable)
 *     A field agent collects MORE than the new bill (the customer also pays old dues).
 *     The mobile app places the order with advance = bill, then calls this function with the
 *     extra amount. It does what the web admin's Create Order page does in the browser:
 *       - spreads the extra over the customer's older unpaid orders, oldest first
 *       - reduces the customer's outstandingDue
 *       - writes the customer ledger credit + the agent's cash-in-hand entry
 *       - stamps advanceToPreviousDues / advanceAllocations on the new order
 *     It runs with admin rights, so firestore.rules does NOT have to let agents read other
 *     agents' orders or edit paid amounts. It is idempotent per order (safe to retry).
 *
 *  2. notifyNewOrder  (Firestore trigger)
 *     Sends a web-push notification to admin + packing-staff users when an order is created.
 */

const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { onDocumentCreated } = require("firebase-functions/v2/firestore");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { getMessaging } = require("firebase-admin/messaging");

initializeApp();
const db = getFirestore();

// Mumbai. Must match the region used by the mobile app (AppModule.kt) and nothing else cares.
const REGION = "asia-south1";

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const PAYMENT_MODES = ["cash", "upi", "bank", "credit"];
const ORDER_WINDOW_MS = 30 * 60 * 1000; // extra can only be applied within 30 min of the order

// ── Shared checks ────────────────────────────────────────────────────────────

async function loadAllowedUser(uid) {
  const snap = await db.doc(`users/${uid}`).get();
  if (!snap.exists) throw new HttpsError("permission-denied", "No user profile found.");
  const u = snap.data();
  if (u.isActive === false) throw new HttpsError("permission-denied", "Your account is deactivated.");
  if (!["admin", "field_agent", "packing_staff"].includes(u.role)) {
    throw new HttpsError("permission-denied", "Your role cannot do this.");
  }
  // Same read-only lock as firestore.rules → subscriptionOk()
  const tSnap = await db.doc(`tenants/${u.tenantId || "main"}`).get();
  if (tSnap.exists) {
    const t = tSnap.data();
    if (t.subscriptionRequired === true && !(Date.now() < Number(t.subscriptionAccessUntil || 0))) {
      throw new HttpsError(
        "failed-precondition",
        "Subscription expired — the app is read-only. Please contact the admin to renew."
      );
    }
  }
  return u;
}

// Mirrors planSpill() in src/utils/ledger.ts — orders must already be oldest-first.
function planSpill(orders, amount) {
  let remaining = round2(amount);
  const allocations = [];
  for (const { id, data } of orders) {
    if (remaining <= 0.009) break;
    const collected = data.amountCollected || 0;
    const balance = Math.max(0, round2((data.totalAmount || 0) - collected));
    if (balance <= 0.009) continue;
    const applied = Math.min(balance, remaining);
    remaining = round2(remaining - applied);
    allocations.push({
      orderId: id,
      orderNo: data.orderNo || id.slice(0, 8).toUpperCase(),
      amountApplied: round2(applied),
      newAmountCollected: round2(collected + applied),
      // "not physically collected by the delivery agent" (same as the web)
      newAdminCollected: round2((data.adminCollected || 0) + applied),
      totalAmount: data.totalAmount || 0,
    });
  }
  return { allocations, leftover: Math.max(0, remaining) };
}

// ── 1. Old-dues part of an advance ───────────────────────────────────────────

exports.applyOrderAdvanceExcess = onCall({ region: REGION }, async (request) => {
  const uid = request.auth && request.auth.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Please sign in.");

  const { orderId, amount: rawAmount, paymentMode } = request.data || {};
  const amount = round2(rawAmount);
  if (typeof orderId !== "string" || !orderId) throw new HttpsError("invalid-argument", "orderId is required.");
  if (!Number.isFinite(amount) || amount <= 0) throw new HttpsError("invalid-argument", "Amount must be more than 0.");
  if (!PAYMENT_MODES.includes(paymentMode)) throw new HttpsError("invalid-argument", "Invalid payment mode.");

  const me = await loadAllowedUser(uid);

  return db.runTransaction(async (t) => {
    // ── READS ──
    const orderRef = db.doc(`orders/${orderId}`);
    const orderSnap = await t.get(orderRef);
    if (!orderSnap.exists) throw new HttpsError("not-found", "Order not found.");
    const order = orderSnap.data();

    if (order.agentId !== uid) throw new HttpsError("permission-denied", "This is not your order.");
    if (order.status === "cancelled") throw new HttpsError("failed-precondition", "This order is cancelled.");

    // Idempotent: already applied → report success, change nothing (safe retry)
    if (typeof order.advanceToPreviousDues === "number") {
      return { alreadyApplied: true, applied: order.advanceToPreviousDues };
    }

    const age = Date.now() - Date.parse(order.createdAt || "");
    if (!(age > -5 * 60 * 1000 && age < ORDER_WINDOW_MS)) {
      throw new HttpsError(
        "failed-precondition",
        "Too late to add this payment to the order. Ask the admin to record it from the Customers page."
      );
    }
    // The bill itself must already be fully paid by the advance
    if (round2(order.advancePaid || 0) < round2(order.totalAmount || 0) - 0.01) {
      throw new HttpsError("failed-precondition", "The bill must be fully paid before paying old dues.");
    }

    const customerRef = db.doc(`customers/${order.customerId}`);
    const cashRef = db.doc(`agentCashLedger/${uid}`);
    const [custSnap, ordersSnap, cashSnap] = await Promise.all([
      t.get(customerRef),
      t.get(db.collection("orders").where("customerId", "==", order.customerId)),
      t.get(cashRef),
    ]);
    if (!custSnap.exists) throw new HttpsError("not-found", "Customer not found.");

    const liveDue = custSnap.data().outstandingDue || 0;
    if (amount > round2(liveDue) + 0.01) {
      throw new HttpsError(
        "failed-precondition",
        `Amount is more than the shop's outstanding balance (₹${round2(liveDue).toFixed(2)}).`
      );
    }

    const candidates = ordersSnap.docs
      .filter((d) => d.id !== orderId)
      .map((d) => ({ id: d.id, data: d.data() }))
      .filter(({ data }) => data.status !== "cancelled" && round2((data.totalAmount || 0) - (data.amountCollected || 0)) > 0.009)
      .sort((a, b) => String(a.data.createdAt || "").localeCompare(String(b.data.createdAt || "")));

    const spill = planSpill(candidates, amount);

    // ── WRITES ──
    const nowIso = new Date().toISOString();
    const orderNo = order.orderNo || orderId.slice(0, 8).toUpperCase();

    for (const a of spill.allocations) {
      t.update(db.doc(`orders/${a.orderId}`), {
        amountCollected: a.newAmountCollected,
        adminCollected: a.newAdminCollected,
        balanceDue: Math.max(0, round2(a.totalAmount - a.newAmountCollected)),
        lastPaymentAt: nowIso,
        paymentMode,
      });
    }

    const orderUpdate = {
      advanceToPreviousDues: amount,
      advanceAllocations: spill.allocations.map((a) => ({
        orderId: a.orderId,
        orderNo: a.orderNo,
        amountApplied: a.amountApplied,
      })),
      lastPaymentAt: nowIso,
    };
    if (spill.leftover > 0) orderUpdate.advanceToBalance = round2(spill.leftover);
    t.update(orderRef, orderUpdate);

    t.update(customerRef, {
      outstandingDue: Math.max(0, round2(liveDue - amount)),
      updatedAt: nowIso,
    });

    // Customer ledger — one credit row with the breakdown (same shape as the web's entry)
    const allocs = spill.allocations.map((a) => ({ orderId: a.orderId, orderNo: a.orderNo, amountApplied: a.amountApplied }));
    if (spill.leftover > 0) allocs.push({ orderId: "", orderNo: "", amountApplied: round2(spill.leftover) });
    t.set(db.collection(`customers/${order.customerId}/payments`).doc(), {
      type: "advance_collected",
      direction: "credit",
      amount,
      orderId,
      orderNo,
      paymentMode,
      allocations: allocs,
      note: `Previous dues paid with order #${orderNo} (${paymentMode}) — ₹${amount.toFixed(2)} to previous due`,
      createdBy: uid,
      createdByName: me.name || "",
      createdAt: nowIso,
    });

    // Agent's cash in hand (+ entry row), same as the app does for the bill part
    const cashNow = cashSnap.exists ? cashSnap.data().cashInHand || 0 : 0;
    t.set(
      cashRef,
      { agentId: uid, agentName: me.name || "", agentRole: me.role, cashInHand: round2(cashNow + amount) },
      { merge: true }
    );
    t.set(db.collection(`agentCashLedger/${uid}/entries`).doc(), {
      agentId: uid,
      agentName: me.name || "",
      type: "order_advance",
      orderId,
      orderNo,
      amount,
      direction: "in",
      note: `Previous dues collected with order #${orderNo} · ${order.customerName || ""} (${paymentMode.toUpperCase()})`,
      createdBy: uid,
      createdByName: me.name || "",
      createdAt: nowIso,
    });

    return { alreadyApplied: false, applied: amount, allocatedOrders: spill.allocations.length };
  });
});

// ── 2. New-order push for admin + packing staff ──────────────────────────────

const DEAD_TOKEN_CODES = new Set([
  "messaging/registration-token-not-registered",
  "messaging/invalid-registration-token",
]);

exports.notifyNewOrder = onDocumentCreated({ document: "orders/{orderId}", region: REGION }, async (event) => {
  const order = event.data && event.data.data();
  if (!order) return;

  const usersSnap = await db.collection("users").where("role", "in", ["admin", "packing_staff"]).get();
  const targets = []; // { token, uid }
  usersSnap.forEach((d) => {
    const u = d.data();
    if (u.isActive === false) return;
    if (d.id === order.agentId) return; // don't notify whoever placed it
    (Array.isArray(u.fcmTokens) ? u.fcmTokens : []).forEach((token) => {
      if (typeof token === "string" && token) targets.push({ token, uid: d.id });
    });
  });
  if (!targets.length) return;

  const orderNo = order.orderNo || event.params.orderId.slice(0, 8).toUpperCase();
  const title = `New order #${orderNo}`;
  const body = `${order.customerName || "Customer"} · ₹${Math.round(order.totalAmount || 0)}${order.agentName ? " · by " + order.agentName : ""}`;

  for (let i = 0; i < targets.length; i += 500) {
    const chunk = targets.slice(i, i + 500);
    const res = await getMessaging().sendEachForMulticast({
      tokens: chunk.map((c) => c.token),
      notification: { title, body },
      data: { type: "new_order", orderId: event.params.orderId },
      webpush: { fcmOptions: { link: "/orders" } },
    });
    // Drop tokens that are no longer valid so the list doesn't grow forever
    await Promise.all(
      res.responses.map((r, idx) => {
        if (r.success || !r.error || !DEAD_TOKEN_CODES.has(r.error.code)) return null;
        return db.doc(`users/${chunk[idx].uid}`).update({ fcmTokens: FieldValue.arrayRemove(chunk[idx].token) });
      })
    );
  }
});
