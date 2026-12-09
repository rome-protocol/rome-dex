// clmmView.mjs — the pure numbers and words behind the range (CLMM) screen: the fees a position has earned,
// the least a withdrawal may pay out, a preset band kept inside the pool's window, and which token a deposit is short of.
// No React, no network (so node --test covers it). BigInt where the chain's own maths is mirrored.

const Q64 = 1n << 64n;
const U128 = (1n << 128n) - 1n;
const wrap = (v) => ((v % (U128 + 1n)) + (U128 + 1n)) % (U128 + 1n);

/** Fee growth inside a band: mirrors clmm/src/curve/fee_math.rs fee_growth_inside (wrapping on purpose). */
export function feeGrowthInside({ tickLower, tickUpper, tickCurrent, global, lowerOutside, upperOutside }) {
  const below = tickCurrent >= tickLower ? lowerOutside : wrap(global - lowerOutside);
  const above = tickCurrent < tickUpper ? upperOutside : wrap(global - upperOutside);
  return wrap(wrap(global - below) - above);
}

/** Tokens owed from a fee-growth delta since the last checkpoint: liquidity x delta / 2^64, rounded down (fee_math.rs fees_owed). */
export function feesOwed(liquidity, insideNow, insideLast) {
  return (liquidity * wrap(insideNow - insideLast)) / Q64;
}

/** Fees earned since the checkpoint, for the screen. A figure read from a snapshot older than the checkpoint gives a
 *  negative delta (a wrapped value above 2^127): show nothing earned then, never a huge amount. */
function earnedSince(liquidity, insideNow, insideLast) {
  const delta = wrap(insideNow - insideLast);
  return delta > U128 >> 1n ? 0n : (liquidity * delta) / Q64;
}

/**
 * What Collect really pays after the program has been told to bring the fees up to date: the tokens already owed
 * plus what the position has earned since. The program only adds earned fees to the owed figure when the position's
 * liquidity changes, so the owed figure alone reads 0 while the position earns.
 * pool: { currentTick, feeGrowthGlobal0, feeGrowthGlobal1 }; position: { tickLower, tickUpper, liquidity,
 * feeGrowthInside0Last, feeGrowthInside1Last, tokensOwed0, tokensOwed1 }; lower / upper: the two boundary ticks
 * ({ feeGrowthOutside0, feeGrowthOutside1 }).
 */
export function earnedFees(pool, position, lower, upper) {
  const base = { fee0: position.tokensOwed0, fee1: position.tokensOwed1 };
  if (!(position.liquidity > 0n)) return base;
  const inside = (global, lo, up) => feeGrowthInside({
    tickLower: position.tickLower, tickUpper: position.tickUpper, tickCurrent: pool.currentTick, global, lowerOutside: lo, upperOutside: up,
  });
  const in0 = inside(pool.feeGrowthGlobal0, lower.feeGrowthOutside0, upper.feeGrowthOutside0);
  const in1 = inside(pool.feeGrowthGlobal1, lower.feeGrowthOutside1, upper.feeGrowthOutside1);
  return {
    fee0: position.tokensOwed0 + earnedSince(position.liquidity, in0, position.feeGrowthInside0Last),
    fee1: position.tokensOwed1 + earnedSince(position.liquidity, in1, position.feeGrowthInside1Last),
  };
}

/** A band's two edge ticks, taken from the tick arrays the site served with the pool (the same snapshot as the pool).
 *  Null when an edge's array or tick is not listed: a position with liquidity keeps both edges initialized, so an
 *  unlisted edge means the snapshot predates the band's open, and the caller shows only the owed figure. */
export function edgeTicks(arrays, tickSpacing, tickLower, tickUpper) {
  const span = 88 * tickSpacing;
  const find = (tick) => {
    const arr = arrays.find((a) => a.start === Math.floor(tick / span) * span);
    if (!arr) return null;
    const t = arr.ticks.find((x) => x.tick === tick);
    return t ? { feeGrowthOutside0: t.feeGrowthOutside0, feeGrowthOutside1: t.feeGrowthOutside1 } : null;
  };
  const lower = find(tickLower), upper = find(tickUpper);
  return lower && upper ? { lower, upper } : null;
}

/** The least a withdrawal may pay out of each token: `pct` percent of what the position holds at the current price.
 *  A side the position does not hold at this price (out of range) is 0, so the withdrawal can go through. */
export function withdrawMins(amount0, amount1, pct = 99n) {
  return { min0: (amount0 * pct) / 100n, min1: (amount1 * pct) / 100n };
}

/** A preset band around `price` (+-pct, as a fraction), kept inside the pool's providable window [lo, hi].
 *  Returns { lower, upper } as numbers, or null when nothing of the band is left inside the window. */
export function presetBand(price, pct, lo, hi) {
  if (!(price > 0)) return null;
  let lower = price * (1 - pct), upper = price * (1 + pct);
  if (lo > 0 && lower < lo) lower = lo;
  if (hi > 0 && upper > hi) upper = hi;
  return lower < upper ? { lower, upper } : null;
}

/** "21550502741" -> "21,550,502,741" (whole part only, digits as text). */
export function groupDigits(whole) {
  return String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * Why a typed band does not work, in one plain sentence, or null when nothing is wrong with it.
 * lower / upper: the typed prices (numbers); windowLo / windowHi: the lowest and highest price the pool supports; fmt: price text.
 */
export function bandProblem({ lower, upper, windowLo, windowHi, fmt }) {
  if (!(lower > 0) || !(upper > 0)) return "Enter a min and a max price.";
  if (lower >= upper) return "Min must be below max.";
  if (windowLo > 0 && lower < windowLo) return `Min is below the lowest price this pool supports (${fmt(windowLo)}).`;
  if (windowHi > 0 && upper > windowHi) return `Max is above the highest price this pool supports (${fmt(windowHi)}).`;
  return "These prices land on the same band edge. Move them further apart.";
}

// Two decimals; an amount that is needed rounds up, a balance rounds down, so the note never promises more than there is.
const fmtTok = (raw, dec, up = false) => {
  if (up && dec > 2) { const step = 10n ** BigInt(dec - 2); raw = ((raw + step - 1n) / step) * step; }
  const s = raw.toString().padStart(dec + 1, "0");
  const w = groupDigits(s.slice(0, -dec || undefined) || "0");
  const f = dec > 0 ? s.slice(-dec).slice(0, 2).replace(/0+$/, "") : "";
  return f ? `${w}.${f}` : w;
};

/** The deposit-short note, naming only the token that is short: "Need 20.59 USDC, you have 0.41". null when covered. */
export function shortNote({ need0, need1, have0, have1, sym0, sym1, dec0, dec1 }) {
  const parts = [];
  if (have0 < need0) parts.push(`${fmtTok(need0, dec0, true)} ${sym0}, you have ${fmtTok(have0, dec0)}`);
  if (have1 < need1) parts.push(`${fmtTok(need1, dec1, true)} ${sym1}, you have ${fmtTok(have1, dec1)}`);
  return parts.length ? parts.map((p) => `Need ${p}`).join(". ") : null;
}

/** The open button's label when the wallet is short: names the token(s), never both when only one is short. */
export function shortLabel({ need0, need1, have0, have1, sym0, sym1 }) {
  const a = have0 < need0, b = have1 < need1;
  if (a && b) return `Not enough ${sym0} or ${sym1}`;
  if (a) return `Not enough ${sym0}`;
  if (b) return `Not enough ${sym1}`;
  return null;
}

/** The Withdraw & close steps on the EVM lane (withdraw, collect, close; an empty position has no withdraw):
 *  step `n` (1 = withdraw, 2 = collect, 3 = close) as [number shown, of how many].
 *  @param {boolean} withdrew @param {number} n @returns {[number, number]} */
export function closeStep(withdrew, n) {
  return [withdrew ? n : n - 1, withdrew ? 3 : 2];
}

/** What to tell the person when a close step stops after earlier ones went through (null: nothing went through, so "Nothing moved" is true). */
export function closeLeftNote(step, withdrew) {
  if (step === "collect") return withdrew ? "Your tokens were withdrawn. Collecting and closing are left; tap Withdraw & close to finish." : null;
  return `${withdrew ? "Your tokens were withdrawn and collected." : "Your fees were collected."} Closing is left; tap Withdraw & close to finish.`;
}

const TICK_ARRAY_SIZE = 88; // ticks per price-range account (clmm/src/state.rs; lib/clmm-quote.ts)
/** The start of the price-range account holding the pool's current tick when that account does not exist (a pool whose create stopped
 *  before it was made), else null. `tickArrays`: the accounts that exist, by start tick. Null too while the pool is not read yet. */
export function rangePrepStart({ currentTick, tickSpacing, tickArrays }) {
  if (currentTick == null || !(tickSpacing > 0)) return null;
  const span = TICK_ARRAY_SIZE * tickSpacing;
  const start = Math.floor(currentTick / span) * span;
  return tickArrays && tickArrays[String(start)] ? null : start;
}
