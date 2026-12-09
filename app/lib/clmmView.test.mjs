import { test } from "node:test";
import assert from "node:assert/strict";
import { feeGrowthInside, feesOwed, earnedFees, edgeTicks, withdrawMins, presetBand, shortNote, shortLabel, bandProblem, groupDigits, closeStep, closeLeftNote, rangePrepStart } from "./clmmView.mjs";

test("fee growth inside mirrors fee_math.rs (in range: outside growth of both bounds is excluded)", () => {
  assert.equal(feeGrowthInside({ tickLower: -100, tickUpper: 100, tickCurrent: 0, global: 1000n, lowerOutside: 300n, upperOutside: 200n }), 500n);
  // price below the band: below = global - lowerOutside, above = upperOutside
  assert.equal(feeGrowthInside({ tickLower: -100, tickUpper: 100, tickCurrent: -200, global: 1000n, lowerOutside: 300n, upperOutside: 200n }), 1000n - 700n - 200n);
  // wrapping: a smaller global than outside still gives the wrapped delta
  assert.equal(feeGrowthInside({ tickLower: -100, tickUpper: 100, tickCurrent: 0, global: 5n, lowerOutside: 10n, upperOutside: 0n }), (1n << 128n) - 5n);
});

test("fees owed: liquidity x delta / 2^64, rounded down, wrapping", () => {
  const Q = 1n << 64n;
  assert.equal(feesOwed(1000n, 3n * Q, Q), 2000n);
  assert.equal(feesOwed(1n, Q - 1n, 0n), 0n);
  assert.equal(feesOwed(10n, 5n, (1n << 128n) - 5n), 0n); // a wrapped delta of 10 is far below 2^64 / 10
});

test("earned fees: the owed figure alone reads 0 on an earning position; the live figure adds what it has earned", () => {
  const Q = 1n << 64n;
  const pool = { currentTick: 0, feeGrowthGlobal0: 10n * Q, feeGrowthGlobal1: 0n };
  const lower = { feeGrowthOutside0: 0n, feeGrowthOutside1: 0n }, upper = { feeGrowthOutside0: 0n, feeGrowthOutside1: 0n };
  const pos = { tickLower: -64, tickUpper: 64, liquidity: 500n, feeGrowthInside0Last: 4n * Q, feeGrowthInside1Last: 0n, tokensOwed0: 0n, tokensOwed1: 0n };
  assert.deepEqual(earnedFees(pool, pos, lower, upper), { fee0: 3000n, fee1: 0n }); // 500 x (10 - 4)
  assert.deepEqual(earnedFees(pool, { ...pos, tokensOwed0: 7n }, lower, upper), { fee0: 3007n, fee1: 0n });
  assert.deepEqual(earnedFees(pool, { ...pos, liquidity: 0n, tokensOwed0: 7n }, lower, upper), { fee0: 7n, fee1: 0n }); // nothing earns without liquidity
});

test("earned fees: pool fee growth older than the position's checkpoint never shows more than the owed figure", () => {
  const Q = 1n << 64n, G = 10n ** 21n;
  const lower = { feeGrowthOutside0: 0n, feeGrowthOutside1: 0n }, upper = { feeGrowthOutside0: 0n, feeGrowthOutside1: 0n };
  // the snapshot is older than the position's last checkpoint (a swap and the person's own Collect came after it)
  const stale = { currentTick: 0, feeGrowthGlobal0: G, feeGrowthGlobal1: 0n };
  const pos = { tickLower: -64, tickUpper: 64, liquidity: 10n ** 9n, feeGrowthInside0Last: G + 10n ** 15n, feeGrowthInside1Last: 0n, tokensOwed0: 5n, tokensOwed1: 0n };
  assert.deepEqual(earnedFees(stale, pos, lower, upper), { fee0: 5n, fee1: 0n });
  // a current snapshot still counts what was earned since the checkpoint
  assert.deepEqual(earnedFees({ ...stale, feeGrowthGlobal0: G + 10n ** 15n + 3n * Q }, pos, lower, upper), { fee0: 5n + (10n ** 9n * 3n * Q) / Q, fee1: 0n });
});

test("withdraw minimums: 99% of what the position holds; 0 for the side it does not hold (out of range)", () => {
  assert.deepEqual(withdrawMins(1000n, 0n), { min0: 990n, min1: 0n });
  assert.deepEqual(withdrawMins(0n, 2_000_000n), { min0: 0n, min1: 1_980_000n });
  assert.deepEqual(withdrawMins(1n, 1n), { min0: 0n, min1: 0n }); // dust never demands 1 unit
});

test("preset band: kept inside the providable window, null when none of it is left", () => {
  assert.deepEqual(presetBand(1, 0.1, 0.5, 2), { lower: 0.9, upper: 1.1 });
  const b = presetBand(1, 0.1, 0.95, 1.0721);
  assert.equal(b.lower, 0.95); assert.equal(b.upper, 1.0721); // both edges clamped: SOL/mSOL +-10%
  assert.equal(presetBand(5, 0.02, 1, 2), null);               // the window is entirely below the band
  assert.equal(presetBand(0, 0.1, 1, 2), null);
});

test("short note and button name only the token that is short", () => {
  const base = { need0: 20_590_001n, need1: 100_000_000n, sym0: "USDC", sym1: "SOL", dec0: 6, dec1: 9 };
  assert.equal(shortNote({ ...base, have0: 410_000n, have1: 5_000_000_000n }), "Need 20.6 USDC, you have 0.41");
  assert.equal(shortLabel({ ...base, have0: 410_000n, have1: 5_000_000_000n }), "Not enough USDC");
  assert.equal(shortLabel({ ...base, have0: 30_000_000n, have1: 0n }), "Not enough SOL");
  assert.equal(shortLabel({ ...base, have0: 0n, have1: 0n }), "Not enough USDC or SOL");
  assert.equal(shortNote({ ...base, have0: 0n, have1: 5_000n }), "Need 20.6 USDC, you have 0. Need 0.1 SOL, you have 0");
  assert.equal(shortNote({ ...base, have0: 30_000_000n, have1: 5_000_000_000n }), null);
});

test("groupDigits: thousands separators on the whole part", () => {
  assert.equal(groupDigits("21550502741"), "21,550,502,741");
  assert.equal(groupDigits("999"), "999");
  assert.equal(groupDigits("1000"), "1,000");
});

test("bandProblem: one plain sentence for the rule that failed", () => {
  const fmt = (v) => String(v);
  const w = { windowLo: 105.12, windowHi: 565.77, fmt };
  assert.equal(bandProblem({ lower: 90, upper: 80, ...w }), "Min must be below max.");
  assert.equal(bandProblem({ lower: 1, upper: 100000, ...w }), "Min is below the lowest price this pool supports (105.12).");
  assert.equal(bandProblem({ lower: 200, upper: 100000, ...w }), "Max is above the highest price this pool supports (565.77).");
  assert.match(bandProblem({ lower: 200, upper: 200.0001, ...w }), /same band edge/);
});

test("EVM Withdraw & close: steps are counted from 1 over what is really done", () => {
  assert.deepEqual([1, 2, 3].map((n) => closeStep(true, n)), [[1, 3], [2, 3], [3, 3]]); // withdraw, collect, close
  assert.deepEqual([2, 3].map((n) => closeStep(false, n)), [[1, 2], [2, 2]]); // an empty position: collect, close
});

test("EVM Withdraw & close: a stop says only what is really done", () => {
  assert.equal(closeLeftNote("collect", true), "Your tokens were withdrawn. Collecting and closing are left; tap Withdraw & close to finish.");
  assert.equal(closeLeftNote("collect", false), null); // nothing went through yet
  assert.equal(closeLeftNote("close", true), "Your tokens were withdrawn and collected. Closing is left; tap Withdraw & close to finish.");
  assert.equal(closeLeftNote("close", false), "Your fees were collected. Closing is left; tap Withdraw & close to finish.");
});

// The two ways the review found a mixed read going wrong (a pool from the snapshot, the band's edge ticks read live after a
// crossing). Both are adapted from the review's repro scripts. With the edge ticks taken from the SAME snapshot as the pool,
// the figure is the true one for that state: never the 999 / 504 of the mixed read.
const Q = 1n << 64n, UNITS = 10n ** 9n;
const noTick = { feeGrowthOutside0: 0n, feeGrowthOutside1: 0n };
const bandPos = { tickLower: -64, tickUpper: 64, liquidity: UNITS, feeGrowthInside0Last: 0n, feeGrowthInside1Last: 0n, tokensOwed0: 0n, tokensOwed1: 0n };
const fee0 = (pool, lower, upper) => earnedFees(pool, bandPos, { ...noTick, feeGrowthOutside0: lower }, { ...noTick, feeGrowthOutside0: upper }).fee0 / UNITS;

test("fees: the price leaves the band downward after the snapshot; pool and ticks from the snapshot give the earned figure", () => {
  const G0 = 1000n * Q, a = 2n * Q;
  const snapPool = { currentTick: 0, feeGrowthGlobal0: G0 + a, feeGrowthGlobal1: 0n };
  const snapTicks = { lower: G0, upper: 0n }; // as the snapshot saw them, before the crossing
  assert.equal(fee0(snapPool, snapTicks.lower, snapTicks.upper), a / Q); // 2
  // the crossing flips the lower tick: reading it live with the snapshot's pool is the mixed read the review caught
  const flippedLower = (G0 + a + Q) - G0;
  assert.notEqual(fee0(snapPool, flippedLower, 0n), a / Q);
});

test("fees: the price enters the band after the snapshot; pool and ticks from the snapshot give nothing earned yet", () => {
  const G0 = 500n * Q;
  const snapPool = { currentTick: -100, feeGrowthGlobal0: G0 + 4n * Q, feeGrowthGlobal1: 0n };
  assert.equal(fee0(snapPool, 0n, 0n), 0n); // checkpoint 0 and below the band: inside is 0
  assert.notEqual(fee0(snapPool, G0 + 4n * Q, 0n), 0n); // the live, flipped lower tick with the snapshot's pool
});

test("edgeTicks finds the band's two edge ticks in the served arrays; a missing array or an unlisted tick is null", () => {
  const arrays = [
    { start: -5632, ticks: [{ tick: -64, feeGrowthOutside0: 5n, feeGrowthOutside1: 6n }] },
    { start: 0, ticks: [{ tick: 64, feeGrowthOutside0: 7n, feeGrowthOutside1: 8n }] },
  ];
  assert.deepEqual(edgeTicks(arrays, 64, -64, 64), { lower: { feeGrowthOutside0: 5n, feeGrowthOutside1: 6n }, upper: { feeGrowthOutside0: 7n, feeGrowthOutside1: 8n } });
  assert.equal(edgeTicks(arrays, 64, -128, 64), null); // -128 not listed: the snapshot predates the band's open
  assert.equal(edgeTicks(arrays, 64, -64, 5632), null);
  assert.equal(edgeTicks([], 64, -64, 64), null);
});

test("fees: a band opened after the snapshot (its edge ticks not listed yet) shows only the owed figure, not the pool's whole history", () => {
  // The program sets a new lower tick at or below the price to the global growth; the snapshot from before the open lists neither edge.
  const arrays = [{ start: -5632, ticks: [] }, { start: 0, ticks: [] }];
  assert.equal(edgeTicks(arrays, 64, -64, 64), null); // readPosition then keeps tokensOwed only
});

test("rangePrepStart: the price-range account a half-finished pool is missing at its price (the one holding the current tick), else null", () => {
  // spacing 10: an array spans 880 ticks, starts at multiples of 880 (floor division, so negative ticks start below zero)
  assert.equal(rangePrepStart({ currentTick: 100, tickSpacing: 10, tickArrays: {} }), 0);
  assert.equal(rangePrepStart({ currentTick: -1, tickSpacing: 10, tickArrays: {} }), -880);
  assert.equal(rangePrepStart({ currentTick: 880, tickSpacing: 10, tickArrays: {} }), 880);
  assert.equal(rangePrepStart({ currentTick: -880, tickSpacing: 10, tickArrays: {} }), -880);
  // there: nothing to prepare
  assert.equal(rangePrepStart({ currentTick: 100, tickSpacing: 10, tickArrays: { "0": "A" } }), null);
  // others there but not this one: still missing at the price
  assert.equal(rangePrepStart({ currentTick: 100, tickSpacing: 10, tickArrays: { "880": "B", "-880": "C" } }), 0);
  // the pool is not read yet: nothing is claimed
  assert.equal(rangePrepStart({ currentTick: null, tickSpacing: 10, tickArrays: {} }), null);
  assert.equal(rangePrepStart({ currentTick: undefined, tickSpacing: 10, tickArrays: {} }), null);
});
