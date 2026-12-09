// quoteGuard.mjs — the slippage bounds a swap carries, and the decision taken on
// the FRESH quote fetched right before sending. The quote on screen is taken when
// the amount changes; by the time the person clicks, the pool may have moved. The
// bounds the person saw (minimum received, maximum sold) are the promise: a fresh
// quote that breaks them stops the swap and shows the new numbers; otherwise the
// swap is sent with the TIGHTER of the shown and the fresh bound: a limit is never
// looser than the one the person reviewed (the 0.5% slippage must not stack on a
// price move that stayed inside it). Pure.
// (Not named quoteGuard.ts alongside; see txWait.mjs.)

/** The slippage a swap allows, in basis points, unless the person sets another (0.5%). */
export const DEFAULT_SLIPPAGE_BPS = 50;
/** The most slippage the settings accept (50%): above that the bound protects nothing. */
export const MAX_SLIPPAGE_BPS = 5000;

/** The least an exact-in swap may return, with `bps` of slippage (default 0.5%). */
export const minReceivedOf = (amountOut, bps = DEFAULT_SLIPPAGE_BPS) => (BigInt(amountOut) * BigInt(10_000 - bps)) / 10_000n;
/** The most an exact-out swap may take, with `bps` of slippage (default 0.5%). */
export const maxSoldOf = (amountIn, bps = DEFAULT_SLIPPAGE_BPS) => (BigInt(amountIn) * BigInt(10_000 + bps)) / 10_000n;

/** Basis points from what the person typed in "Custom" (a percentage like "0.3" or "1,5"): a whole number from 1 to MAX, or null. */
export function slippageBpsFromText(text) {
  const t = String(text ?? "").trim().replace(",", ".");
  if (!/^\d*\.?\d+$/.test(t) && !/^\d+\.$/.test(t)) return null;
  const bps = Math.round(Number(t) * 100);
  return Number.isFinite(bps) && bps >= 1 && bps <= MAX_SLIPPAGE_BPS ? bps : null;
}

/** "0.5" for 50 bps, "1" for 100, "2.25" for 225: the percentage as it reads on screen. */
export function slippagePct(bps) {
  return String(Number((bps / 100).toFixed(2)));
}

export const PRICE_MOVED_TEXT = "The price moved. Review the new quote.";
export const QUOTE_NOT_REFRESHED_TEXT = "The price could not be refreshed, so nothing was sent. Try again in a moment.";

/** Whether a stopped swap's message is about the price moving past the slippage (our "price moved" text, or the program's slippage error as solErrors.mjs and txerror.ts word it). */
export function isSlippageStop(message) {
  return typeof message === "string" && (message === PRICE_MOVED_TEXT || /slippage limit/i.test(message));
}

/**
 * shown: { amountIn, amountOut } as raw strings, the quote the person reviewed.
 * fresh: { amountIn, amountOut } as raw strings, or null when it could not be taken.
 * Returns
 *   { kind: "stale" }                       no fresh quote: send nothing
 *   { kind: "moved", fresh }                the price broke the shown bound: show `fresh`, send nothing
 *   { kind: "ok", fresh, minOut|maxIn }     send with these limits: the tighter of the shown and the fresh bound
 */
export function decideFreshQuote({ mode, shown, fresh, bps = DEFAULT_SLIPPAGE_BPS }) {
  if (!fresh || fresh.amountIn == null || fresh.amountOut == null) return { kind: "stale" };
  if (mode === "exactIn") {
    if (BigInt(fresh.amountOut) < minReceivedOf(shown.amountOut, bps)) return { kind: "moved", fresh };
    // Tighter of the two: a fresh quote worse than the shown one still sends the shown minimum.
    const a = minReceivedOf(shown.amountOut, bps), b = minReceivedOf(fresh.amountOut, bps);
    return { kind: "ok", fresh, minOut: a > b ? a : b };
  }
  if (BigInt(fresh.amountIn) > maxSoldOf(shown.amountIn, bps)) return { kind: "moved", fresh };
  const a = maxSoldOf(shown.amountIn, bps), b = maxSoldOf(fresh.amountIn, bps);
  return { kind: "ok", fresh, maxIn: a < b ? a : b };
}
