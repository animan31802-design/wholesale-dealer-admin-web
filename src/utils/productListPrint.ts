// Product list → print / PDF with user-selected columns.
// Pages are laid out as HTML and rendered by the browser, so Tamil text is shaped
// correctly. Print and PDF use the same pages, so both look identical.
import jsPDF from "jspdf";
import html2canvas from "html2canvas";
import { doc, getDoc } from "firebase/firestore";
import { db } from "../firebase/config";
import type { Product } from "../types";
import { NOTO_TAMIL_REGULAR_B64, NOTO_TAMIL_BOLD_B64 } from "./invoiceFonts";

export type ProductColumnKey =
  | "name" | "category" | "unit" | "sellingPrice" | "costPrice"
  | "hsn" | "gst" | "stock" | "slabs" | "barcode";

interface ColumnDef {
  key: ProductColumnKey;
  label: string;
  weight: number;               // relative width
  align?: "right" | "center";
  adminOnly?: boolean;
  value: (p: Product) => string; // "\n" separates lines
}

const num = (n: number | undefined) => parseFloat((n || 0).toFixed(3)).toString();
const money = (n: number | undefined) => `₹${(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

export const PRODUCT_COLUMNS: ColumnDef[] = [
  { key: "name",         label: "Product Name", weight: 28, value: (p) => p.name },
  { key: "category",     label: "Category",     weight: 15, value: (p) => p.category || "—" },
  { key: "unit",         label: "Unit",         weight: 8,  value: (p) => p.unit },
  { key: "sellingPrice", label: "Sell Price",   weight: 11, align: "right", value: (p) => money(p.sellingPrice) },
  { key: "costPrice",    label: "Cost Price",   weight: 11, align: "right", adminOnly: true, value: (p) => money(p.costPrice) },
  { key: "hsn",          label: "HSN",          weight: 10, value: (p) => p.hsn || "—" },
  { key: "gst",          label: "GST",          weight: 9,  align: "center", value: (p) => p.gst === "none" ? "No GST" : `${p.gst}%\n${p.taxInclusive ? "incl." : "excl."}` },
  { key: "stock",        label: "Stock",        weight: 9,  align: "right", value: (p) => p.trackInventory ? num(p.stock) : "—" },
  { key: "slabs",        label: "Price Slabs",  weight: 20, value: (p) => p.priceSlabs?.length
      ? p.priceSlabs.map((s) => `${s.maxQty == null ? `${num(s.minQty)}+` : `${num(s.minQty)}–${num(s.maxQty)}`}: ${money(s.price)}`).join("\n")
      : "—" },
  { key: "barcode",      label: "Barcode",      weight: 14, value: (p) => p.barcode || "—" },
];

export interface ProductListOptions {
  products: Product[];               // already filtered and sorted
  columns: ProductColumnKey[];
  title: string;
  subtitle?: string;                 // active filters
  groupByCategory: boolean;          // requires products to be sorted by category
  orientation: "portrait" | "landscape";
}

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// A4 at 96 dpi
const PAGE = { portrait: { w: 794, h: 1123 }, landscape: { w: 1123, h: 794 } };
const PAD = 32;
const LOGO_PATH = "/ptm_logo.jpeg"; // same logo as the invoices
const LOGO_RATIO = 309 / 337;       // height / width — html2canvas ignores object-fit

async function fetchBusinessName(): Promise<string> {
  try {
    const snap = await getDoc(doc(db, "settings", "business"));
    return (snap.data()?.businessName as string) || "";
  } catch {
    return "";
  }
}

function styles(orientation: "portrait" | "landscape", fontPx: number): string {
  const { w, h } = PAGE[orientation];
  return `
  @font-face { font-family:'NotoTamil'; font-weight:400; src:url('data:font/truetype;base64,${NOTO_TAMIL_REGULAR_B64}') format('truetype'); }
  @font-face { font-family:'NotoTamil'; font-weight:700; src:url('data:font/truetype;base64,${NOTO_TAMIL_BOLD_B64}') format('truetype'); }
  @page { size: A4 ${orientation}; margin: 0; }
  * { box-sizing:border-box; margin:0; padding:0; -webkit-print-color-adjust:exact; print-color-adjust:exact; }
  body { font-family:'NotoTamil',Arial,sans-serif; color:#111; background:#fff; width:${w}px; }
  .page { width:${w}px; height:${h - 1}px; padding:${PAD}px; position:relative; overflow:hidden; background:#fff; page-break-after:always; }
  .page:last-child { page-break-after:auto; }
  .head { display:flex; align-items:center; gap:12px; border-bottom:2px solid #111; padding-bottom:8px; margin-bottom:10px; }
  .logo { display:block; width:60px; height:${Math.round(60 * LOGO_RATIO)}px; }
  .watermark { position:absolute; z-index:2; pointer-events:none; opacity:0.08; width:420px; height:${Math.round(420 * LOGO_RATIO)}px; left:${(w - 420) / 2}px; top:${Math.round((h - 420 * LOGO_RATIO) / 2)}px; }
  .biz { font-size:18px; font-weight:700; }
  .title { font-size:13px; font-weight:700; margin-top:2px; }
  .sub { font-size:10px; color:#555; margin-top:2px; }
  table { width:100%; border-collapse:separate; border-spacing:0; border-top:1px solid #bbb; border-left:1px solid #bbb; table-layout:fixed; font-size:${fontPx}px; line-height:1.4; }
  th, td { border-right:1px solid #bbb; border-bottom:1px solid #bbb; padding:4px 5px 5px; text-align:left; vertical-align:top; overflow-wrap:anywhere; white-space:pre-line; }
  th { background:#eee; font-weight:700; }
  .right { text-align:right; } .center { text-align:center; }
  .cat td { background:#fff3e6; font-weight:700; }
  .foot { position:absolute; left:${PAD}px; right:${PAD}px; bottom:14px; display:flex; justify-content:space-between; font-size:9px; color:#777; }
  `;
}

// html2canvas draws text on a canvas owned by the main document, so the font must
// be registered there too, otherwise words are spaced unevenly.
async function loadFontsInApp(): Promise<void> {
  await Promise.all(([["400", NOTO_TAMIL_REGULAR_B64], ["700", NOTO_TAMIL_BOLD_B64]] as const).map(async ([weight, b64]) => {
    const face = new FontFace("NotoTamil", `url(data:font/truetype;base64,${b64})`, { weight });
    document.fonts.add(await face.load());
  }));
}

// Writes the paginated document into a hidden iframe.
async function buildFrame(opts: ProductListOptions): Promise<HTMLIFrameElement> {
  const cols = PRODUCT_COLUMNS.filter((c) => opts.columns.includes(c.key));
  const { w, h } = PAGE[opts.orientation];
  const fontPx = cols.length > 7 ? 10 : 11;
  const business = await fetchBusinessName();
  const logoUrl = new URL(LOGO_PATH, window.location.origin).href;
  const printedOn = new Date().toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

  const totalWeight = cols.reduce((s, c) => s + c.weight, 0);
  const colgroup =
    `<colgroup><col style="width:36px">` +
    cols.map((c) => `<col style="width:${Math.floor(((w - PAD * 2 - 36) * c.weight) / totalWeight)}px">`).join("") +
    `</colgroup>`;
  const thead =
    `<thead><tr><th class="right">#</th>` +
    cols.map((c) => `<th class="${c.align || ""}">${c.label}</th>`).join("") +
    `</tr></thead>`;
  const header =
    `<div class="head"><img class="logo" src="${logoUrl}" alt=""><div>` +
    (business ? `<div class="biz">${esc(business)}</div>` : "") +
    `<div class="title">${esc(opts.title)}</div>` +
    `<div class="sub">${esc([`${opts.products.length} products`, opts.subtitle, printedOn].filter(Boolean).join("  ·  "))}</div>` +
    `</div></div>`;

  const catRow = (category: string, continued = false) =>
    `<tr class="cat"><td colspan="${cols.length + 1}">${esc(category || "Uncategorised")}${continued ? " (contd.)" : ""}</td></tr>`;

  const rows: { html: string; category: string; isCategory: boolean }[] = [];
  let previous: string | null = null;
  opts.products.forEach((p, i) => {
    const category = p.category || "";
    if (opts.groupByCategory && category !== previous) {
      rows.push({ html: catRow(category), category, isCategory: true });
      previous = category;
    }
    rows.push({
      html: `<tr><td class="right">${i + 1}</td>${cols.map((c) => `<td class="${c.align || ""}">${esc(c.value(p))}</td>`).join("")}</tr>`,
      category, isCategory: false,
    });
  });

  const iframe = document.createElement("iframe");
  iframe.style.cssText = `position:fixed;left:-10000px;top:0;width:${w}px;height:${h}px;border:0;`;
  document.body.appendChild(iframe);
  const frameDoc = iframe.contentDocument!;
  const write = (body: string) => {
    frameDoc.open();
    frameDoc.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(opts.title)}</title><style>${styles(opts.orientation, fontPx)}</style></head><body>${body}</body></html>`);
    frameDoc.close();
  };
  const fontsReady = async () => {
    await Promise.all([
      frameDoc.fonts.load("400 11px NotoTamil", "அ"),
      frameDoc.fonts.load("700 11px NotoTamil", "அ"),
    ]);
    await frameDoc.fonts.ready;
    // Wait for the logos too, so they are never missing from the print or PDF.
    await Promise.all(Array.from(frameDoc.images).map((img) => img.decode().catch(() => {})));
  };

  // Pass 1: lay everything out once to measure row heights.
  write(`<div style="padding:0 ${PAD}px">${header}<table>${colgroup}${thead}<tbody>${rows.map((r) => r.html).join("")}</tbody></table></div>`);
  await fontsReady();
  const headerH = (frameDoc.querySelector(".head") as HTMLElement).offsetHeight + 10;
  const theadH = (frameDoc.querySelector("thead") as HTMLElement).offsetHeight;
  const heights = Array.from(frameDoc.querySelectorAll<HTMLElement>("tbody tr")).map((tr) => tr.offsetHeight);

  // Pass 2: split rows into pages. A category heading never sits alone at a page end.
  const available = h - PAD * 2 - theadH - 12; // 12px keeps clear of the footer
  const pages: string[][] = [[]];
  let used = headerH;
  rows.forEach((row, i) => {
    const needed = heights[i] + (row.isCategory ? heights[i + 1] || 0 : 0);
    if (used + needed > available && pages[pages.length - 1].length) {
      pages.push([]);
      used = 0;
      if (opts.groupByCategory && !row.isCategory) {
        pages[pages.length - 1].push(catRow(row.category, true));
        used += 24;
      }
    }
    pages[pages.length - 1].push(row.html);
    used += heights[i];
  });

  write(pages.map((pageRows, i) =>
    `<div class="page"><img class="watermark" src="${logoUrl}" alt="">${i === 0 ? header : ""}<table>${colgroup}${thead}<tbody>${pageRows.join("")}</tbody></table>` +
    `<div class="foot"><span>${esc(opts.title)}</span><span>Page ${i + 1} of ${pages.length}</span></div></div>`
  ).join(""));
  await fontsReady();
  return iframe;
}

export async function printProductList(opts: ProductListOptions): Promise<void> {
  const iframe = await buildFrame(opts);
  const win = iframe.contentWindow!;
  // Keep the frame alive while the print dialog is open (print() is async on mobile).
  document.querySelectorAll("iframe[data-product-print]").forEach((f) => f.remove());
  iframe.dataset.productPrint = "true";
  win.focus();
  win.print();
}

export async function downloadProductListPdf(opts: ProductListOptions): Promise<void> {
  await loadFontsInApp();
  const iframe = await buildFrame(opts);
  try {
    const { w, h } = PAGE[opts.orientation];
    const pdf = new jsPDF({ orientation: opts.orientation, unit: "mm", format: "a4" });
    const pageW = pdf.internal.pageSize.getWidth();
    const pageH = pdf.internal.pageSize.getHeight();
    const pages = Array.from(iframe.contentDocument!.querySelectorAll<HTMLElement>(".page"));
    for (let i = 0; i < pages.length; i++) {
      const canvas = await html2canvas(pages[i], {
        scale: 2, backgroundColor: "#ffffff", logging: false,
        width: w, height: h - 1, windowWidth: w, windowHeight: h,
      } as Parameters<typeof html2canvas>[1]);
      if (i > 0) pdf.addPage();
      pdf.addImage(canvas.toDataURL("image/jpeg", 0.92), "JPEG", 0, 0, pageW, pageH, undefined, "FAST");
    }
    pdf.save(`product-list-${new Date().toLocaleDateString("en-CA")}.pdf`);
  } finally {
    iframe.remove();
  }
}
