// The pools the indexer follows beyond the chains file's simple tiers (switch analytics-pools): the chains file's concentrated pools, the LISTED open simple pools and the
// LISTED open concentrated pools, one entry per pool address, ready for syncPool. No chain call: the store is the in-memory one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { extraPoolList, placeExtras } from "./extraPools.mjs";
import { createMemoryStore } from "./store.mjs";
import { CLMM_SPEC } from "../lib/indexer-core.mjs";
import { clmmVaults } from "../lib/clmmOpen.mjs";
import { poolAddress, resolvePoolAddresses, TOKEN_PROGRAM } from "../lib/poolPda.mjs";
import { CLMM, A, B, M0, M1, poolBytes } from "../lib/fixtures/clmmPool.mjs";

const DEX = "6uGAEN6UJgJUcDoUNHtGQoGwcSRSx4nEBtsYtfkhyaey";
const programOf = (id) => ({ ["token_" + "program"]: id }); // the SPL token program column, built by name
const MINT_X = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs";
const CFG_POOL = "ConfiguredPool11111111111111111111111111111";
const chainOf = (over = {}) => ({
  chainId: "200010", name: "Hadrian", solanaCluster: "devnet", solanaRpc: "http://node.invalid", evmRpc: "http://evm.invalid", romeEvmProgramId: "RomeEvm1", oracle: { feeds: { SOL: "feed" } },
  dex: { dexProgram: DEX, tiers: [{ swapState: "SimpleConfigured", pairId: "USDC-SOL", mintA: A, mintB: B, symbols: { A: "USDC", B: "SOL" }, decimalsA: 6, decimalsB: 9 }] },
  orders: { program: "OrdersProg1", dexProgram: DEX },
  clmm: { program: CLMM, pools: [{ pool: CFG_POOL, mint0: B, mint1: A, symbol0: "SOL", symbol1: "USDC", decimals0: 9, decimals1: 6, vault0: "cv0", vault1: "cv1", feePips: 3000, tickSpacing: 64, tickArrays: {} }] },
  ...over,
});
const ON = { ROME_DEX_FEATURES: JSON.stringify({ "analytics-pools": "on", "open-pools": "on" }) };
const NO_OPEN = { ROME_DEX_FEATURES: JSON.stringify({ "analytics-pools": "on" }) };
const OFF = { ROME_DEX_FEATURES: JSON.stringify({ "open-pools": "on" }) };

async function openPool(store, { chainId = "200010", program, address, mintA, mintB, feeBps, listed = true, hidden = false }) {
  await store.insertOpenPools([{ cluster: "devnet", address, program, mint_a: mintA, mint_b: mintB, fee_bps: feeBps, creator: null, first_seen_slot: 1, ok: true, routable: true, why: null }]);
  await store.upsertOpenTokens([mintA, mintB].map((m) => ({ chain_id: chainId, mint: m, decimals: m === A ? 6 : 9, ...programOf(TOKEN_PROGRAM), symbol: "T", name: "T", source: "jupiter", verified: true, lookalike_of: null, checked_at: 1 })));
  await store.upsertOpenListing([{ chain_id: chainId, address, tvl_usd: "5000", listed, status: hidden ? "hidden" : listed ? "listed" : "unlisted", reason: "r", updated_at: 1 }]);
}

test("off: with analytics-pools off nothing is followed and the store is not asked", async () => {
  const store = createMemoryStore();
  store.openListedForIndex = async () => { throw new Error("asked"); };
  assert.deepEqual(await extraPoolList({ chains: [chainOf()], store, env: OFF }), []);
  assert.deepEqual(await extraPoolList({ chains: [chainOf()], store, env: {} }), []);
});

test("the chains file's concentrated pools are followed with the CLMM spec, vaults and mints of the config, priced through their chain", async () => {
  const store = createMemoryStore();
  const [p] = await extraPoolList({ chains: [chainOf()], store, env: NO_OPEN });
  assert.equal(p.swapState, CFG_POOL);
  assert.deepEqual([p.vaultA, p.vaultB, p.mintA, p.mintB, p.decimalsA, p.decimalsB], ["cv0", "cv1", B, A, 9, 6]);
  assert.deepEqual([p.kind, p.program, p.spec, p.noEstimate, p.extra], ["clmm", CLMM, CLMM_SPEC, true, true]);
  assert.deepEqual([p.chainId, p.solanaRpc, p.evmRpc], ["200010", "http://node.invalid", "http://evm.invalid"]);
  assert.deepEqual(p.romeEvm, ["RomeEvm1"]);
  assert.equal(p.orders, "OrdersProg1", "the pool carries its chain's orders program");
  assert.equal(p.priceCtx.symbols.get(A), "USDC");
  assert.deepEqual(p.priceCtx.feeds, { SOL: "feed" });
});

test("a listed open simple pool and a listed open concentrated pool are followed; unlisted, hidden and configured ones are not", async () => {
  const store = createMemoryStore();
  const simple = poolAddress(DEX, MINT_X, B, 30);
  await openPool(store, { program: DEX, address: simple, mintA: MINT_X, mintB: B, feeBps: 30 });
  const unlisted = poolAddress(DEX, MINT_X, A, 30);
  await openPool(store, { program: DEX, address: unlisted, mintA: MINT_X, mintB: A, feeBps: 30, listed: false });
  const hidden = poolAddress(DEX, MINT_X, B, 100);
  await openPool(store, { program: DEX, address: hidden, mintA: MINT_X, mintB: B, feeBps: 100, hidden: true });
  const cl = poolBytes({ mint0: M0, mint1: M1, feePips: 500, spacing: 8 });
  await openPool(store, { program: CLMM, address: cl.address, mintA: M0, mintB: M1, feeBps: 5 });
  await openPool(store, { program: CLMM, address: CFG_POOL, mintA: M0, mintB: M1, feeBps: 30 }); // an open row naming a configured pool: not an open pool
  const list = await extraPoolList({ chains: [chainOf()], store, env: ON });
  assert.deepEqual(list.map((p) => p.swapState).sort(), [CFG_POOL, cl.address, simple].sort());
  const s = list.find((p) => p.swapState === simple);
  const addr = resolvePoolAddresses(DEX, MINT_X, B, 30, TOKEN_PROGRAM, TOKEN_PROGRAM);
  assert.deepEqual([s.vaultA, s.vaultB, s.poolMint, s.kind, s.spec, s.program], [addr.vaultA, addr.vaultB, addr.lpMint, "simple", undefined, DEX]);
  assert.deepEqual([s.decimalsA, s.decimalsB], [9, 9].map((d, i) => (i === 0 ? 9 : 9)));
  const c = list.find((p) => p.swapState === cl.address);
  const v = clmmVaults(cl.address, M0, M1);
  assert.deepEqual([c.vaultA, c.vaultB, c.kind, c.spec, c.program], [v.vault0, v.vault1, "clmm", CLMM_SPEC, CLMM]);
});

test("open pools are not followed while open-pools is off, whatever the listing table holds", async () => {
  const store = createMemoryStore();
  const simple = poolAddress(DEX, MINT_X, B, 30);
  await openPool(store, { program: DEX, address: simple, mintA: MINT_X, mintB: B, feeBps: 30 });
  assert.deepEqual((await extraPoolList({ chains: [chainOf()], store, env: NO_OPEN })).map((p) => p.swapState), [CFG_POOL]);
});

test("a pool two chains of one cluster list is followed once, priced through the first chain that lists it", async () => {
  const store = createMemoryStore();
  const simple = poolAddress(DEX, MINT_X, B, 30);
  await openPool(store, { chainId: "200010", program: DEX, address: simple, mintA: MINT_X, mintB: B, feeBps: 30 });
  await openPool(store, { chainId: "121215", program: DEX, address: simple, mintA: MINT_X, mintB: B, feeBps: 30 });
  const second = chainOf({ chainId: "121215", name: "Esquilino", romeEvmProgramId: "RomeEvm2", evmRpc: "http://evm2.invalid" });
  const list = await extraPoolList({ chains: [chainOf(), second], store, env: ON });
  assert.equal(list.filter((p) => p.swapState === simple).length, 1);
  assert.equal(list.filter((p) => p.swapState === CFG_POOL).length, 1);
  const p = list.find((x) => x.swapState === simple);
  assert.equal(p.chainId, "200010");
  assert.deepEqual(p.romeEvm, ["RomeEvm1", "RomeEvm2"]); // an EVM-lane action through either chain's program counts
});

test("a pool whose token decimals are not read yet is left out for now, never guessed", async () => {
  const store = createMemoryStore();
  const simple = poolAddress(DEX, MINT_X, B, 30);
  await openPool(store, { program: DEX, address: simple, mintA: MINT_X, mintB: B, feeBps: 30 });
  store.state.openTokens.get(`200010|${MINT_X}`).decimals = null;
  assert.deepEqual((await extraPoolList({ chains: [chainOf()], store, env: ON })).map((p) => p.swapState), [CFG_POOL]);
});

test("placeExtras puts each pool in the group of its Solana RPC and program (making the group when it is new) and replaces the previous extras, leaving configured pools alone", () => {
  const configured = { swapState: "C" };
  const groups = new Map([["http://node.invalid|" + DEX, { program: DEX, rpc: "r", pools: [configured, { swapState: "old", extra: true }] }]]);
  const make = (e) => ({ program: e.program, rpc: "rpc-for-" + e.program, pools: [] });
  const a = { swapState: "A", extra: true, solanaRpc: "http://node.invalid", program: DEX };
  const b = { swapState: "B", extra: true, solanaRpc: "http://node.invalid", program: CLMM };
  placeExtras(groups, [a, b], make);
  assert.deepEqual(groups.get("http://node.invalid|" + DEX).pools, [configured, a]);
  assert.deepEqual(groups.get("http://node.invalid|" + CLMM).pools, [b]);
  assert.equal(groups.get("http://node.invalid|" + CLMM).rpc, "rpc-for-" + CLMM);
  placeExtras(groups, [], make);
  assert.deepEqual(groups.get("http://node.invalid|" + DEX).pools, [configured]);
  assert.deepEqual(groups.get("http://node.invalid|" + CLMM).pools, []);
});
