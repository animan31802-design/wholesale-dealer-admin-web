import { useState } from "react";
import type { Product } from "../types";
import { useModalKeyboard } from "../hooks/useModalKeyboard";
import {
  PRODUCT_COLUMNS, type ProductColumnKey,
  printProductList, downloadProductListPdf,
} from "../utils/productListPrint";
import { compareByCategoryThenName } from "../utils/categorySort";

const STORAGE_KEY = "productPrintColumns";
const DEFAULT_COLUMNS: ProductColumnKey[] = ["name", "category", "unit", "sellingPrice"];

function loadColumns(): ProductColumnKey[] {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (Array.isArray(saved) && saved.length) return saved;
  } catch { /* storage unavailable or corrupt — use defaults */ }
  return DEFAULT_COLUMNS;
}

export default function ProductPrintModal({ products, isAdmin, filterLabel, onClose }: {
  products: Product[];     // what the page is currently showing, in its sort order
  isAdmin: boolean;
  filterLabel: string;
  onClose: () => void;
}) {
  const available = PRODUCT_COLUMNS.filter((c) => isAdmin || !c.adminOnly);
  const [selected, setSelected] = useState<ProductColumnKey[]>(loadColumns);
  const [title, setTitle] = useState("Product List");
  const [grouped, setGrouped] = useState(true);
  const [orientation, setOrientation] = useState<"auto" | "portrait" | "landscape">("auto");
  const [busy, setBusy] = useState<"" | "pdf" | "print">("");

  // Cost price is never included for non-admins, even if it was saved earlier.
  const columns = available.map((c) => c.key).filter((k) => selected.includes(k));
  const disabled = !!busy || columns.length === 0 || products.length === 0;

  const save = (next: ProductColumnKey[]) => {
    setSelected(next);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  };
  const toggle = (key: ProductColumnKey) =>
    save(selected.includes(key) ? selected.filter((k) => k !== key) : [...selected, key]);

  const run = async (mode: "pdf" | "print") => {
    setBusy(mode);
    try {
      const options = {
        products: grouped ? [...products].sort(compareByCategoryThenName) : products,
        columns,
        title: title.trim() || "Product List",
        subtitle: filterLabel,
        groupByCategory: grouped,
        orientation: orientation === "auto" ? (columns.length > 6 ? "landscape" as const : "portrait" as const) : orientation,
      };
      await (mode === "pdf" ? downloadProductListPdf(options) : printProductList(options));
    } catch (err) {
      console.error(err);
      alert(`Could not ${mode === "pdf" ? "create the PDF" : "print"}. Please try again.`);
    } finally {
      setBusy("");
    }
  };

  useModalKeyboard({ onClose, confirmOnEnter: false });

  const inputCls = "w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-orange-300";

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl p-6 w-full max-w-md shadow-2xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between mb-4">
          <div>
            <h3 className="text-lg font-semibold text-gray-800">Print / Export PDF</h3>
            <p className="text-sm text-gray-500">
              <strong>{products.length}</strong> products{filterLabel ? ` · ${filterLabel}` : ""}
            </p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl">✕</button>
        </div>

        <label className="block text-sm font-medium text-gray-700 mb-1">Title</label>
        <input value={title} onChange={(e) => setTitle(e.target.value)} className={`${inputCls} mb-4`} />

        <div className="flex items-center justify-between mb-2">
          <span className="text-sm font-medium text-gray-700">Columns</span>
          <div className="flex gap-3 text-xs">
            <button onClick={() => save(available.map((c) => c.key))} className="text-orange-600 hover:underline">Select all</button>
            <button onClick={() => save([])} className="text-gray-500 hover:underline">Clear</button>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2 mb-4">
          {available.map((c) => (
            <label key={c.key} className={`flex items-center gap-2 border rounded-lg px-3 py-2 text-sm cursor-pointer ${
              selected.includes(c.key) ? "border-orange-300 bg-orange-50 text-orange-700" : "border-gray-200 text-gray-600"
            }`}>
              <input type="checkbox" checked={selected.includes(c.key)} onChange={() => toggle(c.key)} className="accent-orange-500" />
              {c.label}
            </label>
          ))}
        </div>

        <label className="flex items-center gap-2 text-sm text-gray-700 mb-3 cursor-pointer">
          <input type="checkbox" checked={grouped} onChange={(e) => setGrouped(e.target.checked)} className="accent-orange-500" />
          Group by category
        </label>

        <label className="block text-sm font-medium text-gray-700 mb-1">Page layout</label>
        <select value={orientation} onChange={(e) => setOrientation(e.target.value as typeof orientation)} className={inputCls}>
          <option value="auto">Auto (landscape when more than 6 columns)</option>
          <option value="portrait">A4 Portrait</option>
          <option value="landscape">A4 Landscape</option>
        </select>

        {columns.length === 0 && <p className="text-xs text-red-500 mt-2">Select at least one column.</p>}

        <div className="flex gap-3 mt-5">
          <button onClick={() => run("print")} disabled={disabled}
            className="flex-1 border border-gray-300 text-gray-700 py-2.5 rounded-xl text-sm font-medium hover:bg-gray-50 disabled:opacity-50">
            {busy === "print" ? "Preparing..." : "🖨️ Print"}
          </button>
          <button onClick={() => run("pdf")} disabled={disabled}
            className="flex-1 bg-orange-500 text-white py-2.5 rounded-xl text-sm font-semibold hover:bg-orange-600 disabled:opacity-50">
            {busy === "pdf" ? "Creating PDF..." : "📄 Download PDF"}
          </button>
        </div>
      </div>
    </div>
  );
}
