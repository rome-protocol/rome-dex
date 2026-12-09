// swapView.mjs — pure text and numbers the swap card shows: price impact, the fee
// line, the honest label for the quote's state, and the rule for what may be typed
// into an amount box. No React, no network (so node --test covers it).

import { fmtPlain, parseHuman } from "./amounts.mjs";

/** Price impact in percent: how much worse the trade's own rate is than the pool's spot rate.
 *  Both rates are raw out-per-raw-in, so exact-in and exact-out use the same formula
 *  (the pool's spot is reserveOut/reserveIn, see quote.ts spotPrice). Never below 0; 0 when unknown. */
export function priceImpactPct(amountIn, amountOut, spot) {
  const i = Number(amountIn), o = Number(amountOut);
  if (!(i > 0) || !(o > 0) || !(spot > 0)) return 0;
  const pct = (1 - o / i / spot) * 100;
  return Number.isFinite(pct) ? Math.max(0, pct) : 0;
}

/** The impact as the screen shows it: "<0.01%" below 0.01, else three decimals. */
export function fmtImpact(pct) {
  return `${pct < 0.01 ? "<0.01" : pct.toFixed(3)}%`;
}

/** The fee at the token's full precision, trailing zeros trimmed. A fee that is not zero never reads as 0. */
export function fmtFee(raw, dec) {
  if (raw == null || raw === "") return "—";
  return fmtPlain(raw, dec) || "—";
}

/** What may go into an amount box: digits and one decimal mark, at most `dec` decimals.
 *  One comma alone is the decimal mark ("0,5" is 0.5, "12,345" is 12.345, so a keypad that only has a comma
 *  works). The box never guesses thousands grouping, because a wrong guess is a value 1,000 times too big or
 *  too small: a text with both a dot and a comma, or with more than one comma, is refused. Spaces are dropped.
 *  Anything else (a minus sign, a letter, a second dot, more decimals than the token has) is refused too:
 *  the box keeps `prev`, nothing is rewritten. */
export function cleanAmountInput(prev, next, dec) {
  const raw = String(next ?? "").replace(/\s/g, "");
  if (/[^0-9.,]/.test(raw)) return prev;
  const commas = (raw.match(/,/g) || []).length;
  if (commas > 1 || (commas === 1 && raw.includes("."))) return prev;
  const v = raw.replace(",", ".");
  const parts = v.split(".");
  if (parts.length > 2) return prev;
  if (parts.length === 2 && parts[1].length > dec) return prev;
  return v;
}

/** A rate for the screen, grouped: 95,911.69 / 92.7099 / 0.016755 (about five figures for small rates). null when it is not a positive number. */
export function fmtRate(n) {
  if (!(n > 0) || !Number.isFinite(n)) return null;
  if (n >= 1000) return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
  if (n >= 1) return n.toLocaleString("en-US", { maximumFractionDigits: 4 });
  return n.toLocaleString("en-US", { maximumSignificantDigits: 5 });
}

/** The font size (px) of an amount box for the text in it, so a long number stays whole in its box (the Rome app's amountFontSize).
 *  With the box's width (px) the size is what makes the text just fit (a mono digit is about 0.6 of the size wide), between `min` and
 *  `base`; without it, the base size up to `maxChars` characters and smaller after. */
export function amountFontSize(text, width = 0, base = 30, min = 14, maxChars = 11) {
  const len = String(text ?? "").length;
  if (width > 0) return len === 0 ? base : Math.min(base, Math.max(min, Math.floor(width / (len * 0.6))));
  return len <= maxChars ? base : Math.max(min, Math.floor((base * maxChars) / len));
}

/**
 * The pool of the active fee tier, from the market's tiers. With open pools on (`strict`), a tier the book does not have (the server's quote can name a newly listed
 * pool up to 20 s before the browser's book has it) is `unknown`, never the first tier's pool: the quote is not ready and the book is read again. With no tier
 * named yet (no quote), or with open pools off, the first tier is the fallback, as it always was.
 * @returns {{ pool: any, unknown: boolean }}
 */
export function activeTierPool(tiers, activeTier, strict) {
  const found = activeTier == null ? undefined : (tiers ?? []).find((t) => t.tier === activeTier);
  if (found) return { pool: found, unknown: false };
  if (strict && activeTier != null) return { pool: undefined, unknown: true };
  return { pool: tiers?.[0], unknown: false };
}

export const TIER_LEFT_TEXT = "That pool left the list. Showing the best pool.";

/**
 * A fee tier the person picked by hand whose pool is no longer among the market's tiers (an open pool that was unlisted or hidden), with open pools on (`strict`).
 * The pool cannot come back by reading the book again, so the card goes back to Auto. Auto, a tier still there, no market, and the switch off never are.
 */
export function pickedTierGone(tierChoice, tiers, strict) {
  return Boolean(strict) && tierChoice !== "auto" && tiers != null && !tiers.some((t) => t.tier === tierChoice);
}

export const QUOTE_FAILED_TEXT = "Couldn't get a price.";
export const QUOTE_TIMEOUT_TEXT = "The price took too long.";

/** The quote's state, from what the screen knows.
 *  typed: the text in the box the person types in (exact-in: pay box; exact-out: receive box).
 *  dec: that token's decimals. fetchState: "idle" | "loading" | "ok" | "failed" | "timeout".
 *  hasQuote: a quote for the active tier is on screen. tiersLoaded: an answer came back (with or without a quote).
 *  Returns { kind, cta, note, retry }.
 *  zeroOut: the quote's output rounds to nothing.
 *  kinds: empty | invalid | loading | failed | timeout | nofill | toosmall | ready. */
export function quoteView({ typed, dec, fetchState, hasQuote, tiersLoaded, tierChoice = "auto", symOut = "", mode = "exactIn", zeroOut = false }) {
  if (!typed) return { kind: "empty", cta: "Enter an amount", note: null, retry: false };
  const raw = parseHuman(typed, dec);
  if (raw == null || raw <= 0n) {
    return { kind: "invalid", cta: "Enter an amount above 0", note: null, retry: false };
  }
  if (hasQuote) {
    // A quote on screen is only good for the amount it was read for: while a new read is on its way
    // (the person typed again) the button waits for it.
    if (fetchState !== "ok") return { kind: "loading", cta: "Fetching quote…", note: null, retry: false };
    // A quote that pays out nothing is not a swap to offer.
    if (zeroOut) return { kind: "toosmall", cta: "Amount too small", note: null, retry: false };
    return { kind: "ready", cta: null, note: null, retry: false };
  }
  if (fetchState === "failed") return { kind: "failed", cta: "No price yet", note: QUOTE_FAILED_TEXT, retry: true };
  if (fetchState === "timeout") return { kind: "timeout", cta: "No price yet", note: QUOTE_TIMEOUT_TEXT, retry: true };
  if (fetchState === "ok" && tiersLoaded) {
    const note = tierChoice !== "auto"
      ? `The ${tierChoice} pool can't fill this amount.`
      : mode === "exactOut" ? `No pool holds that much ${symOut}.` : "No pool can fill this amount.";
    return { kind: "nofill", cta: tierChoice !== "auto" ? "This pool can't fill this" : "No pool can fill this", note, retry: false };
  }
  return { kind: "loading", cta: "Fetching quote…", note: null, retry: false };
}

// ── How much the trade loses ─────────────────────────────────────────────────
// One number for the warning: the larger of (a) what the dollar lines say you lose (1 - receive / pay) when
// both sides have a dollar value, and (b) the price impact against the pool's own spot price.

/** From this loss the screen says so in red and the button reads "Swap anyway". */
export const LOSS_WARN_PCT = 5;
/** From this loss the review also needs a tick before Confirm. */
export const LOSS_CONFIRM_PCT = 15;

/** The loss of a trade in percent, and in dollars when the dollar lines are what set it.
 *  payUsd / receiveUsd: the dollar values of both sides (null when a side has no price).
 *  impactPct: the price impact against the pool's spot. Returns { pct, usdLoss, level: "none" | "warn" | "confirm" }. */
export function tradeLoss({ payUsd, receiveUsd, impactPct }) {
  const imp = Number.isFinite(impactPct) && impactPct > 0 ? impactPct : 0;
  let usdPct = 0, usdLoss = null;
  if (Number.isFinite(payUsd) && Number.isFinite(receiveUsd) && payUsd > 0 && receiveUsd >= 0) {
    usdPct = (1 - receiveUsd / payUsd) * 100;
    if (usdPct > 0) usdLoss = payUsd - receiveUsd;
  }
  const pct = Math.min(100, Math.max(imp, usdPct, 0));
  const level = pct >= LOSS_CONFIRM_PCT ? "confirm" : pct >= LOSS_WARN_PCT ? "warn" : "none";
  return { pct, usdLoss: usdPct > 0 && usdPct >= imp ? usdLoss : null, level };
}

/** "49", "8.9", "0.03": the percent, shorter the bigger it is. */
export function fmtLossPct(pct) {
  if (pct >= 10) return String(Math.round(pct));
  if (pct >= 0.1) return pct.toFixed(1);
  return pct.toFixed(2);
}

function fmtUsdWhole(v) {
  return `$${v.toLocaleString("en-US", v < 100 ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 0 })}`;
}

/** The sentence under the breakdown / in the review: "You get about $1,120 less than you pay". */
export function lossSentence({ pct, usdLoss }) {
  if (usdLoss != null && usdLoss > 0) return `You get about ${fmtUsdWhole(usdLoss)} less than you pay`;
  return `You get about ${fmtLossPct(pct)}% less than the pool's current price`;
}
