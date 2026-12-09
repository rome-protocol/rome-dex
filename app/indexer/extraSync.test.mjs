// An extra pool (a concentrated pool) read through syncPool and the program feed into pool_actions: priced by its own mints, progress kept, indexed_through (Civitas) untouched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { syncPool } from "./sync.mjs";
import { createProgramFeed } from "./programFeed.mjs";
import { createMemoryStore } from "./store.mjs";
import { createPriceSource, pricesForExtra } from "./pricing.mjs";
import { CLMM_SPEC } from "../lib/indexer-core.mjs";
import { b58encode, ROME_EVM_HADRIAN, USDC, WSOL } from "./helpers.mjs";

const CLMM = "cLMnFFfMWiY2112VJ57PjBmYRZkSBLxPnpd7DuzMS5i";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const POOL = {
  swapState: "DRJV98CXhHnWML6wpK81NkWHest4wUTcTUVQiAvZ6nPb", vaultA: "Bi3veaLpRmVwtkDE7ERWsPkfZEPydZcr3x7dTRDmuUHw", vaultB: "2krxPtrJCAghMFFn8roLm7cUxXHG242k7bgVHZBwPSvK",
  mintA: WSOL, mintB: USDC, decimalsA: 9, decimalsB: 6, program: CLMM, romeEvm: [ROME_EVM_HADRIAN], extra: true, kind: "clmm", spec: CLMM_SPEC, noEstimate: true,
  priceCtx: { symbols: new Map([[WSOL, "SOL"], [USDC, "USDC"]]), evmRpc: "x", feeds: {} },
};
const KEYS = ["payer", "userA", "userB", POOL.vaultA, POOL.vaultB, POOL.swapState];
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return [...b]; };
const bal = (accountIndex, amount) => ({ accountIndex, uiTokenAmount: { amount: String(amount) } });
const transfer = (source, destination, amount, stackHeight) => ({ program: "spl-token", programId: TOKEN, stackHeight, parsed: { type: "transfer", info: { source, destination, amount: String(amount) } } });
const swapTx = (signature, slot, inAmount, outAmount) => ({
  slot, blockTime: 1_800_000_000 + slot,
  transaction: { signatures: [signature], message: { accountKeys: KEYS.map((pubkey) => ({ pubkey, signer: pubkey === "payer" })), instructions: [{ programId: CLMM, accounts: [POOL.swapState, "payer", "userA", "userB", POOL.vaultA, POOL.vaultB, TOKEN, "ta0"], data: b58encode([7, 1, ...u64(inAmount), ...u64(0), ...new Array(16).fill(0)]) }] } },
  meta: { err: null, innerInstructions: [{ index: 0, instructions: [transfer("userA", POOL.vaultA, inAmount, 2), transfer(POOL.vaultB, "userB", outAmount, 2)] }], preTokenBalances: [bal(3, 10_000_000_000), bal(4, 5_000_000_000)], postTokenBalances: [bal(3, 10_000_000_000 + inAmount), bal(4, 5_000_000_000 - outAmount)] },
});
const TXS = [swapTx("s1", 100, 1_000_000_000, 150_000_000), swapTx("s2", 101, 2_000_000_000, 290_000_000)];
const byName = Object.fromEntries(TXS.map((t) => [t.transaction.signatures[0], t]));
const sigs = (list) => list.map((t) => ({ signature: t.transaction.signatures[0], slot: t.slot, blockTime: t.blockTime, err: null })).sort((a, b) => b.slot - a.slot);
const fakeRpc = (visible) => ({
  finalized: async () => ({ slot: 600_000_000, time: 1_800_000_000 }),
  async signatures(address, { before, until } = {}) {
    let list = sigs(visible);
    if (before) list = list.slice(list.findIndex((s) => s.signature === before) + 1);
    if (until) { const i = list.findIndex((s) => s.signature === until); if (i >= 0) list = list.slice(0, i); }
    return list;
  },
  async transaction(sig) { return structuredClone(byName[sig]) ?? null; },
});
const src = createPriceSource({ fetchPrice: async (sym) => (sym === "SOL" ? { price: 150 } : null) });
const deps = (rpc, store, extra = {}) => ({ rpc, store: store.extra, prices: { forPool: (p) => pricesForExtra(src, p) }, resolveSender: async () => null, allPools: [], ...extra });

test("a concentrated pool's swaps are written to pool_actions priced by its mints, with the progress; actions and indexed_through are not touched", async () => {
  const store = createMemoryStore();
  const r = await syncPool(POOL, deps(fakeRpc(TXS), store));
  assert.deepEqual(r, { signatures: 2, rows: 2, stopped: null });
  assert.equal(store.state.actions.size, 0);
  assert.deepEqual(store.state.through, { slot: 0, block_time: null });
  const rows = [...store.state.extraActions.values()];
  assert.deepEqual(rows.map((x) => [x.kind, x.lane, x.pool]), [["swap", "solana", POOL.swapState], ["swap", "solana", POOL.swapState]]);
  assert.equal(rows[0].usd_value, "150.000000"); // 1 SOL in at 150
  assert.equal(rows[0].tvl_usd_after, (11 * 150 + 4850 * 1).toFixed(6)); // both tokens priced: SOL at 150 and USDC at 1
  assert.equal(store.state.extraProgress.get(POOL.swapState).last_signature, "s2");
});

test("a second pass reads only what is new", async () => {
  const store = createMemoryStore();
  await syncPool(POOL, deps(fakeRpc(TXS.slice(0, 1)), store));
  const r = await syncPool(POOL, deps(fakeRpc(TXS), store));
  assert.deepEqual([r.signatures, r.rows], [1, 1]);
  assert.equal(store.state.extraActions.size, 2);
});

test("through the program feed: a pool that joins later is read from its own history, then from the feed, with no gap", async () => {
  const store = createMemoryStore();
  const pools = [];
  const chain = [TXS[0]];
  const rpc = { ...fakeRpc(chain), signatures: async (address, o = {}) => fakeRpc(chain).signatures(address, o) };
  const feed = createProgramFeed({ rpc, program: CLMM, pools });
  const run = async (pool, ctx) => !(await syncPool(pool, deps(ctx.rpc, store, { signatures: ctx.signatures }))).stopped;
  await feed.pass(run); // no pool yet: anchors the feed
  pools.push(POOL); // the pool is listed
  await feed.pass(run); // reads its own history (the first transaction)
  chain.push(TXS[1]);
  await feed.pass(run);
  assert.deepEqual([...store.state.extraActions.keys()].sort(), ["s1:0", "s2:0"]);
});
