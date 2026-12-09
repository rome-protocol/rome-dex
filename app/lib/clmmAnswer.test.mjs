import { test } from "node:test";
import assert from "node:assert/strict";
import { parseClmmAnswer, parseFarmAnswer } from "./clmmAnswer.mjs";

const state = { isInitialized: true, bump: 255, feePips: 3000, tickSpacing: 64, currentTick: -7, sqrtPrice: "18446744073709551616", liquidity: "1000000000000", positionLiquidity: "1000000000000", feeGrowthGlobal0: "0", feeGrowthGlobal1: "340282366920938463463374607431768211455" };

test("a clean clmm answer comes back as bigint", () => {
  const r = parseClmmAnswer(200, { ok: true, pools: [{ pool: "P", state, vault0: "5", vault1: null }, { pool: "Q", state: null, vault0: null, vault1: "9" }] });
  assert.equal(r.ok, true);
  assert.deepEqual(r.pools[0], {
    pool: "P",
    state: { isInitialized: true, bump: 255, feePips: 3000, tickSpacing: 64, currentTick: -7, sqrtPrice: 2n ** 64n, liquidity: 10n ** 12n, positionLiquidity: 10n ** 12n, feeGrowthGlobal0: 0n, feeGrowthGlobal1: 2n ** 128n - 1n },
    vault0: 5n, vault1: null,
  });
  assert.deepEqual(r.pools[1], { pool: "Q", state: null, vault0: null, vault1: 9n });
});

test("a 503, ok:false or a malformed clmm answer is ok:false", () => {
  assert.deepEqual(parseClmmAnswer(503, { ok: false, error: "stale" }), { ok: false });
  assert.deepEqual(parseClmmAnswer(200, { ok: false }), { ok: false });
  assert.deepEqual(parseClmmAnswer(200, null), { ok: false });
  assert.deepEqual(parseClmmAnswer(200, { ok: true }), { ok: false });
  assert.deepEqual(parseClmmAnswer(200, { ok: true, pools: [{ pool: "P", state: { ...state, sqrtPrice: "abc" }, vault0: null, vault1: null }] }), { ok: false });
  assert.deepEqual(parseClmmAnswer(200, { ok: true, pools: [{ pool: "P", state: { ...state, currentTick: "x" }, vault0: null, vault1: null }] }), { ok: false });
  assert.deepEqual(parseClmmAnswer(200, { ok: true, pools: [{ pool: "P", state: null, vault0: 5, vault1: null }] }), { ok: false });
});

test("a clean farm answer comes back as bigint; no farm is null", () => {
  const f = { rewardPerSecond: "10", lastUpdateTs: "-3", accRewardPerShare: "340282366920938463463374607431768211455", totalStaked: "42" };
  assert.deepEqual(parseFarmAnswer(200, { ok: true, farm: f }), { ok: true, farm: { rewardPerSecond: 10n, lastUpdateTs: -3n, accRewardPerShare: 2n ** 128n - 1n, totalStaked: 42n } });
  assert.deepEqual(parseFarmAnswer(200, { ok: true, farm: null }), { ok: true, farm: null });
});

test("a 503, ok:false or a malformed farm answer is ok:false", () => {
  assert.deepEqual(parseFarmAnswer(503, { ok: false }), { ok: false });
  assert.deepEqual(parseFarmAnswer(200, { ok: false }), { ok: false });
  assert.deepEqual(parseFarmAnswer(200, { ok: true }), { ok: false });
  assert.deepEqual(parseFarmAnswer(200, { ok: true, farm: { rewardPerSecond: "x", lastUpdateTs: "1", accRewardPerShare: "1", totalStaked: "1" } }), { ok: false });
  assert.deepEqual(parseFarmAnswer(200, { ok: true, farm: { rewardPerSecond: "1" } }), { ok: false });
});

test("tick arrays in a clmm answer come back as bigint; an answer without them leaves the field out", () => {
  const t = [{ start: -5632, ticks: [{ tick: -64, feeGrowthOutside0: "12", feeGrowthOutside1: "0" }] }];
  const r = parseClmmAnswer(200, { ok: true, pools: [{ pool: "P", state: null, vault0: null, vault1: null, tickArrays: t }, { pool: "Q", state: null, vault0: null, vault1: null }] });
  assert.deepEqual(r.pools[0].tickArrays, [{ start: -5632, ticks: [{ tick: -64, feeGrowthOutside0: 12n, feeGrowthOutside1: 0n }] }]);
  assert.equal(r.pools[1].tickArrays, undefined);
  assert.deepEqual(parseClmmAnswer(200, { ok: true, pools: [{ pool: "P", state: null, vault0: null, vault1: null, tickArrays: [{ start: 0, ticks: [{ tick: 1, feeGrowthOutside0: "x", feeGrowthOutside1: "0" }] }] }] }), { ok: false });
});
