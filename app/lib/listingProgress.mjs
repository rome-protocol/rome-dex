// listingProgress.mjs: why an open pool is unlisted and how far it is, in one line, for the pool's creator and for anyone on its page. The facts are the listing's own
// (lib/server/openBook.mjs row.listing: reason, PRICED value, the chain's floor) and the tokens' verification. No hysteresis: a pool below the floor is unlisted.

export const DEFAULT_FLOOR_USD = 1000;
const NO_PRICE = "No USD price for either token";

const whole = (n, round) => {
  const v = n >= 10 ? round(n) : Math.floor(n * 100) / 100;
  return `$${v.toLocaleString("en-US", n >= 10 ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};
const sentence = (s) => (s ? `${s[0].toUpperCase()}${s.slice(1)}` : null);

/** @returns {string | null} null for a listed pool or a row with no listing facts */
export function listingProgress(row) {
  if (!row || row.listed === true) return null;
  if (row.indexing) return "Indexing…";
  const l = row.listing;
  if (!l || l.status === "listed") return null;
  const reason = sentence(l.reason);
  if (row.routable === false) return reason;
  const unverified = [row.tokenA, row.tokenB].filter((t) => t && t.verified === false).map((t) => t.symbol);
  if (unverified.length > 0) return `${unverified.length === 1 ? "Token" : "Tokens"} not verified: ${unverified.join(", ")}`;
  if (l.reason === "a token has no USD price") return reason; // the priced value is shown, but more of it never lists the pool
  if (typeof l.tvlUsd !== "number") return /no usd price/i.test(l.reason ?? "") ? NO_PRICE : reason;
  const floor = typeof l.floorUsd === "number" ? l.floorUsd : DEFAULT_FLOOR_USD;
  if (l.tvlUsd < floor) return `${whole(l.tvlUsd, Math.floor)} priced · ${whole(floor, Math.ceil)} to list`;
  return reason;
}
