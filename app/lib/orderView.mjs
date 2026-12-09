// orderView.mjs — the numbers and texts the Limit / DCA form shows. Pure: no React, no network (node --test covers it).
//   * the floor an order carries (priceToMinOut): exact BigInt, one place, used by the form and its "You receive at least" line
//   * the market rate as a price text with enough digits for small prices
//   * the limit-versus-market fact line
//   * the refill-until-edited rule for the price box
//   * the SOL a sell-SOL order keeps back, and the failure text that tells the truth about setup that landed
// (Not named orderView.ts alongside; see txWait.mjs.)

import { fmtShort, parseHuman } from "./amounts.mjs";
import { CONFIRMING_TEXT, STOPPED_TEXT } from "./txWait.mjs";

/** Fixed price precision for the exact min-out maths (no float rounding). */
export const PRICE_SCALE = 12;

/**
 * The floor (dst raw) for `amountInRaw` (src raw) at a limit price (dst per 1 src, human text):
 * amountIn x price x 10^decDst / 10^(decSrc + PRICE_SCALE), rounded down. 0n when the price or the amount is missing.
 */
export function priceToMinOut(amountInRaw, priceStr, decSrc, decDst) {
  const scaled = parseHuman(priceStr, PRICE_SCALE);
  if (!scaled || scaled <= 0n || !amountInRaw || amountInRaw <= 0n) return 0n;
  return (amountInRaw * scaled * 10n ** BigInt(decDst)) / 10n ** BigInt(decSrc + PRICE_SCALE);
}

/**
 * One DCA tranche: the total over the count, rounded UP, so the last tranche is a real share of the total and never a rounding crumb the
 * pool would quote to zero (an order stuck open until it expires). null without an amount.
 */
export function dcaTrancheIn(amountRaw, trancheCount) {
  if (!amountRaw || amountRaw <= 0n || !(trancheCount > 0)) return null;
  const n = BigInt(trancheCount);
  return (amountRaw + n - 1n) / n;
}

/**
 * The DCA's default floor per tranche (dst raw): `quoteOut` (the pool's quote of a tranche less the keeper fee) less `floorBps`
 * (the chain's `orders.dcaFloorBps`, default 100 = 1%). Based on the quote, so the pool's fee and the price impact are already in it.
 * null while the quote is unknown or when the setting leaves nothing.
 */
export function dcaFloorMinOut(quoteOut, floorBps) {
  if (quoteOut == null || !(floorBps >= 0 && floorBps < 10_000)) return null;
  const floor = (BigInt(quoteOut) * BigInt(10_000 - floorBps)) / 10_000n;
  return floor > 0n ? floor : null;
}

/** The price (dst per 1 src, as price text) a floor of `minOut` for `amountInRaw` stands for. "" when either is missing. */
export function minOutToPrice(minOut, amountInRaw, decSrc, decDst) {
  if (!minOut || minOut <= 0n || !amountInRaw || amountInRaw <= 0n) return "";
  return priceText((Number(minOut) / Number(amountInRaw)) * 10 ** (decSrc - decDst));
}

/** Market rate in human units (dst per 1 src) from the pool's raw spot (raw out per raw in). undefined when unknown. */
export function marketRateOf(spot, decSrc, decDst) {
  if (typeof spot !== "number" || !(spot > 0)) return undefined;
  const r = spot * 10 ** (decSrc - decDst);
  return Number.isFinite(r) && r > 0 ? r : undefined;
}

/**
 * A rate as plain text for the price box: 7 significant digits, no exponent, trailing zeros trimmed, never more than
 * PRICE_SCALE decimals (the form reads no more). A real price is never "0.000000".
 */
export function priceText(rate) {
  if (typeof rate !== "number" || !(rate > 0) || !Number.isFinite(rate)) return "";
  const magnitude = Math.floor(Math.log10(rate));
  const decimals = Math.min(PRICE_SCALE, Math.max(0, 6 - magnitude));
  const t = rate.toFixed(decimals);
  const trimmed = t.includes(".") ? t.replace(/0+$/, "").replace(/\.$/, "") : t;
  return trimmed === "0" ? "" : trimmed;
}

/** The text the person sees for the price box's value: what they typed, else the market prefill. */
export function effectivePrice(userPrice, marketText) {
  return userPrice ?? marketText ?? "";
}

/**
 * The part of an order's amount the pool is asked to swap when the keeper fills it: the orders program takes the keeper fee out of
 * the input first (keeper/orders.mjs quoteTranche), so a fill is quoted on this, not on the whole amount.
 */
export function amountAfterKeeperFee(amountRaw, keeperFeeBps) {
  return amountRaw - (amountRaw * BigInt(keeperFeeBps)) / 10_000n;
}

/**
 * Would the keeper fill this order right now? The keeper's own rule: the pool's quote of (amount - keeper fee) reaches the floor.
 * quoteOut: that quote (dst raw) from the pool, or null/undefined while it is unknown. Returns null while unknown, never a guess.
 */
export function fillsNow({ quoteOut, minOut }) {
  if (quoteOut == null || minOut == null || minOut <= 0n) return null;
  return BigInt(quoteOut) > 0n && BigInt(quoteOut) >= minOut;
}

/**
 * "2.0% above market" / "at market" / "1.5% below market — fills at once, like a swap". Facts, not advice.
 * priceStr: the limit price text; market: the market rate (number).
 * "fills at once" is said only when `fills` is true: the keeper's own rule (fillsNow, from the pool's quote of the amount
 * after the keeper fee, so the pool's fee and the price impact are in it). While that is unknown (loading, failed) or false,
 * only the percentage is shown.
 * Returns null while the price or the market is unknown.
 * @param {string} priceStr
 * @param {number | undefined} market
 * @param {boolean | null} [fills]
 */
export function limitVsMarket(priceStr, market, fills = null) {
  const p = Number(parseHuman(priceStr, PRICE_SCALE) ?? 0n) / 10 ** PRICE_SCALE;
  if (!(p > 0) || !(typeof market === "number" && market > 0)) return null;
  const pct = (p / market - 1) * 100;
  if (Math.abs(pct) < 0.05) return { kind: "at", pct, text: "at market" };
  if (pct > 0) return { kind: "above", pct, text: `${pct.toFixed(1)}% above market` };
  const below = `${Math.abs(pct).toFixed(1)}% below market`;
  return fills === true
    ? { kind: "below-fills", pct, text: `${below} — fills at once, like a swap` }
    : { kind: "below", pct, text: below };
}

/**
 * A price far from the market gets a colour and one plain sentence (from limitVsMarket's answer): amber from 10% away, red from 50%.
 * Below the market the keeper fills at the pool's price and the floor protects nothing; above it the order waits for a rise that
 * has to come within the 7 days it lives. null when the price is near the market (or unknown).
 * @param {{ kind: string, pct: number } | null} vs
 * @param {number} [lifetimeSecs] how long the order lives (7 days unless the person chose another expiry)
 * @returns {{ level: "warn" | "bad", text: string } | null}
 */
export function vsMarketWarning(vs, lifetimeSecs = ORDER_LIFETIME_SECS) {
  if (!vs || vs.kind === "at") return null;
  const away = Math.round(Math.abs(vs.pct) * 10) / 10; // as shown to one decimal, so exactly 10% away counts
  if (away < 10) return null;
  const level = away >= 50 ? "bad" : "warn";
  if (vs.pct < 0) return { level, text: "Your price is far below the market, so it gives no protection." };
  return { level, text: `Fills only if the price rises ${Math.round(vs.pct).toLocaleString("en-US")}% within ${fmtSpan(lifetimeSecs)}.` };
}

/**
 * The same price in the other direction's units (dst per src -> src per dst), as price text. Flipping the pair turns "0.0072 SOL
 * per USDC" into "138.8889 USDC per SOL": the person's limit stays the same limit. "" when there is no usable price.
 */
export function invertPrice(priceStr) {
  const p = Number(parseHuman(priceStr ?? "", PRICE_SCALE) ?? 0n) / 10 ** PRICE_SCALE;
  return p > 0 ? priceText(1 / p) : "";
}

/**
 * What a flip does to the price box. An unedited box (null) or an empty one has nothing to carry. A typed price becomes the same
 * price in the new units (invertPrice); the original is remembered with what was shown, so flipping straight back restores
 * exactly what the person typed, not a rounded round trip. `origin` is that memory ({ typed, shown } or null).
 * @param {string | null} userPrice
 * @param {{ typed: string, shown: string } | null} [origin]
 * @returns {{ price: string | null, origin: { typed: string, shown: string } | null }}
 */
export function flipPrice(userPrice, origin = null) {
  if (userPrice == null || userPrice === "") return { price: userPrice, origin: null };
  if (origin && origin.shown === userPrice) return { price: origin.typed, origin: null };
  const inverted = invertPrice(userPrice);
  return inverted ? { price: inverted, origin: { typed: userPrice, shown: inverted } } : { price: "", origin: null };
}

/** "You receive at least" value: the floor as text at the token's decimals (up to 9), rounded down. "—" when there is no floor. */
export function receiveAtLeastText(minOut, decDst) {
  return minOut > 0n ? fmtShort(minOut, decDst, 9, "down") : "—";
}

/**
 * Token accounts (and the order account, counted as one) a Solana-lane order transaction creates, for the SOL it keeps back
 * (spendable.mjs): the order's input escrow always, the order account itself (about 0.0025 SOL, one account's worth),
 * and, when selling SOL, the wSOL account if it does not exist yet and the owner's output account if it does not (the order makes it,
 * so the keeper never pays for it).
 */
export function orderAccountsToCreate({ sellingSol, wsolMissing, dstMissing = false }) {
  return 2 + (sellingSol && wsolMissing ? 1 : 0) + (sellingSol && dstMissing ? 1 : 0);
}

/** Does the typed amount exceed what the wallet can put in? false while the balance is unknown (a failed read is never a zero). */
export function isInsufficient(amountRaw, balance) {
  return amountRaw != null && balance != null && amountRaw > balance;
}

/**
 * The text for the failure strip. `message` is the cleaned reason (txerror.toTxStatus, with no setup counted).
 * Nothing landed: "Nothing moved." is true. A setup step landed: say so, and that no tokens moved into the order.
 */
export function orderFailText({ message, cancelled, setupLanded = 0 }) {
  if (setupLanded <= 0) return cancelled ? "Cancelled in your wallet. Nothing moved." : `${String(message).trim()} Nothing moved.`;
  const setup = "Your account setup went through; the order itself was not placed, so no tokens moved into it.";
  if (cancelled) return `Cancelled in your wallet. ${setup}`;
  // Two reasons are no longer true once setup went through: "Nothing was sent" (the read stopped the place step), and
  // "so nothing was sent" / "Nothing moved." inside a longer one.
  const base = String(message).trim()
    .replace(/^nothing was sent\b/i, "The order was not sent")
    .replace(/\bso nothing was sent\b/i, "so the order was not sent")
    .replace(/\s*Nothing moved\.?/i, "")
    .trim();
  return `${base} ${setup}`;
}

// ── The order form's button and schedule words ─────────────────────────────────────────────
/** The order lives 7 days (orders.ts DEFAULT_EXPIRY_SECS); a DCA whose last tranche falls on day 7 or later never runs it. */
export const ORDER_LIFETIME_SECS = 7 * 24 * 60 * 60;

/** "9 days", "1 day", "3 hours", "30 min": a span of seconds in the unit it reads best in (rounded up to whole units). */
export function fmtSpan(secs) {
  const n = Number(secs);
  if (!(n > 0)) return "0 min";
  const [div, word] = n >= 86400 ? [86400, "day"] : n >= 3600 ? [3600, "hour"] : [60, "min"];
  const v = Math.ceil(n / div);
  return word === "min" ? `${v} min` : `${v} ${word}${v === 1 ? "" : "s"}`;
}

/** "every 3 days", "every 1 hour", "every 15 min": the interval as the person set it. */
export function fmtEvery(value, unit) {
  const v = String(value || "?");
  if (unit === "min") return `every ${v} min`;
  return `every ${v} ${unit}${v === "1" ? "" : "s"}`;
}

/** How long a DCA runs: from the first tranche to the last, in seconds ((tranches - 1) x interval). */
export function dcaRunSecs(trancheCount, intervalSecs) {
  const n = Number(trancheCount), i = Number(intervalSecs);
  return n >= 2 && i > 0 ? (n - 1) * i : 0;
}

/** The schedule outlasts the order: its last tranche would fall on or after the order's expiry. */
export function dcaTooLong(trancheCount, intervalSecs, lifetimeSecs = ORDER_LIFETIME_SECS) {
  return dcaRunSecs(trancheCount, intervalSecs) >= lifetimeSecs;
}

/** The expiry the order form offers with the trade-polish switch on. 7d is today's fixed lifetime and the default. */
export const EXPIRY_CHOICES = [
  { id: "1d", secs: 86400 },
  { id: "7d", secs: ORDER_LIFETIME_SECS },
  { id: "30d", secs: 30 * 86400 },
];
export const DEFAULT_EXPIRY_ID = "7d";
/** The seconds an expiry choice lives; anything that is not a choice is the default. */
export function expirySecsOf(id) {
  return (EXPIRY_CHOICES.find((c) => c.id === id) ?? EXPIRY_CHOICES.find((c) => c.id === DEFAULT_EXPIRY_ID)).secs;
}

/** The percentages of the limit price chips. */
export const LIMIT_CHIPS = [1, 5, 10];
/**
 * The limit price `pct` percent above the market, as price text. The price is dst per 1 src (the order pays amount x price), so a
 * higher price pays MORE dst than the market: +N% is market x (1 + N/100). "" without a market or with a bad percentage.
 */
export function limitChipPrice(marketRate, pct) {
  if (!(pct > 0)) return "";
  const market = Number(priceText(marketRate)); // the market as the box shows it, so a chip is that far from what is on screen
  return market > 0 ? priceText(market * (1 + pct / 100)) : "";
}

/**
 * The order button's label, and why. Checked in this order, so the reason shown is the first thing wrong:
 *   amount | insufficient | price too low (a price whose floor rounds to 0)
 *   | price (limit) | tranches (dca) | interval (dca) | too long (dca) | ready.
 * Returns the label, or null when the order is ready to place. Every order carries a floor (the orders program refuses zero).
 * amountRaw: the typed amount (raw) or null; priceSet: the price box holds a number above 0;
 * minOut: the floor (raw) the price gives; marketMinOut: the floor the market price would give for the same input (null when the market is unknown),
 * which tells a price that is too low (the market would give something) from an amount that is too small (even the market gives nothing).
 */
export function orderButtonLabel({ kind, amountRaw, insufficientBy = false, srcSym, trancheCount, intervalSecs, priceSet, minOut, marketMinOut = /** @type {bigint | null} */ (null), lifetimeSecs = ORDER_LIFETIME_SECS }) {
  if (!amountRaw) return "Enter an amount";
  if (insufficientBy) return `Insufficient ${srcSym}`;
  if (priceSet && minOut <= 0n) {
    // The floor rounds to nothing. If the market price would give something, the typed price is the problem; if even the market gives
    // nothing, the amount is. (Market unknown: the person typed the price, so it is the price.)
    return marketMinOut != null && marketMinOut <= 0n ? "Amount too small" : "Price too low";
  }
  if (minOut <= 0n) return kind === "limit" ? "Enter a limit price" : "Enter a min price";
  if (kind === "dca" && trancheCount < 2) return "Use 2+ tranches";
  if (kind === "dca" && intervalSecs <= 0n) return "Set an interval";
  if (kind === "dca" && dcaTooLong(trancheCount, Number(intervalSecs), lifetimeSecs)) return `Schedule is longer than ${fmtSpan(lifetimeSecs)}`;
  return null;
}

/**
 * The order card's one live region (screen readers): the words the flow strip shows. Success reads the hint; confirming and
 * error read the flow's note, or the strip's own fallback (CONFIRMING_TEXT, STOPPED_TEXT). Any other phase is silent.
 */
export function orderLiveText({ phase, note, successHint }) {
  if (phase === "success") return successHint;
  if (phase === "confirming") return note ?? CONFIRMING_TEXT;
  if (phase === "error") return note ?? STOPPED_TEXT;
  return "";
}
