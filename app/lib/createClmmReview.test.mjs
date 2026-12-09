// The review before a concentrated pool is created (both lanes) and the line after it: the pair, the tier, the initial price, the rent (there is no creation fee), and the oracle warning.
import test from "node:test";
import assert from "node:assert/strict";
import { clmmRentEstimate, clmmPrepareEstimate } from "./createCheck.mjs";
import { clmmCreateReview, clmmRentWhat, clmmShortSolText, clmmPrepareText, CREATED_CLMM_TEXT, createdClmmHref, PRICE_WARN_PCT } from "./createReview.mjs";

const DEVNET = { pool: 1_686_560n, tickArray: 29_453_840n, vault: 1_488_440n, wallet: 650_240n }; // the chain's own rents (devnet getMinimumBalanceForRentExemption)
const est = (tickArrays, vaultsToCreate = 2) => clmmRentEstimate({ rates: DEVNET, tickArrays, vaultsToCreate });
const base = { sym0: "mSOL", sym1: "SOL", tier: "0.30%", price: 1.1, estimate: est(3), lane: "solana", market: null };

test("names the pair, the tier and the initial price (token 1 per token 0), the rent, and that there is no creation fee", () => {
  const r = clmmCreateReview(base);
  assert.equal(r.pair, "mSOL / SOL");
  assert.equal(r.tier, "0.30%");
  assert.equal(r.price, "1 mSOL = 1.1 SOL");
  assert.equal(r.rent, "About 0.0931 SOL of rent for the pool, 2 vaults and 3 price-range accounts (0.0295 SOL each)");
  assert.equal(r.network, "Network fees up to about 0.00042 SOL; your wallet keeps 0.00066 SOL");
  assert.equal(r.fee, "No creation fee");
  assert.equal(r.warning, null);
});

test("one price-range account reads in the singular", () => {
  assert.match(clmmCreateReview({ ...base, estimate: est(1) }).rent, /1 price-range account \(0\.0295 SOL\)$/);
});

test("a price more than 5% from the oracle's warns, with both prices and how far; within 5% or with no oracle price it does not", () => {
  assert.equal(PRICE_WARN_PCT, 5);
  const below = clmmCreateReview({ ...base, price: 0.5, market: 1.1 });
  assert.equal(below.warning, "Your price 1 mSOL = 0.5 SOL · oracle 1.1 SOL · 55% below");
  const above = clmmCreateReview({ ...base, price: 1.4, market: 1.1 });
  assert.equal(above.warning, "Your price 1 mSOL = 1.4 SOL · oracle 1.1 SOL · 27% above");
  assert.equal(clmmCreateReview({ ...base, price: 1.12, market: 1.1 }).warning, null);
  assert.equal(clmmCreateReview({ ...base, price: 0.5, market: null }).warning, null);
});

test("no usable price yet: no price line and no warning", () => {
  const r = clmmCreateReview({ ...base, price: NaN, market: 1.1 });
  assert.equal(r.price, null); assert.equal(r.warning, null);
});

test("after the create: the pool's own range screen, reachable at once, and the line that says it is being indexed", () => {
  assert.equal(createdClmmHref("PoolAddr1"), "/clmm?pool=PoolAddr1");
  assert.equal(CREATED_CLMM_TEXT, "Pool live. Add liquidity next. It shows in Pools in about a minute.");
});

test("the figure is rounded up to 4 decimals, as the panel line above it says it (never 8 decimals)", () => {
  const rates = { pool: 1_000_000n, tickArray: 64_225_760n, vault: 0n }; // 129,451,520 in all
  assert.match(clmmCreateReview({ ...base, estimate: clmmRentEstimate({ rates, tickArrays: 2 }) }).rent, /^About 0\.1295 SOL of rent /);
  assert.match(clmmCreateReview({ ...base, estimate: clmmRentEstimate({ rates: { pool: 0n, tickArray: 64_700_000n, vault: 0n }, tickArrays: 2 }) }).rent, /^About 0\.1294 SOL /);
});

test("the review's rent line follows what will be created: an existing vault or no price-range account drops out of the sentence", () => {
  assert.equal(clmmCreateReview({ ...base, estimate: est(3, 1) }).rent, "About 0.0916 SOL of rent for the pool, 1 vault and 3 price-range accounts (0.0295 SOL each)");
  assert.equal(clmmCreateReview({ ...base, estimate: est(3, 0) }).rent, "About 0.0901 SOL of rent for the pool and 3 price-range accounts (0.0295 SOL each)");
  assert.equal(clmmCreateReview({ ...base, estimate: est(0, 2) }).rent, "About 0.0047 SOL of rent for the pool and 2 vaults");
});

test("the network fee is its own line on the Solana lane; on the EVM lane the fee is gas, shown after the check, so there is no line", () => {
  assert.equal(clmmCreateReview({ ...base, lane: "solana" }).network, "Network fees up to about 0.00042 SOL; your wallet keeps 0.00066 SOL");
  assert.equal(clmmCreateReview({ ...base, lane: "evm" }).network, null);
  assert.equal(clmmCreateReview({ ...base, lane: null }).network, null);
});

test("clmmRentWhat is the sentence the form and the review share", () => {
  assert.equal(clmmRentWhat(est(3)), "the pool, 2 vaults and 3 price-range accounts (0.0295 SOL each)");
  assert.equal(clmmRentWhat(est(1, 1)), "the pool, 1 vault and 1 price-range account (0.0295 SOL)");
});

test("rent not read yet: the review says so, never a guessed figure", () => {
  const r = clmmCreateReview({ ...base, estimate: null });
  assert.equal(r.rent, "Reading rent…");
  assert.equal(r.network, null);
});

test("the refusal before signing names the same figures and accounts as the form and the review, not the rent of a different count", () => {
  assert.equal(
    clmmShortSolText(93_000_000n, est(3)),
    "Not enough SOL: you have 0.093 SOL, creating this pool needs about 0.0931 SOL of rent for the pool, 2 vaults and 3 price-range accounts (0.0295 SOL each), plus network fees up to about 0.00042 SOL; your wallet keeps 0.00066 SOL.",
  );
  assert.match(clmmShortSolText(1n, est(3, 0)), /rent for the pool and 3 price-range accounts \(0\.0295 SOL each\), plus/);
});

test("preparing a missing price-range account: the one account's rent, with what the wallet has, and the fees line", () => {
  const e = clmmPrepareEstimate({ rates: DEVNET });
  assert.deepEqual(clmmPrepareText(e, 2_000_000_000n), {
    rent: "Needs about 0.0295 SOL of rent for the price-range account; you have 2 SOL.",
    network: "Network fees up to about 0.00011 SOL; your wallet keeps 0.00066 SOL",
  });
  assert.equal(clmmPrepareText(e, null).rent, "Needs about 0.0295 SOL of rent for the price-range account.");
  assert.equal(clmmPrepareText(e, null).network, "Network fees up to about 0.00011 SOL; your wallet keeps 0.00066 SOL");
});
