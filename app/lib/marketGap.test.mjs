import test from "node:test";
import assert from "node:assert/strict";
import { marketGap, fmtRate } from "./marketGap.mjs";

test("a pool far below the market says so, in the order the pair is named", () => {
  // USDC / SOL pool at 59: how many SOL... here B per A = SOL per USDC is 1/59; named "SOL / USDC", so 1 SOL = 59 USDC against 93.02
  const g = marketGap("USDC", "SOL", 1 / 59, 1, 93.02);
  assert.equal(g.first, "SOL"); assert.equal(g.second, "USDC");
  assert.ok(Math.abs(g.pool - 59) < 1e-9);
  assert.equal(g.market, 93.02);
  assert.equal(g.pct, 37); assert.equal(g.dir, "lower");
});
test("a pool in the other order gives the same line", () => {
  const g = marketGap("SOL", "USDC", 200, 93.02, 1);
  assert.equal(g.dir, "higher"); assert.equal(g.pct, 115);
});
test("within 2 percent or a missing price: nothing", () => {
  assert.equal(marketGap("SOL", "USDC", 94, 93.02, 1), null);
  assert.equal(marketGap("SOL", "USDC", 94, null, 1), null);
  assert.equal(marketGap("SOL", "USDC", 0, 93, 1), null);
});
test("rates keep cents from 100 up and four digits under", () => {
  assert.equal(fmtRate(95911.689), "95,911.69");
  assert.equal(fmtRate(0.0031924), "0.003192");
  assert.equal(fmtRate(26.2933), "26.29");
});
