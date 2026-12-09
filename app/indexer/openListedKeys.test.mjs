// The listed open pools' four accounts join the indexer's 3-s read (the site serves them from pool_accounts), and nothing else changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPoolAccountsLoop } from "./poolAccounts.mjs";
import { openListedGroups } from "./openListing.mjs";
import { createMemoryStore } from "./store.mjs";
import { resolvePoolAddresses, TOKEN_PROGRAM } from "../lib/poolPda.mjs";
import { PROGRAM, USDC, WSOL } from "./helpers.mjs";

const MINT_REG = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs";
const MINT_JUP = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const tier = (n) => ({ swapState: `S${n}`, vaultA: `A${n}`, vaultB: `B${n}`, poolMint: `M${n}` });
const chainOf = (rpc, tiers) => ({ chainId: "200010", solanaCluster: "devnet", solanaRpc: rpc, dex: { dexProgram: PROGRAM, tiers } });
const fakeRpcs = () => {
  const reads = [];
  const rpcFor = () => ({ multipleAccounts: async (keys) => { reads.push(keys); return { slot: 1, accounts: keys.map((k) => Buffer.from(k)) }; } });
  return { reads, rpcFor };
};

test("extraGroups: the extra accounts are read after the configured ones, in the same read, and written with them", async () => {
  const { reads, rpcFor } = fakeRpcs();
  const written = [];
  const loop = createPoolAccountsLoop({
    chains: [chainOf("rpc1", [tier(1)])], rpcFor, write: async (r) => { written.push(r); },
    extraGroups: async () => [["X", "XA", "XB", "XM"]],
  });
  await loop.pass();
  assert.deepEqual(reads, [["S1", "A1", "B1", "M1", "X", "XA", "XB", "XM"]]);
  assert.equal(written[0].length, 8);
});

test("extraGroups is asked again every pass: a pool listed between passes is read at the next one, a delisted one is dropped", async () => {
  const { reads, rpcFor } = fakeRpcs();
  let extra = [];
  const loop = createPoolAccountsLoop({ chains: [chainOf("rpc1", [tier(1)])], rpcFor, write: async () => {}, extraGroups: async () => extra });
  await loop.pass();
  extra = [["X", "XA", "XB", "XM"]];
  await loop.pass();
  extra = [];
  await loop.pass();
  assert.deepEqual(reads.map((r) => r.length), [4, 8, 4]);
});

test("a listed pool whose accounts do not fit the rest of a read stays whole: its four accounts are never split across reads", async () => {
  const { reads, rpcFor } = fakeRpcs();
  const tiers = Array.from({ length: 24 }, (_, i) => tier(i)); // 96 keys
  const loop = createPoolAccountsLoop({ chains: [chainOf("rpc1", tiers)], rpcFor, write: async () => {}, extraGroups: async () => [["X", "XA", "XB", "XM"], ["Y", "YA", "YB", "YM"]] });
  await loop.pass();
  assert.deepEqual(reads.map((r) => r.length), [100, 4]);
  assert.deepEqual(reads[1], ["Y", "YA", "YB", "YM"]);
  reads.length = 0;
  const full = createPoolAccountsLoop({ chains: [chainOf("rpc1", [...tiers, tier(99)])], rpcFor, write: async () => {}, extraGroups: async () => [["X", "XA", "XB", "XM"]] });
  await full.pass();
  assert.deepEqual(reads.map((r) => r.length), [100, 4]);
  assert.deepEqual(reads[1], ["X", "XA", "XB", "XM"]);
});

test("a failing extraGroups does not stop the configured pools: they are read, and the failure is logged once a minute", async () => {
  const { reads, rpcFor } = fakeRpcs();
  const logs = [];
  const loop = createPoolAccountsLoop({ chains: [chainOf("rpc1", [tier(1)])], rpcFor, write: async () => {}, extraGroups: async () => { throw new Error("db down"); }, log: (l) => logs.push(l), now: () => 5_000_000 });
  await loop.pass();
  await loop.pass();
  assert.equal(reads.length, 2);
  assert.deepEqual(reads[0], ["S1", "A1", "B1", "M1"]);
  assert.equal(logs.filter((l) => /db down/.test(l)).length, 1);
});

test("with no extraGroups the loop reads exactly the configured accounts (the switch off)", async () => {
  const { reads, rpcFor } = fakeRpcs();
  const loop = createPoolAccountsLoop({ chains: [chainOf("rpc1", [tier(1), tier(2)])], rpcFor, write: async () => {} });
  await loop.pass();
  assert.deepEqual(reads, [["S1", "A1", "B1", "M1", "S2", "A2", "B2", "M2"]]);
});

// ---- the groups of the listed open pools ----
const chain = chainOf("rpc1", []);
const openRow = (mintA, mintB, fee = 30, tp = TOKEN_PROGRAM) => ({ ...resolvePoolAddresses(PROGRAM, mintA, mintB, fee, tp, tp), mint_a: mintA, mint_b: mintB, fee_bps: fee });

async function storeWith(listing) {
  const store = createMemoryStore();
  const rows = [
    { mintA: MINT_REG, mintB: MINT_JUP, status: "listed" },
    { mintA: MINT_REG, mintB: USDC, status: "unlisted" },
    { mintA: MINT_JUP, mintB: WSOL, status: "hidden" },
  ];
  const pools = [], listings = [];
  for (const r of rows) {
    const a = openRow(r.mintA, r.mintB);
    pools.push({ cluster: "devnet", address: a.pool, program: PROGRAM, mint_a: r.mintA, mint_b: r.mintB, fee_bps: 30, creator: null, first_seen_slot: 1, ok: true, routable: true, why: null });
    listings.push({ chain_id: "200010", address: a.pool, tvl_usd: "5000", listed: r.status === "listed", status: r.status, reason: "x", updated_at: 1 });
  }
  await store.insertOpenPools(pools);
  await store.upsertOpenTokens([MINT_REG, MINT_JUP, USDC, WSOL].map((mint) => ({ chain_id: "200010", mint, decimals: 6, token_program: TOKEN_PROGRAM, symbol: "T", name: "T", source: "registry", verified: true, lookalike_of: null, checked_at: 1 })));
  await store.upsertOpenListing(listing ?? listings);
  return { store, pools };
}

test("openListedGroups: one group of [state, vault A, vault B, LP mint] per LISTED pool; unlisted and hidden pools are not in it", async () => {
  const { store } = await storeWith();
  const groups = await openListedGroups({ chain, store });
  const a = openRow(MINT_REG, MINT_JUP);
  assert.deepEqual(groups, [[a.pool, a.vaultA, a.vaultB, a.lpMint]]);
});

test("openListedGroups: a pool the operator hides drops out at the next pass, whatever the indexer computed", async () => {
  const { store, pools } = await storeWith();
  await store.upsertOpenListing([{ chain_id: "200010", address: pools[0].address, tvl_usd: "5000", listed: true, status: "listed", reason: "x", updated_at: 2 }]);
  assert.equal((await openListedGroups({ chain, store })).length, 1);
  store.state.openListing.set(`200010|${pools[0].address}`, { ...store.state.openListing.get(`200010|${pools[0].address}`), hidden: true, listed: false, status: "hidden" });
  assert.deepEqual(await openListedGroups({ chain, store }), []);
});

test("openListedGroups: a chain without a dex program or cluster has none, and nothing is asked", async () => {
  const store = createMemoryStore();
  let asked = 0;
  store.openListedPools = async () => { asked++; return []; };
  assert.deepEqual(await openListedGroups({ chain: { chainId: "1", dex: { tiers: [] } }, store }), []);
  assert.equal(asked, 0);
});
