import test from "node:test";
import assert from "node:assert/strict";
import { poolTvl, clmmTvl, pricedValueUsd } from "./poolTvl.mjs";

const sol = { reserveA: "26290000000", reserveB: "8236000000", decimalsA: 9, decimalsB: 6 }; // 26.29 SOL and 8,236 of a token with no feed

test("both sides priced: the two sides add up, nothing is partial", () => {
  const r = poolTvl({ reserveA: "100000000", reserveB: "2000000000", decimalsA: 6, decimalsB: 9 }, 1, 50);
  assert.deepEqual(r, { usd: 200, partial: false, unpriced: null });
});
test("one side priced: that side ALONE (never doubled), marked partial, naming the unpriced side", () => {
  const r = poolTvl(sol, 93, null);
  assert.ok(Math.abs(r.usd - 26.29 * 93) < 1e-6);
  assert.equal(r.partial, true);
  assert.equal(r.unpriced, "B");
  const flipped = poolTvl({ reserveA: sol.reserveB, reserveB: sol.reserveA, decimalsA: 6, decimalsB: 9 }, null, 93);
  assert.ok(Math.abs(flipped.usd - r.usd) < 1e-6);
  assert.equal(flipped.unpriced, "A");
  assert.equal("estimated" in r, false);
});
test("no oracle price: nothing", () => {
  assert.equal(poolTvl(sol, null, null), null);
  assert.equal(poolTvl(sol, 0, undefined), null);
});
test("a concentrated pool needs both prices", () => {
  const v = { vault0: 2n * 10n ** 9n, vault1: 300n * 10n ** 6n, decimals0: 9, decimals1: 6 };
  assert.equal(clmmTvl(v, 100, 1), 500);
  assert.equal(clmmTvl(v, 100, null), null);
  assert.equal(clmmTvl({ ...v, vault1: null }, 100, 1), null);
});

test("priced value: both sides add; one side counts alone (never doubled); none is null", () => {
  assert.equal(pricedValueUsd({ reserveA: "100000000", reserveB: "2000000000", decimalsA: 6, decimalsB: 9 }, 1, 50), 200);
  assert.ok(Math.abs(pricedValueUsd(sol, 93, null) - 26.29 * 93) < 1e-6);
  assert.ok(Math.abs(pricedValueUsd({ reserveA: sol.reserveB, reserveB: sol.reserveA, decimalsA: 6, decimalsB: 9 }, null, 93) - 26.29 * 93) < 1e-6);
  assert.equal(pricedValueUsd(sol, null, null), null);
  assert.equal(pricedValueUsd(sol, 0, undefined), null);
});
