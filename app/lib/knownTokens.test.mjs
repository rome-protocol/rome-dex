import test from "node:test";
import assert from "node:assert/strict";
import { knownTokens } from "./knownTokens.ts";

const chain = {
  dex: { tiers: [
    { pairId: "USDC-SOL", mintA: "MU", mintB: "MS", decimalsA: 6, decimalsB: 9 },
    { pairId: "USDC-SOL", symbols: { A: "USDC", B: "SOL" }, mintA: "MU", mintB: "MS", decimalsA: 6, decimalsB: 9 },
  ] },
  clmm: { pools: [
    { symbol0: "ZED", mint0: "MZ", decimals0: 6, symbol1: "SOL", mint1: "MS", decimals1: 9 },
  ] },
};

test("knownTokens: dex pair tokens, deduped by mint, plus tokens only a concentrated pool lists", () => {
  const t = knownTokens(chain);
  assert.deepEqual(t.map((x) => x.symbol), ["SOL", "USDC", "ZED"]);
  assert.deepEqual(t.find((x) => x.symbol === "ZED"), { symbol: "ZED", mint: "MZ", decimals: 6 });
});

test("knownTokens: a chain with no concentrated pools still works", () => {
  assert.equal(knownTokens({ dex: chain.dex }).length, 2);
});
