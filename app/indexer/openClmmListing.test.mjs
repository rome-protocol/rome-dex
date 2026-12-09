// open CLMM pools, listing: the same rule as simple (both tokens verified AND both oracle-priced, value of vault_0 + vault_1 at or above the chain floor, hidden wins).
// The rpc, the token service, the price feed and the store are fakes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createOpenListingLoop } from "./openListing.mjs";
import { createPriceSource } from "./pricing.mjs";
import { createMemoryStore } from "./store.mjs";
import { TOKEN_PROGRAM } from "../lib/poolPda.mjs";
import { clmmVaults } from "../lib/clmmOpen.mjs";
import { CLMM, A, B, M0, M1, poolBytes } from "../lib/fixtures/clmmPool.mjs";

const USDC = A; // the fixtures' mint A stands for USDC, B for SOL (wrapped SOL)
const CLUSTER = "devnet";
const MINT_X = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs";
const chainOf = (over = {}) => ({
  chainId: "200010", name: "Hadrian", solanaCluster: CLUSTER, solanaRpc: "http://inhouse.invalid", evmRpc: "http://evm.invalid", oracle: { feeds: {} },
  dex: { dexProgram: "6uGAEN6UJgJUcDoUNHtGQoGwcSRSx4nEBtsYtfkhyaey", tiers: [] },
  clmm: { program: CLMM, router: "R", pools: [{ pool: "ConfiguredPool11111111111111111111111111111", mint0: USDC, mint1: B, symbol0: "USDC", symbol1: "SOL", decimals0: 6, decimals1: 9, vault0: "v0", vault1: "v1", feePips: 3000, tickSpacing: 64, tickArrays: {} }] },
  ...over,
});
const IDENTITIES = {
  [USDC]: { symbol: "USDC", name: "USD Coin", source: "registry" },
  [B]: { symbol: "SOL", name: "Wrapped SOL", source: "registry" },
  [MINT_X]: { symbol: "X", name: "X", source: "chain" },
};
const service = () => ({ async identity(_c, mint) { const id = IDENTITIES[mint]; if (!id) throw Object.assign(new Error("down"), { code: "unavailable" }); return { mint, ...id, logo: false }; } });
const mintAccount = (decimals) => { const d = new Uint8Array(82); d[44] = decimals; d[45] = 1; return { data: d, owner: TOKEN_PROGRAM }; };
const vaultAccount = (amount) => { const d = new Uint8Array(165); new DataView(d.buffer).setBigUint64(64, BigInt(amount), true); return { data: d, owner: TOKEN_PROGRAM }; };
const MINTS = { [USDC]: mintAccount(6), [B]: mintAccount(9), [MINT_X]: mintAccount(6) };

/** A stored ok CLMM pool and its two vaults' balances in raw units (mint_0 is the lower of the two mints). */
function pool({ mint0, mint1, raw0, raw1, fee = 3000, spacing = 64 }) {
  const p = poolBytes({ mint0, mint1, feePips: fee, spacing });
  const v = clmmVaults(p.address, mint0, mint1);
  return {
    address: p.address,
    row: { cluster: CLUSTER, address: p.address, program: CLMM, mint_a: mint0, mint_b: mint1, fee_bps: fee / 100, creator: null, first_seen_slot: 1, ok: true, routable: true, why: null },
    accounts: { [v.vault0]: vaultAccount(raw0), [v.vault1]: vaultAccount(raw1) },
  };
}
function fakeRpc(accounts) {
  const calls = [];
  return { calls, async accountsInfo(keys) { calls.push(keys); return { slot: 1, accounts: keys.map((k) => accounts[k] ?? null) }; } };
}
async function setup({ pools, chain = chainOf(), enabled = true, hidden = [], solPrice = 150, extraRows = [] } = {}) {
  const store = createMemoryStore();
  await store.insertOpenPools([...pools.map((p) => p.row), ...extraRows]);
  for (const a of hidden) store.state.openListing.set(`${chain.chainId}|${a}`, { chain_id: chain.chainId, address: a, hidden: true, listed: false, status: "hidden", reason: "hidden", tvl_usd: null, updated_at: 0 });
  const rpc = fakeRpc(Object.assign({}, MINTS, ...pools.map((p) => p.accounts)));
  const prices = createPriceSource({ fetchPrice: async (sym) => (sym === "SOL" ? { price: solPrice } : null) });
  const loop = createOpenListingLoop({ kind: "clmm", chains: [chain], rpcFor: () => rpc, service: service(), prices, store, enabled: () => enabled, now: () => 1_000_000 });
  return { loop, store, rpc, chain };
}
const listingOf = (store, chain, address) => store.state.openListing.get(`${chain.chainId}|${address}`);

test("both tokens verified and the priced value of the two vaults at or above the floor: listed, with the TVL", async () => {
  // mint_0 / mint_1 are sorted: price each by its configured symbol; USDC 1, SOL 150
  const p = pool({ mint0: M0, mint1: M1, raw0: M0 === USDC ? 2_000_000_000n : 20_000_000_000n, raw1: M1 === USDC ? 2_000_000_000n : 20_000_000_000n });
  // 2,000 USDC and 20 SOL (3,000 USD) = 5,000 USD
  const { loop, store, chain } = await setup({ pools: [p] });
  await loop.pass();
  const l = listingOf(store, chain, p.address);
  assert.equal(l.status, "listed"); assert.equal(l.listed, true);
  assert.equal(Number(l.tvl_usd), 5000);
});

test("below the floor: unlisted with the reason; the floor is the chain's own", async () => {
  const p = pool({ mint0: M0, mint1: M1, raw0: 1_000_000n, raw1: 1_000_000n });
  // 1 USDC + 0.001 SOL = about 1.15 USD: above a floor of 1, below the default of 1,000
  const { loop, store, chain } = await setup({ pools: [p], chain: chainOf({ openPoolFloorUsd: 1 }) });
  await loop.pass();
  assert.equal(listingOf(store, chain, p.address).status, "listed");
  const q = await setup({ pools: [p] });
  await q.loop.pass();
  assert.match(listingOf(q.store, q.chain, p.address).reason, /below the floor/);
});

test("an unverified token keeps the pool unlisted however much it holds", async () => {
  const a = MINT_X, b = B;
  const [m0, m1] = Buffer.compare(Buffer.from(a), Buffer.from(b)) < 0 ? [a, b] : [b, a];
  const p = pool({ mint0: m0, mint1: m1, raw0: 10_000_000_000_000n, raw1: 10_000_000_000_000n });
  const { loop, store, chain } = await setup({ pools: [p] });
  await loop.pass();
  assert.equal(listingOf(store, chain, p.address).status, "unlisted");
  assert.match(listingOf(store, chain, p.address).reason, /not verified/);
});

test("hidden wins over a pool that would be listed", async () => {
  const p = pool({ mint0: M0, mint1: M1, raw0: 2_000_000_000n, raw1: 2_000_000_000n });
  const { loop, store, chain } = await setup({ pools: [p], hidden: [p.address] });
  await loop.pass();
  const l = listingOf(store, chain, p.address);
  assert.equal(l.status, "hidden"); assert.equal(l.listed, false);
});

test("a pool the chains file already configures gets no listing row, nor does a refused pool", async () => {
  const cfgAddr = chainOf().clmm.pools[0].pool;
  const p = pool({ mint0: M0, mint1: M1, raw0: 2_000_000_000n, raw1: 2_000_000_000n });
  const configuredRow = { ...p.row, address: cfgAddr };
  const refused = { cluster: CLUSTER, address: "Refused111111111111111111111111111111111111", program: CLMM, mint_a: null, mint_b: null, fee_bps: null, creator: null, first_seen_slot: 1, ok: false, routable: false, why: "not in the tier table" };
  const { loop, store, chain } = await setup({ pools: [p], extraRows: [configuredRow, refused] });
  await loop.pass();
  assert.equal(listingOf(store, chain, cfgAddr), undefined);
  assert.equal(listingOf(store, chain, refused.address), undefined);
  assert.ok(listingOf(store, chain, p.address));
});

test("the pass reads vault accounts only (no state decode), tokens once, and writes nothing with the switch off", async () => {
  const p = pool({ mint0: M0, mint1: M1, raw0: 2_000_000_000n, raw1: 2_000_000_000n });
  const on = await setup({ pools: [p] });
  await on.loop.pass();
  const v = clmmVaults(p.address, M0, M1);
  assert.ok(on.rpc.calls.some((k) => k.includes(v.vault0) && k.includes(v.vault1)));
  assert.ok(!on.rpc.calls.some((k) => k.includes(p.address)), "the pool state is not needed");
  const off = await setup({ pools: [p], enabled: false });
  await off.loop.pass();
  assert.equal(off.rpc.calls.length, 0);
  assert.equal(off.store.state.openListing.size, 0);
});

test("a chain without a concentrated program is skipped", async () => {
  const chain = chainOf({ clmm: undefined });
  const { loop, rpc } = await setup({ pools: [], chain });
  await loop.pass();
  assert.equal(rpc.calls.length, 0);
});

test("the simple loop (default kind) does not touch CLMM rows", async () => {
  const p = pool({ mint0: M0, mint1: M1, raw0: 2_000_000_000n, raw1: 2_000_000_000n });
  const store = createMemoryStore();
  await store.insertOpenPools([p.row]);
  const rpc = fakeRpc({});
  const loop = createOpenListingLoop({ chains: [chainOf()], rpcFor: () => rpc, service: service(), prices: createPriceSource({ fetchPrice: async () => null }), store, enabled: () => true, now: () => 1 });
  await loop.pass();
  assert.equal(rpc.calls.length, 0);
  assert.equal(store.state.openListing.size, 0);
});
