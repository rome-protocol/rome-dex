import { test } from "node:test";
import assert from "node:assert/strict";
import { DAY, readAnalyticsRows, shapeAnalytics } from "./analyticsQuery.mjs";

const NOW = 20_000 * DAY + 3600; // 01:00 UTC on day 20,000
const pool = (over) => ({ poolId: 30, pairId: "USDC-SOL", tier: "0.30%", bps: 30, symbolA: "USDC", symbolB: "SOL", decimalsA: 6, decimalsB: 9, mintA: "mA", mintB: "mB", swapState: "P1", feeTradeNum: 25, feeTradeDen: 10000, tvlUsd: 1000, lpSupply: "5", ...over });
const rows = (over) => ({ agg: [], daily: [], tvlDaily: [], tvlBefore: [], recent: [], through: null, windowStart: 0, ...over });

test("daily buckets are UTC days with today last; days outside the 30 are left out", () => {
  const r = shapeAnalytics([pool()], rows({
    agg: [{ pool: "P1", swaps: 3, evm_swaps: 1, sol_swaps: 2, vol_all: "300", evm_vol: "100", sol_vol: "200", vol_24h: "50", vol_7d: "120", vol_30d: "300", first_time: String(19_950 * DAY) }],
    daily: [{ pool: "P1", day: "20000", vol: "50" }, { pool: "P1", day: "19971", vol: "250" }, { pool: "P1", day: "19970", vol: "999" }],
  }), NOW);
  const p = r.pools[0];
  assert.equal(p.dailyVolumeUsd.length, 30);
  assert.equal(p.dailyVolumeUsd[29], 50); // today
  assert.equal(p.dailyVolumeUsd[0], 250); // 29 days ago
  assert.equal(p.dailyVolumeUsd.reduce((a, b) => a + b, 0), 300); // day 19970 is 30 days ago: not in the window
  assert.equal(p.feesUsd24h, 50 * 0.0025);
  assert.deepEqual(r.dailyFeesUsd.map((x) => x), p.dailyVolumeUsd.map((x) => x * 0.0025));
  assert.equal(r.totals.volumeUsd30d, 300);
  assert.deepEqual([r.laneSplit.evmPct, r.laneSplit.solPct], [33, 67]);
  assert.equal(r.indexedSinceBlockTime, 19_950 * DAY);
  assert.equal(p.aprPct, ((50 * 0.0025 * 365) / 1000) * 100);
});

test("daily TVL is the last action's value of each day, carried over quiet days, starting from the value before the window", () => {
  const r = shapeAnalytics([pool(), pool({ poolId: 5, swapState: "P2", tvlUsd: null })], rows({
    tvlBefore: [{ pool: "P1", tvl_usd_after: "900" }],
    tvlDaily: [{ pool: "P1", day: "19975", tvl_usd_after: "950" }, { pool: "P1", day: "19999", tvl_usd_after: "1000" }, { pool: "P2", day: "19990", tvl_usd_after: "10" }],
  }), NOW);
  const p1 = r.pools[0].dailyTvlUsd;
  assert.equal(p1[0], 900); // before any action in the window
  assert.equal(p1[3], 900);
  assert.equal(p1[4], 950); // day 19975 is bucket 4 (day 19971 is bucket 0)
  assert.equal(p1[28], 1000);
  assert.equal(p1[29], 1000); // carried to today
  const p2 = r.pools[1].dailyTvlUsd;
  assert.equal(p2[0], null);
  assert.equal(p2[19], 10);
  assert.equal(r.dailyTvlUsd[0], 900); // protocol: the pools that have a value
  assert.equal(r.dailyTvlUsd[29], 1010);
});

test("a pool valued on one priced side is partial: the figure, the marker and the unpriced token pass through; the totals are partial; no APR is stated on an incomplete value", () => {
  const agg = [{ pool: "P1", swaps: 1, evm_swaps: 1, sol_swaps: 0, vol_all: "300", evm_vol: "300", sol_vol: "0", vol_24h: "50", vol_7d: "50", vol_30d: "50", first_time: String(19_950 * DAY) }];
  const r = shapeAnalytics([pool({ tvlUsd: 840, tvlPartial: true, tvlUnpriced: "mSOL" }), pool({ poolId: 5, swapState: "P2", tvlUsd: 100 })], rows({ agg }), NOW);
  assert.equal(r.pools[0].tvlUsd, 840);
  assert.equal(r.pools[0].tvlPartial, true);
  assert.equal(r.pools[0].tvlUnpriced, "mSOL");
  assert.equal(r.pools[0].aprPct, null);
  assert.equal(r.pools[1].tvlPartial, false);
  assert.equal(r.pools[1].tvlUnpriced, null);
  assert.equal(r.totals.tvlUsd, 940);
  assert.equal(r.totals.tvlPartial, true);
  assert.equal(shapeAnalytics([pool()], rows(), NOW).totals.tvlPartial, false);
});

test("recent actions: the pair, display amounts of each token, a short trader, the signature", () => {
  const r = shapeAnalytics([pool()], rows({
    recent: [
      { block_time: String(NOW - 5), pool: "P1", kind: "swap", lane: "solana", status: "success", trader: "HKQMGv77NhXkPmDRAgt3pRmwNyLz1DfvrHquLyAVZmw7", token_a: "mB", amount_a: "1500000000", token_b: "mA", amount_b: "150000000", usd_value: "150.5", solana_signature: "sig1", rubicon_tx_hash: null },
      { block_time: String(NOW - 9), pool: "P1", kind: "swap", lane: "evm", status: "failed", trader: "0x244655a239d76c2d0ce8a468c5c4277784098764", token_a: null, amount_a: null, token_b: null, amount_b: null, usd_value: null, solana_signature: "sig2", rubicon_tx_hash: "0xabc" },
    ],
  }), NOW);
  assert.deepEqual(r.recent[0], { time: NOW - 5, poolId: 30, pair: "USDC / SOL", tier: "0.30%", kind: "swap", lane: "solana", status: "success", amountA: 1.5, symbolA: "SOL", amountB: 150, symbolB: "USDC", usdValue: 150.5, trader: "HKQM…Zmw7", signature: "sig1", evmTxHash: null });
  assert.equal(r.recent[1].trader, "0x2446…8764");
  assert.equal(r.recent[1].evmTxHash, "0xabc");
  assert.deepEqual([r.recent[1].amountA, r.recent[1].symbolA, r.recent[1].usdValue], [null, null, null]);
});

test("a pool with no actions has zero volume and no first time; no database row for indexed_through gives null", () => {
  const r = shapeAnalytics([pool()], rows(), NOW);
  assert.equal(r.pools[0].volumeUsdAll, 0);
  assert.equal(r.pools[0].indexedSinceBlockTime, null);
  assert.equal(r.laneSplit, null);
  assert.equal(r.indexedThrough, null);
  assert.equal(r.truncated, false);
});

test("readAnalyticsRows asks six questions of the database, always for this chain's pools only", async () => {
  const seen = [];
  const out = await readAnalyticsRows(async (text, params) => { seen.push([text, params]); return { rows: [] }; }, ["P1"], NOW);
  assert.equal(seen.length, 6);
  assert.ok(seen.slice(0, 5).every(([, params]) => JSON.stringify(params[0]) === '["P1"]'));
  assert.equal(out.through, null);
});

// ---- the pools of pool_actions (concentrated pools, listed open pools): switch analytics-pools ----

test("readAnalyticsRows with extra pools asks the same five questions of pool_actions for those pools only, and the configured pools' rows are read from actions as before", async () => {
  const seen = [];
  await readAnalyticsRows(async (text, params) => { seen.push([text, params]); return { rows: [] }; }, ["P1"], NOW, ["X1", "X2"]);
  assert.equal(seen.length, 11); // five per table and indexed_through once
  const from = (t) => seen.filter(([text]) => new RegExp(`FROM ${t}\\b`).test(text));
  assert.equal(from("actions").length, 5);
  assert.equal(from("pool_actions").length, 5);
  assert.ok(from("pool_actions").every(([, params]) => JSON.stringify(params[0]) === '["X1","X2"]'));
  assert.ok(from("actions").every(([, params]) => JSON.stringify(params[0]) === '["P1"]'));
});

test("with no extra pools pool_actions is never asked (the switch is off, or the table does not exist yet)", async () => {
  const seen = [];
  await readAnalyticsRows(async (text) => { seen.push(text); return { rows: [] }; }, ["P1"], NOW, []);
  assert.ok(seen.every((t) => !t.includes("pool_actions")));
});

test("the recent list of both tables is merged newest first and cut to 50", async () => {
  const mk = (pool, t, sig) => ({ block_time: String(t), slot: String(t), ix_index: 0, pool, kind: "swap", lane: "solana", status: "success", trader: "w", token_a: "mA", amount_a: "1", token_b: "mB", amount_b: "1", usd_value: "1", solana_signature: sig, rubicon_tx_hash: null });
  const a = Array.from({ length: 40 }, (_, i) => mk("P1", NOW - 100 - 2 * i, `a${i}`));
  const b = Array.from({ length: 40 }, (_, i) => mk("X1", NOW - 101 - 2 * i, `b${i}`));
  const out = await readAnalyticsRows(async (text) => ({ rows: /FROM pool_actions/.test(text) && text.includes("ORDER BY block_time DESC") ? b : /FROM actions/.test(text) && text.includes("ORDER BY block_time DESC") ? a : [] }), ["P1"], NOW, ["X1"]);
  assert.equal(out.recent.length, 50);
  assert.deepEqual(out.recent.slice(0, 4).map((r) => r.solana_signature), ["a0", "b0", "a1", "b1"]);
  assert.ok(out.recent.every((r, i, all) => i === 0 || Number(all[i - 1].block_time) >= Number(r.block_time)));
});

const clmm = (over) => ({ poolId: -7, pairId: "m0-m1", tier: "0.30%", bps: 30, symbolA: "SOL", symbolB: "USDC", decimalsA: 9, decimalsB: 6, mintA: "m0", mintB: "m1", swapState: "X1", feeRate: 0.003, kind: "clmm", href: "/clmm?pool=X1", tvlUsd: 2000, lpSupply: "0", ...over });

test("a concentrated pool's fees follow its own fee rate, it states no APR, and it carries its kind, address and link", () => {
  const agg = [{ pool: "X1", swaps: 2, evm_swaps: 1, sol_swaps: 1, vol_all: "1000", evm_vol: "400", sol_vol: "600", vol_24h: "1000", vol_7d: "1000", vol_30d: "1000", first_time: String(19_990 * DAY) }];
  const r = shapeAnalytics([clmm()], rows({ agg }), NOW);
  const p = r.pools[0];
  assert.equal(p.feesUsd24h, 3);
  assert.equal(p.aprPct, null);
  assert.deepEqual([p.kind, p.address, p.href], ["clmm", "X1", "/clmm?pool=X1"]);
  assert.equal(r.totals.feesUsd24h, 3);
  assert.deepEqual([r.laneSplit.evmSwaps, r.laneSplit.solSwaps], [1, 1]);
});

test("the totals and the daily series add the pools of both tables; the recent rows of a concentrated pool link its range screen", () => {
  const agg = (pool, vol) => ({ pool, swaps: 1, evm_swaps: 0, sol_swaps: 1, vol_all: vol, evm_vol: "0", sol_vol: vol, vol_24h: vol, vol_7d: vol, vol_30d: vol, first_time: String(19_990 * DAY) });
  const r = shapeAnalytics([pool(), clmm()], rows({
    agg: [agg("P1", "100"), agg("X1", "1000")],
    daily: [{ pool: "P1", day: "20000", vol: "100" }, { pool: "X1", day: "20000", vol: "1000" }],
    tvlDaily: [{ pool: "X1", day: "20000", tvl_usd_after: "1900" }],
    recent: [{ block_time: String(NOW - 5), pool: "X1", kind: "swap", lane: "evm", status: "success", trader: "0x244655a239d76c2d0ce8a468c5c4277784098764", token_a: "m0", amount_a: "1000000000", token_b: "m1", amount_b: "150000000", usd_value: "150", solana_signature: "s", rubicon_tx_hash: "0xabc" }],
  }), NOW);
  assert.equal(r.totals.volumeUsd24h, 1100);
  assert.equal(r.dailyVolumeUsd[29], 1100);
  assert.equal(r.dailyTvlUsd[29], 1900);
  assert.equal(r.totals.feesUsd24h, 100 * 0.0025 + 1000 * 0.003);
  assert.deepEqual([r.recent[0].pair, r.recent[0].lane, r.recent[0].href, r.recent[0].amountA, r.recent[0].symbolA], ["SOL / USDC", "evm", "/clmm?pool=X1", 1, "SOL"]);
});

test("a concentrated pool with an unpriced token has no TVL and marks the totals partial; it never adds a made-up figure", () => {
  const r = shapeAnalytics([pool({ tvlUsd: 100 }), clmm({ tvlUsd: null, tvlPartial: true, tvlUnpriced: "mSOL" })], rows(), NOW);
  assert.equal(r.pools[1].tvlUsd, null);
  assert.equal(r.pools[1].tvlUnpriced, "mSOL");
  assert.equal(r.totals.tvlUsd, 100);
  assert.equal(r.totals.tvlPartial, true);
  assert.equal(r.totals.concentratedTvlUsd, 0);
});

test("totals.tvlUsd stays the simple pools' and concentratedTvlUsd is the concentrated pools' (the headline is their sum)", () => {
  const r = shapeAnalytics([pool({ tvlUsd: 100 }), clmm({ tvlUsd: 2000 }), clmm({ swapState: "X2", tvlUsd: 500 })], rows(), NOW);
  assert.deepEqual([r.totals.tvlUsd, r.totals.concentratedTvlUsd], [100, 2500]);
});
