import { arrayUnion, doc, updateDoc } from "firebase/firestore";
import { getMessaging, getToken, isSupported } from "firebase/messaging";
import app, { db } from "../firebase/config";

export type PushState = "unsupported" | "unconfigured" | "default" | "denied" | "granted";

const e = import.meta.env;

/** Current state without prompting. */
export async function getPushState(): Promise<PushState> {
  if (typeof window === "undefined" || !("Notification" in window)) return "unsupported";
  if (!(await isSupported().catch(() => false))) return "unsupported";
  if (!e.VITE_FIREBASE_VAPID_KEY) return "unconfigured";
  return Notification.permission as PushState;
}

/**
 * Registers this browser for "new order" pushes and stores the token on users/{uid}.fcmTokens
 * (firestore.rules lets a user update only that field on their own doc).
 * Pass askPermission=true only from a click handler — browsers require a user gesture.
 */
export async function registerWebPush(uid: string, askPermission: boolean): Promise<PushState> {
  const state = await getPushState();
  if (state === "unsupported" || state === "unconfigured" || state === "denied") return state;

  if (Notification.permission === "default") {
    if (!askPermission) return "default";
    const result = await Notification.requestPermission();
    if (result !== "granted") return result as PushState;
  }

  // Config goes in the query string so the service worker needs no hard-coded keys.
  const qs = new URLSearchParams({
    apiKey: e.VITE_FIREBASE_API_KEY,
    authDomain: e.VITE_FIREBASE_AUTH_DOMAIN,
    projectId: e.VITE_FIREBASE_PROJECT_ID,
    storageBucket: e.VITE_FIREBASE_STORAGE_BUCKET,
    messagingSenderId: e.VITE_FIREBASE_MESSAGING_SENDER_ID,
    appId: e.VITE_FIREBASE_APP_ID,
  });
  const registration = await navigator.serviceWorker.register(`/firebase-messaging-sw.js?${qs.toString()}`);

  const token = await getToken(getMessaging(app), {
    vapidKey: e.VITE_FIREBASE_VAPID_KEY,
    serviceWorkerRegistration: registration,
  });
  if (token) await updateDoc(doc(db, "users", uid), { fcmTokens: arrayUnion(token) });
  return "granted";
}
