// The review before an Add on a pool anyone created: needed when the pool is not listed or a token carries a tag, the same rule as Swap anyway. Remove never needs it (the Remove button has no review path at all; e2e/open-pools-liquidity.spec.ts pins it).
import test from "node:test";
import assert from "node:assert/strict";
import { addReviewOf, liquidityWhy } from "./openPoolPage.mjs";
import { TOKEN_2022_TEXT } from "./poolBook.mjs";

const CLASSIC = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const T22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const classic = () => CLASSIC;
const t22 = () => T22;
const tok = (symbol, over = {}) => ({ mint: "M" + symbol, symbol, name: null, decimals: 6, tokenProgram: classic(), verified: true, lookalikeOf: null, configured: false, ...over });
const row = (over = {}) => ({
  pairId: "A-B", pairName: "A / B", poolId: -1, tier: "0.30%", bps: 30, program: "Prog", swapState: "Pool1", mintA: "MA", mintB: "MB", vaultA: "VA", vaultB: "VB", poolMint: "LP", authority: "AU",
  decimalsA: 6, decimalsB: 9, symbolA: "A", symbolB: "B", source: "open", listed: true, routable: true, tokenA: tok("A"), tokenB: tok("B"), ...over,
});

test("a listed pool of two verified tokens: no review before an Add", () => {
  assert.equal(addReviewOf(row()), undefined);
});

test("a pool that is not listed: the review, with the tokens' facts and unlisted set", () => {
  const r = addReviewOf(row({ listed: false }));
  assert.equal(r.unlisted, true);
  assert.equal(r.tokenA.symbol, "A");
  assert.equal(r.tokenB.symbol, "B");
});

test("a listed pool with a tagged token (a look-alike, or unverified): the review, unlisted false", () => {
  assert.equal(addReviewOf(row({ tokenA: tok("A", { lookalikeOf: "Real" }) })).unlisted, false);
  assert.ok(addReviewOf(row({ tokenB: tok("B", { verified: false }) })));
});

test("no row (the pool is not in the book yet): the review says not listed, with no token facts", () => {
  const r = addReviewOf(null);
  assert.equal(r.unlisted, true);
  assert.equal(r.tokenA, null);
  assert.equal(r.tokenB, null);
});

test("liquidityWhy: Token-2022 pools have no Add or Remove, like trade", () => {
  assert.equal(liquidityWhy(row({ routable: false, tokenA: tok("A", { tokenProgram: t22() }) }), "Prog"), TOKEN_2022_TEXT);
  assert.equal(liquidityWhy(row(), "Prog"), null);
  assert.equal(liquidityWhy(null, "Prog"), null); // no row: a pool created on this device through the app is classic
});
