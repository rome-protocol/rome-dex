// usd.mjs — the dollar text and arithmetic the screens share (UsdValue, the liquidity and concentrated-pool screens).
// The price itself comes from the one USD rule (lib/poolPrice.mjs, served by /api/price, read with usePrice).

/** "$1,234.50", "$0.00", "<$0.01". */
export function fmtUsd(v) {
  if (v === 0) return "$0.00";
  if (v > 0 && v < 0.01) return "<$0.01";
  return `$${v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** USD of a raw amount at `price` (a number or null). null when the price or the amount is missing. */
export function usdOf(price, raw, dec) {
  if (price == null || !(price > 0) || raw == null) return null;
  const n = Number(raw) / 10 ** dec;
  return Number.isFinite(n) ? n * price : null;
}

/** "≈ $x" or "" when there is no figure. */
export function approxUsd(v) {
  return v == null || !Number.isFinite(v) ? "" : `≈ ${fmtUsd(v)}`;
}

/** Sum of dollar figures; null unless every part is known (a total that leaves one side out would be wrong). */
export function sumUsd(...parts) {
  return parts.every((p) => p != null && Number.isFinite(p)) ? parts.reduce((s, p) => s + p, 0) : null;
}

/** A unit price: "$93.00", "$0.30", and for a cheap token "$0.0031" (two significant digits, never "<$0.01"). */
export function fmtUsdPrice(v) {
  if (!Number.isFinite(v) || v <= 0) return "";
  return v >= 0.01 ? fmtUsd(v) : `$${Number(v.toPrecision(2))}`;
}
