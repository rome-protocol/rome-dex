// The pools Analytics counts beyond the configured simple ones (switch analytics-pools): the chain's concentrated pools and the LISTED open pools, from the same listing the
// Pools page reads. Unlisted, hidden, unverified and look-alike pools are out. No database: the query is a fake.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { resolveChain } from "../chains/server.mjs";
import { TOKEN_PROGRAM } from "../poolPda.mjs";
import { analyticsExtraPools, withLiveTvl } from "./analyticsPools.mjs";

const cfg = resolveChain("200010");
const MINT_X = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs";
const SOL = "So11111111111111111111111111111111111111112";
const USDC = cfg.dex.tiers[0].mintA;
function state(trade = [25n, 10000n], owner = [5n, 10000n]) {
  const d = new Uint8Array(308); d[0] = 2; d[1] = 1;
  const v = new DataView(d.buffer);
  [trade[0], trade[1], owner[0], owner[1]].forEach((x, i) => v.setBigUint64(195 + i * 8, x, true));
  return d;
}
const row = (over) => ({
  state: state(),
  address: "OpenPool1", program: cfg.dex.dexProgram, mint_a: MINT_X, mint_b: SOL, fee_bps: 30, creator: null, routable: true, status: "listed", reason: "ok", hidden: false, tvl_usd: 5000,
  sym_a: "XTK", name_a: "X token", dec_a: 6, tp_a: TOKEN_PROGRAM, ver_a: true, look_a: null, sym_b: null, name_b: null, dec_b: 9, tp_b: TOKEN_PROGRAM, ver_b: true, look_b: null, ...over,
});
const rowsFor = (simple, clmm) => async (text, params) => ({ rows: params[2] === cfg.dex.dexProgram ? simple : params[2] === cfg.clmm.program ? clmm : [] });

test("off: with open pools not asked for, only the chain's concentrated pools are listed and the database is not read", async () => {
  const query = async () => { throw new Error("asked"); };
  const list = await analyticsExtraPools({ cfg, query, open: false });
  assert.equal(list.length, cfg.clmm.pools.length);
  const c = cfg.clmm.pools[0];
  assert.deepEqual([list[0].swapState, list[0].kind, list[0].source, list[0].href, list[0].symbolA, list[0].symbolB], [c.pool, "clmm", "configured", `/clmm?pool=${c.pool}`, c.symbol0, c.symbol1]);
  assert.equal(list[0].feeRate, c.feePips / 1e6);
  assert.ok(list[0].poolId < 0); // a negative id never meets a configured pool's id
});

test("a chain with no concentrated program lists none", async () => {
  assert.deepEqual(await analyticsExtraPools({ cfg: { ...cfg, clmm: undefined }, query: async () => ({ rows: [] }), open: false }), []);
});

test("a listed open simple pool and a listed open concentrated pool join, with their symbols, fee rate, link and listing value", async () => {
  const clmmRow = row({ address: "OpenClmm1", program: cfg.clmm.program, fee_bps: 5, tvl_usd: 7000 });
  const list = await analyticsExtraPools({ cfg, query: rowsFor([row()], [clmmRow]), open: true });
  const s = list.find((p) => p.swapState === "OpenPool1");
  assert.deepEqual([s.kind, s.source, s.href, s.symbolA, s.tier, s.bps, s.feeRate, s.listedTvlUsd, s.decimalsA, s.decimalsB], ["simple", "open", "/pools/OpenPool1", "XTK", "0.30%", 30, 0.0025, 5000, 6, 9]);
  assert.deepEqual([s.mintA, s.mintB], [MINT_X, SOL]);
  const c = list.find((p) => p.swapState === "OpenClmm1");
  assert.deepEqual([c.kind, c.href, c.tier, c.feeRate, c.listedTvlUsd], ["clmm", "/clmm?pool=OpenClmm1", "0.05%", 0.0005, 7000]);
  assert.notEqual(s.poolId, c.poolId);
});

test("an open simple pool counts the LP share of its fee, not the whole tier: 0.30% pays 0.25% to LPs, from its state or from the tier", async () => {
  const fromState = await analyticsExtraPools({ cfg, open: true, query: rowsFor([row({ address: "S1", state: state([100n, 10000n], [0n, 10000n]), fee_bps: 100 })], []) });
  assert.equal(fromState.find((p) => p.swapState === "S1").feeRate, 0.01);
  const fromTier = await analyticsExtraPools({ cfg, open: true, query: rowsFor([row({ address: "S2", state: null }), row({ address: "S3", state: null, fee_bps: 5 }), row({ address: "S4", state: null, fee_bps: 100 })], []) });
  assert.deepEqual(["S2", "S3", "S4"].map((a) => fromTier.find((p) => p.swapState === a).feeRate), [0.0025, 0.0005, 0.01]);
  const unknown = await analyticsExtraPools({ cfg, open: true, query: rowsFor([row({ address: "S5", state: null, fee_bps: 77 })], []) });
  assert.ok(!unknown.some((p) => p.swapState === "S5")); // an unknown tier with no state: left out, never guessed
});

test("not listed, hidden, unverified, look-alike and configured pools are left out", async () => {
  const configuredPool = cfg.clmm.pools[0].pool;
  const list = await analyticsExtraPools({
    cfg, open: true,
    query: rowsFor([
      row({ address: "A1", status: "unlisted" }), row({ address: "A2", hidden: true }), row({ address: "A3", status: "hidden" }),
      row({ address: "A4", ver_a: false }), row({ address: "A5", mint_b: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", look_b: SOL }), row({ address: "A6", look_a: USDC }),
      row({ address: "Good" }),
    ], [row({ address: configuredPool, program: cfg.clmm.program })]),
  });
  assert.deepEqual(list.filter((p) => p.source === "open").map((p) => p.swapState), ["Good"]);
  assert.equal(list.filter((p) => p.swapState === configuredPool).length, 1); // the configured one, once
  assert.equal(list.find((p) => p.swapState === configuredPool).source, "configured");
});

test("a pool configured on ANOTHER served chain (a shared cluster) is left out of this chain's open pools: the indexer writes its rows to `actions`, which this table read never asks", async () => {
  const other = { ...cfg, chainId: 999, dex: { ...cfg.dex, tiers: [{ ...cfg.dex.tiers[0], swapState: "OnChainY" }] }, clmm: { ...cfg.clmm, pools: [{ ...cfg.clmm.pools[0], pool: "ClmmOnY" }] } };
  const rows = [row({ address: "OnChainY" }), row({ address: "Good" })];
  const clmmRows = [row({ address: "ClmmOnY", program: cfg.clmm.program, fee_bps: 5 })];
  const alone = await analyticsExtraPools({ cfg, open: true, query: rowsFor(rows, clmmRows) });
  assert.deepEqual(alone.filter((p) => p.source === "open").map((p) => p.swapState).sort(), ["ClmmOnY", "Good", "OnChainY"]); // one chain served: nothing else configured
  const both = await analyticsExtraPools({ cfg, open: true, query: rowsFor(rows, clmmRows), chains: [cfg, other] });
  assert.deepEqual(both.filter((p) => p.source === "open").map((p) => p.swapState), ["Good"]);
});

test("a pool whose decimals are not stored is left out, never guessed", async () => {
  const list = await analyticsExtraPools({ cfg, open: true, query: rowsFor([row({ dec_a: null })], []) });
  assert.ok(!list.some((p) => p.swapState === "OpenPool1"));
});

const prices = (m) => (mint) => (mint in m ? m[mint] : null);

test("withLiveTvl: an open simple pool takes its listing value, partial when a side has no price, naming the unpriced token; both priced is whole", () => {
  const base = { swapState: "S", kind: "simple", source: "open", symbolA: "XTK", symbolB: "SOL", mintA: MINT_X, mintB: SOL, listedTvlUsd: 5000 };
  const [whole] = withLiveTvl([base], prices({ [MINT_X]: 2, [SOL]: 150 }));
  assert.deepEqual([whole.tvlUsd, whole.tvlPartial, whole.tvlUnpriced], [5000, false, null]);
  const [part] = withLiveTvl([base], prices({ [SOL]: 150 }));
  assert.deepEqual([part.tvlUsd, part.tvlPartial, part.tvlUnpriced], [5000, true, "XTK"]);
});

test("withLiveTvl: a concentrated pool needs both tokens priced: one priced side gives no TVL (partial, naming the token), none gives no TVL", () => {
  const base = { swapState: "C", kind: "clmm", source: "open", symbolA: "XTK", symbolB: "SOL", mintA: MINT_X, mintB: SOL, listedTvlUsd: 7000 };
  assert.deepEqual(((x) => [x.tvlUsd, x.tvlPartial, x.tvlUnpriced])(withLiveTvl([base], prices({ [MINT_X]: 2, [SOL]: 150 }))[0]), [7000, false, null]);
  assert.deepEqual(((x) => [x.tvlUsd, x.tvlPartial, x.tvlUnpriced])(withLiveTvl([base], prices({ [SOL]: 150 }))[0]), [null, true, "XTK"]);
  assert.deepEqual(((x) => [x.tvlUsd, x.tvlPartial])(withLiveTvl([base], prices({}))[0]), [null, true]);
});

test("withLiveTvl leaves a configured pool's own figure alone", () => {
  const [p] = withLiveTvl([{ swapState: "K", kind: "clmm", source: "configured", tvlUsd: 123, tvlPartial: false, mintA: SOL, mintB: USDC }], prices({}));
  assert.equal(p.tvlUsd, 123);
});
