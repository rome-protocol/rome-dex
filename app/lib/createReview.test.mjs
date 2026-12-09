// createReview.mjs: the review before a simple pool is created (both lanes), and the line after it. The first deposit sets the pool's price, so the review shows the
// price, the amounts and the creation fee, and warns when the price is far from the oracle's (it never blocks).
import test from "node:test";
import assert from "node:assert/strict";
import { createReview, PRICE_WARN_PCT, CREATED_TEXT, createdPoolHref } from "./createReview.mjs";

const base = { symA: "SOL", symB: "USDC", tier: "0.30%", seedA: "1", seedB: "89.2", feeLamports: 1_000_000_000n, market: null };

test("the review names the pair, the fee tier, the initial price, the seed amounts and the creation fee", () => {
  const r = createReview(base);
  assert.equal(r.pair, "SOL / USDC");
  assert.equal(r.tier, "0.30%");
  assert.equal(r.price, "1 SOL = 89.2 USDC");
  assert.deepEqual(r.seeds, ["1 SOL", "89.2 USDC"]);
  assert.equal(r.fee, "1 SOL");
  assert.equal(r.warning, null);
});

test("the creation fee is shown as 0 for a wallet that owes none (the admin)", () => {
  assert.equal(createReview({ ...base, feeLamports: 0n }).fee, "0 SOL");
  assert.equal(createReview({ ...base, feeLamports: 1_500_000_000n }).fee, "1.5 SOL");
});

test("a price more than 5% from the oracle's warns, with both prices and how far", () => {
  assert.equal(PRICE_WARN_PCT, 5);
  const r = createReview({ ...base, seedB: "9.1", market: 89.2 });
  assert.equal(r.warning, "Your price 1 SOL = 9.1 USDC · oracle 89.2 USDC · 90% below");
  const above = createReview({ ...base, seedB: "100", market: 89.2 });
  assert.equal(above.warning, "Your price 1 SOL = 100 USDC · oracle 89.2 USDC · 12% above");
});

test("a price within 5% of the oracle's, or with no oracle price for one of the tokens, has no warning", () => {
  assert.equal(createReview({ ...base, seedB: "89.2", market: 89.2 }).warning, null);
  assert.equal(createReview({ ...base, seedB: "92", market: 89.2 }).warning, null); // 3.1% above
  assert.equal(createReview({ ...base, seedB: "94", market: 89.2 }).warning === null, false); // 5.4% above
  assert.equal(createReview({ ...base, seedB: "9.1", market: null }).warning, null);
});

test("an amount that is not a number leaves the price out, and no warning", () => {
  const r = createReview({ ...base, seedA: "", seedB: "5", market: 89.2 });
  assert.equal(r.price, null);
  assert.equal(r.warning, null);
});

test("after a create: the line and the direct link to the pool's page", () => {
  assert.equal(CREATED_TEXT, "Pool live. Shows in Pools in about a minute.");
  assert.equal(createdPoolHref("Pool111"), "/pools/Pool111");
});
