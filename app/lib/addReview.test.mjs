// addReview.mjs: the review before an Add on a pool that is not listed or has a tagged token ("Add anyway"). It applies to EVERY such add, the pool's creator's included:
// it shows both mint addresses, the specific warning, the pool price, the deposit amounts and the LP received. Remove never asks.
import test from "node:test";
import assert from "node:assert/strict";
import { addReviewFacts } from "./addReview.mjs";
import { addReviewOf } from "./openPoolPage.mjs";

const CLASSIC = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const MA = "FooMint1111111111111111111111111111111111111";
const MB = "So11111111111111111111111111111111111111112";
const CREATOR = "Cre8or1111111111111111111111111111111111111";
const classic = () => CLASSIC;
const tok = (mint, symbol, over = {}) => ({ mint, symbol, name: null, decimals: 6, tokenProgram: classic(), verified: false, lookalikeOf: null, configured: false, ...over });
const row = (over = {}) => ({
  pairId: "A-B", pairName: "FOO / SOL", poolId: -1, tier: "0.30%", bps: 30, program: "Prog", swapState: "Pool1", mintA: MA, mintB: MB, vaultA: "VA", vaultB: "VB", poolMint: "LP",
  authority: "AU", decimalsA: 6, decimalsB: 9, symbolA: "FOO", symbolB: "SOL", source: "open", listed: false, routable: true, creator: CREATOR,
  tokenA: tok(MA, "FOO"), tokenB: tok(MB, "SOL", { verified: true, configured: true, decimals: 9 }), ...over,
});

test("the creator's own pool gets the same review as anyone's: unlisted, or a tagged token, asks for Add anyway", () => {
  const mine = row();
  assert.equal(mine.creator, CREATOR);
  assert.equal(addReviewOf(mine).unlisted, true);
  assert.ok(addReviewOf(row({ listed: true, tokenA: tok(MA, "FOO", { verified: false }) })));
  assert.equal(addReviewOf(row({ listed: true, tokenA: tok(MA, "FOO", { verified: true }) })), undefined); // listed, verified: no review
});

const facts = (over = {}) => addReviewFacts({
  symA: "FOO", symB: "SOL", mintA: MA, mintB: MB, perA: "0.002", deposit: { a: "500", b: "1" }, lp: "22.36",
  review: addReviewOf(row()), ...over,
});

test("both mint addresses, short with the full one for the copy button", () => {
  const f = facts();
  assert.deepEqual(f.mints, [
    { symbol: "FOO", mint: MA, short: "FooM…1111" },
    { symbol: "SOL", mint: MB, short: "So11…1112" },
  ]);
});

test("the specific warning, the pool price, the deposit and the LP received", () => {
  const f = facts();
  assert.equal(f.warning, "Not listed. FOO is unverified.");
  assert.equal(f.price, "Pool price 1 FOO = 0.002 SOL");
  assert.equal(f.deposit, "Add 500 FOO + 1 SOL");
  assert.equal(f.lp, "LP received 22.36");
});

test("a pool with no price yet (nothing in it) shows no price line", () => {
  assert.equal(facts({ perA: null }).price, null);
});
