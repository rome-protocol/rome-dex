// The shape of GET /api/pools. With the open-pools switch off the answer is exactly what it was before open pools.
import { test } from "node:test";
import assert from "node:assert/strict";
import { poolRow, unlistedRow, poolsBody } from "./poolsApi.mjs";
import { TOKEN_PROGRAM } from "../poolPda.mjs";

const USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const WSOL = "So11111111111111111111111111111111111111112";

// What poolState() answers for a configured tier, and the tier itself.
const state = {
  pairId: "USDC-SOL", pairName: "USDC / SOL", poolId: 30, tier: "0.30%", bps: 30, program: "PROG", swapState: "S30",
  reserveA: "100", reserveB: "200", lpSupply: "300", feesAccruedA: "1", feesAccruedB: "2", decimalsA: 6, decimalsB: 9, symbolA: "USDC", symbolB: "SOL", snapshotAgeMs: 12,
};
const cfgTier = {
  pairId: "USDC-SOL", pairName: "USDC / SOL", poolId: 30, tier: "0.30%", bps: 30, program: "PROG", swapState: "S30", authority: "AUTH30", mintA: USDC, mintB: WSOL,
  vaultA: "VA", vaultB: "VB", poolMint: "LP", feeTradeNum: 25, feeTradeDen: 10000, feeOwnerNum: 5, feeOwnerDen: 10000, decimalsA: 6, decimalsB: 9, symbols: { A: "USDC", B: "SOL" },
};
const TODAY = ["pairId", "pairName", "poolId", "tier", "bps", "program", "swapState", "reserveA", "reserveB", "lpSupply", "feesAccruedA", "feesAccruedB", "decimalsA", "decimalsB", "symbolA", "symbolB"];

test("switch off: a pool row has exactly today's sixteen fields, in today's order, and nothing else", () => {
  const row = poolRow(state, cfgTier, false);
  assert.deepEqual(Object.keys(row), TODAY);
  assert.equal(JSON.stringify(row), JSON.stringify({
    pairId: "USDC-SOL", pairName: "USDC / SOL", poolId: 30, tier: "0.30%", bps: 30, program: "PROG", swapState: "S30", reserveA: "100", reserveB: "200", lpSupply: "300",
    feesAccruedA: "1", feesAccruedB: "2", decimalsA: 6, decimalsB: 9, symbolA: "USDC", symbolB: "SOL",
  }));
});

test("switch off: the whole body is { ok, pools, snapshotAgeMs } and nothing else, whatever flags were asked", () => {
  const body = poolsBody({ rows: [poolRow(state, cfgTier, false)], snapshotAgeMs: 12, unlisted: null });
  assert.equal(JSON.stringify(body), JSON.stringify({ ok: true, pools: [poolRow(state, cfgTier, false)], snapshotAgeMs: 12 }));
});

test("switch on: every row keeps today's fields and gains the mints, addresses, fees, token facts and source; a configured pool is a verified, configured token pair", () => {
  const row = poolRow(state, cfgTier, true);
  assert.deepEqual(Object.keys(row).slice(0, TODAY.length), TODAY);
  assert.equal(row.source, "config");
  assert.equal(row.listed, true);
  assert.deepEqual([row.mintA, row.mintB, row.vaultA, row.vaultB, row.poolMint, row.authority], [USDC, WSOL, "VA", "VB", "LP", "AUTH30"]);
  assert.deepEqual([row.feeTradeNum, row.feeTradeDen, row.feeOwnerNum, row.feeOwnerDen], [25, 10000, 5, 10000]);
  assert.deepEqual(row.tokenA, { mint: USDC, symbol: "USDC", name: null, decimals: 6, tokenProgram: TOKEN_PROGRAM, verified: true, lookalikeOf: null, configured: true });
  assert.deepEqual(row.tokenB, { mint: WSOL, symbol: "SOL", name: null, decimals: 9, tokenProgram: TOKEN_PROGRAM, verified: true, lookalikeOf: null, configured: true });
  assert.equal(row.routable, true);
  assert.equal(row.listing, undefined);
  assert.equal(row.creator, undefined);
});

const openTier = {
  ...cfgTier, pairId: `X-Y`, pairName: "FOO / BAR", poolId: -5, swapState: "SOPEN", symbols: { A: "FOO", B: "BAR" }, symbolA: "FOO", symbolB: "BAR",
  source: "open", listed: true, routable: true, creator: "CREATOR", listing: { status: "listed", reason: "ok", tvlUsd: 5000 },
  tokenA: { mint: "MA", symbol: "FOO", name: "Foo", decimals: 6, verified: true, lookalikeOf: null, configured: false },
  tokenB: { mint: "MB", symbol: "BAR", name: "Bar", decimals: 9, verified: true, lookalikeOf: null, configured: false },
};

test("switch on: a listed open pool has the same shape, with its creator, its listing and its token facts", () => {
  const row = poolRow({ ...state, swapState: "SOPEN", symbolA: "FOO", symbolB: "BAR", poolId: -5 }, openTier, true);
  assert.deepEqual(Object.keys(row), Object.keys(poolRow(state, cfgTier, true)).concat(["creator", "listing"]));
  assert.equal(row.source, "open");
  assert.equal(row.creator, "CREATOR");
  assert.deepEqual(row.listing, { status: "listed", reason: "ok", tvlUsd: 5000 });
  assert.equal(row.tokenA.symbol, "FOO");
  assert.equal(row.tokenB.verified, true);
  assert.equal(row.routable, true);
});

test("an open pool that is not routable says so on its row (an unlisted Token-2022 pool shows no trade control)", () => {
  const u = unlistedRow({ ...openTier, listed: false, routable: false });
  assert.equal(u.routable, false);
  assert.equal(poolRow(state, { ...openTier, routable: undefined }, true).routable, true);
});

test("an unlisted row has the same keys with no numbers: reserves, LP supply and accrued fees are null", () => {
  const row = unlistedRow({ ...openTier, listed: false, listing: { status: "unlisted", reason: "neither token is verified", tvlUsd: 12 }, feeTradeNum: null, feeTradeDen: null, feeOwnerNum: null, feeOwnerDen: null });
  assert.deepEqual(Object.keys(row), Object.keys(poolRow(state, openTier, true)));
  for (const k of ["reserveA", "reserveB", "lpSupply", "feesAccruedA", "feesAccruedB"]) assert.equal(row[k], null, k);
  assert.equal(row.listed, false);
  assert.equal(row.listing.reason, "neither token is verified");
  assert.equal(row.feeTradeNum, null);
});

test("?all=1 adds the page the unlisted rows came from; without it there is no such field", () => {
  const u = unlistedRow({ ...openTier, listed: false });
  const body = poolsBody({ rows: [poolRow(state, cfgTier, true)], snapshotAgeMs: 12, unlisted: { rows: [u], total: 9, limit: 50, offset: 0 } });
  assert.equal(body.pools.length, 2);
  assert.equal(body.pools[1].listed, false);
  assert.deepEqual(body.unlisted, { total: 9, limit: 50, offset: 0, returned: 1 });
  assert.equal("unlisted" in poolsBody({ rows: [], snapshotAgeMs: 1, unlisted: null }), false);
});
