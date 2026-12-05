// One ordering rule for category and product names: A → Z, ignoring case, with
// numbers compared by value ("5 KG" before "25 KG"). Works for Tamil names too.
const collator = new Intl.Collator(["en", "ta"], { numeric: true, sensitivity: "base" });

export const compareText = (a?: string, b?: string): number =>
  collator.compare((a || "").trim(), (b || "").trim());

export const sortCategories = (categories: string[]): string[] =>
  [...categories].sort(compareText);

// Category A → Z, then product name A → Z. Uncategorised products go last.
export const compareByCategoryThenName = (
  a: { category?: string; name: string },
  b: { category?: string; name: string },
): number => {
  const ca = a.category || "";
  const cb = b.category || "";
  if (!ca !== !cb) return ca ? -1 : 1;
  // The raw comparison keeps "Rice" and "rice" as two unbroken groups.
  return compareText(ca, cb) || ca.localeCompare(cb) || compareText(a.name, b.name);
};
