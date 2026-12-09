import { test } from "node:test";
import assert from "node:assert/strict";
import { allTokens, marketAfterPick, typedTokenKept } from "./swapPick.mjs";

const pairs = [
  { pairId: "USDC-SOL", mintA: "usdc", mintB: "sol", symbolA: "USDC", symbolB: "SOL", decimalsA: 6, decimalsB: 9 },
  { pairId: "SOL-mSOL", mintA: "sol", mintB: "msol", symbolA: "SOL", symbolB: "mSOL", decimalsA: 9, decimalsB: 9 },
  { pairId: "A-B", mintA: "a", mintB: "b", symbolA: "A", symbolB: "B", decimalsA: 6, decimalsB: 6 },
];

test("both pills list every token of the chain, each once, in pair order", () => {
  assert.deepEqual(allTokens(pairs).map((t) => t.symbol), ["USDC", "SOL", "mSOL", "A", "B"]);
  const two = [...pairs, { pairId: "USDC-SOL-2", mintA: "usdc", mintB: "sol", symbolA: "USDC", symbolB: "SOL", decimalsA: 6, decimalsB: 9 }];
  assert.equal(allTokens(two).length, 5);
});

test("choosing the paid token sets the market and pays that token", () => {
  assert.deepEqual(marketAfterPick(pairs, { side: "in", pickedMint: "msol", otherMint: "sol" }), { pairId: "SOL-mSOL", dir: "BtoA" });
  assert.deepEqual(marketAfterPick(pairs, { side: "in", pickedMint: "usdc", otherMint: "sol" }), { pairId: "USDC-SOL", dir: "AtoB" });
});

test("choosing the received token keeps the other one as the paid token", () => {
  assert.deepEqual(marketAfterPick(pairs, { side: "out", pickedMint: "msol", otherMint: "sol" }), { pairId: "SOL-mSOL", dir: "AtoB" });
  assert.deepEqual(marketAfterPick(pairs, { side: "out", pickedMint: "usdc", otherMint: "sol" }), { pairId: "USDC-SOL", dir: "BtoA" });
});

test("a token with no pool to the other side moves to the first market that has it, keeping the picked side", () => {
  // Pay A while receiving SOL: no A/SOL pool, so the market is A/B and A is paid.
  assert.deepEqual(marketAfterPick(pairs, { side: "in", pickedMint: "a", otherMint: "sol" }), { pairId: "A-B", dir: "AtoB", moved: true });
  // Receive A: A is received, so B is paid.
  assert.deepEqual(marketAfterPick(pairs, { side: "out", pickedMint: "a", otherMint: "sol" }), { pairId: "A-B", dir: "BtoA", moved: true });
  assert.equal(marketAfterPick(pairs, { side: "in", pickedMint: "nothing", otherMint: "sol" }), null);
});

test("the typed amount stays when the token on the typed side stays", () => {
  // Typed USDC (paying USDC/SOL AtoB), then the receive token changes to... nothing else pairs with USDC: use SOL side instead.
  assert.equal(typedTokenKept(pairs, { pairId: "USDC-SOL", dir: "AtoB" }, { pairId: "USDC-SOL", dir: "BtoA" }, "in"), false);
  // Paying SOL in SOL/USDC reversed, then switching to the SOL/mSOL market still paying SOL: kept.
  assert.equal(typedTokenKept(pairs, { pairId: "USDC-SOL", dir: "BtoA" }, { pairId: "SOL-mSOL", dir: "AtoB" }, "in"), true);
  // Exact-out receiving SOL, market changes to SOL/mSOL paying mSOL and receiving SOL: kept.
  assert.equal(typedTokenKept(pairs, { pairId: "USDC-SOL", dir: "AtoB" }, { pairId: "SOL-mSOL", dir: "BtoA" }, "out"), true);
  assert.equal(typedTokenKept(pairs, { pairId: "USDC-SOL", dir: "AtoB" }, { pairId: "A-B", dir: "AtoB" }, "in"), false);
  assert.equal(typedTokenKept(pairs, { pairId: "gone", dir: "AtoB" }, { pairId: "USDC-SOL", dir: "AtoB" }, "in"), false);
});
