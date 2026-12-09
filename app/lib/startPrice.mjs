// startPrice.mjs — the opening-price maths of the create-pool forms. Pure.
// The market price comes from the app's /api/price (UsdValue.tsx usePrice): USD per token. The forms use it to
// prefill the opening price and to say, in one line, how far the price the person set is from the market.
// Nothing here blocks a create: with no market price the amounts alone set the opening price.
// (Not named startPrice.ts alongside; see txWait.mjs.)

const trimZeros = (s) => (s.includes(".") ? s.replace(/\.?0+$/, "") : s);

/** B per A at the market: usdA / usdB. null unless both are real prices. */
export function marketRatio(usdA, usdB) {
  const a = Number(usdA), b = Number(usdB);
  return Number.isFinite(a) && Number.isFinite(b) && a > 0 && b > 0 ? a / b : null;
}

/** B per A at the ORACLE: like marketRatio, but a /api/price entry marked source "pool" (an estimate from a configured pool) is no price. null unless both are oracle prices. */
export function oracleRatio(entryA, entryB) {
  const oracle = (e) => (e && e.source !== "pool" ? e.price : null);
  return marketRatio(oracle(entryA), oracle(entryB));
}

/** A price for the screen: 2 decimals from 1 up, 4 significant digits below, never an exponent, no trailing zeros. */
export function fmtPrice(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return "—";
  const digits = v >= 1 ? 2 : Math.min(18, 3 - Math.floor(Math.log10(v)));
  return trimZeros(v.toFixed(digits));
}

/** A price to put INTO an input: about 6 significant digits (more than the screen text), plain digits, no exponent. */
export function priceInput(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return "";
  return trimZeros(v.toFixed(Math.max(2, Math.min(18, 5 - Math.floor(Math.log10(v))))));
}

/** The other amount at `ratio` (B per A) for `amountA` (plain text, commas allowed), as plain text at most `decOut`
 *  decimals. "" when it cannot be worked out or rounds to nothing. */
export function otherAmount(amountA, ratio, decOut) {
  const a = Number(String(amountA ?? "").replace(/[,\s]/g, ""));
  if (!(a > 0) || !(ratio > 0)) return "";
  const v = a * ratio;
  if (!Number.isFinite(v) || v >= 1e15) return "";
  const out = trimZeros(v.toFixed(Math.max(0, Math.min(18, decOut))));
  return Number(out) > 0 ? out : "";
}

/** How far `opening` is from `market`, in percent (positive: above the market). null without both. */
export function offMarketPct(opening, market) {
  const o = Number(opening), m = Number(market);
  return o > 0 && m > 0 && Number.isFinite(o) && Number.isFinite(m) ? ((o / m) - 1) * 100 : null;
}

/** "0.0% from market", "3.2% above market", "12.0% below market". */
export function pctText(pct) {
  if (pct == null) return "";
  if (Math.abs(pct) < 0.05) return "0.0% from market";
  const p = Math.abs(pct) >= 100 ? Math.abs(pct).toFixed(0) : Math.abs(pct).toFixed(1);
  return `${p}% ${pct > 0 ? "above" : "below"} market`;
}

/**
 * The one fact line under the opening price.
 *   symA / symB : the symbols, price quoted as B per A
 *   opening     : B per A the person has set (null until it can be worked out)
 *   market      : B per A at the market (null when either token has no price)
 *   unpriced    : the symbols with no market price (what the no-price sentence names)
 *   stale       : a price in use may be out of date
 *   emptyHint   : what to do when there is no opening price yet (default: the amount form's)
 *   openingBy   : what sets the opening price when there is no market price (default: the amounts the person enters;
 *                 the concentrated form has no amounts, the price box is the opening price)
 */
export const OPENING_BY_AMOUNTS = { empty: "the amounts you enter set the opening price", typed: "your amounts set the opening price" };
export const OPENING_BY_PRICE = { empty: "the price you enter is the opening price", typed: "the price you entered is the opening price" };

/** @param {{ symA: string, symB: string, opening: number | null, market: number | null, unpriced?: string[], stale?: boolean, emptyHint?: string, openingBy?: { empty: string, typed: string } }} args
 *  @returns {string} */
export function priceLine({ symA, symB, opening, market, unpriced = [], stale = false, emptyHint = "Enter an amount to fill the other side.", openingBy = OPENING_BY_AMOUNTS }) {
  if (market == null) {
    const why = unpriced.length ? `no market price for ${unpriced.join(" or ")}` : "no market price right now";
    return opening > 0
      ? `1 ${symA} = ${fmtPrice(opening)} ${symB} · ${why}; ${openingBy.typed}.`
      : `${why[0].toUpperCase()}${why.slice(1)}; ${openingBy.empty}.`;
  }
  const mkt = `market ${fmtPrice(market)}`;
  const tail = stale ? " (price may be out of date)" : "";
  if (!(opening > 0)) return `1 ${symA} = ${fmtPrice(market)} ${symB} at the market. ${emptyHint}${tail}`;
  return `1 ${symA} = ${fmtPrice(opening)} ${symB} · ${mkt} · ${pctText(offMarketPct(opening, market))}${tail}`;
}
