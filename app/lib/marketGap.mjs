// marketGap.mjs: how far a pool's own price is from the market (the oracle prices of its two tokens). Information only.
import { pairOrder } from "./pairName.mjs";

/** A rate as text: 95,911.69 and 59.00 keep cents from 100 up; under 100 it keeps four significant digits (0.003192, 26.29). */
export function fmtRate(n) {
  if (!Number.isFinite(n) || n <= 0) return "—";
  return n >= 100 ? n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : n.toLocaleString("en-US", { maximumSignificantDigits: 4 });
}

/**
 * The line for a pool of A and B, where `bPerA` is the pool's price (how many B one A costs) and `usdA` / `usdB` are the oracle prices.
 * Null when a price is missing or the pool is within 2 % of the market.
 * @returns {{ first: string, second: string, pool: number, market: number, pct: number, dir: "lower" | "higher" } | null}
 */
export function marketGap(a, b, bPerA, usdA, usdB) {
  if (![bPerA, usdA, usdB].every((n) => Number.isFinite(n) && n > 0)) return null;
  const [first, second] = pairOrder(a, b);
  const forward = first === a;
  const pool = forward ? bPerA : 1 / bPerA;
  const market = forward ? usdA / usdB : usdB / usdA;
  const diff = ((pool - market) / market) * 100;
  if (Math.abs(diff) <= 2) return null;
  return { first, second, pool, market, pct: Math.max(1, Math.round(Math.abs(diff))), dir: diff < 0 ? "lower" : "higher" };
}
