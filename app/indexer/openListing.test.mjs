// Which open pools are listed. No chain call anywhere: the rpc, the token service, the price feed and the store are fakes.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_FLOOR_USD, isVerifiedSource, floorFor, configuredMintSymbols, lookalikeOf, resolveTokens, decideListing, createOpenListingLoop,
} from "./openListing.mjs";
import { createPriceSource } from "./pricing.mjs";
import { FeedDownError } from "../lib/oracleGateway.mjs";
import { createMemoryStore } from "./store.mjs";
import { resolvePoolAddresses, TOKEN_PROGRAM, TOKEN_2022_PROGRAM } from "../lib/poolPda.mjs";
import { PROGRAM, USDC, WSOL } from "./helpers.mjs";
import { poolSetChain, FIX } from "../lib/fixtures/poolSetChain.mjs";

const MINT_REG = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs"; // in the Rome registry
const MINT_JUP = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM"; // on Jupiter's verified list
const MINT_FAKE = "2krxPtrJCAghMFFn8roLm7cUxXHG242k7bgVHZBwPSvK"; // calls itself USDC; in neither
const MINT_JUPUSD = "So11111111111111111111111111111111111111115"; // on Jupiter's list, and its symbol is also USDC
const MINT_NONE = "Bi3veaLpRmVwtkDE7ERWsPkfZEPydZcr3x7dTRDmuUHw"; // in neither, a plain name
const CLUSTER = "devnet";
const CONFIGURED_POOL = "5td2ALwhjWYo58ABkSWht9HzVSLKxppxcAMbUV64TiKt";

const chainOf = (over = {}) => ({
  chainId: "200010", name: "Hadrian", solanaCluster: CLUSTER, solanaRpc: "http://inhouse.invalid", evmRpc: "http://evm.invalid",
  oracle: { feeds: {} },
  dex: { dexProgram: PROGRAM, tiers: [{ swapState: CONFIGURED_POOL, mintA: USDC, mintB: WSOL, symbols: { A: "USDC", B: "SOL" }, decimalsA: 6, decimalsB: 9 }] },
  ...over,
});

const IDENTITIES = {
  [USDC]: { symbol: "USDC", name: "USD Coin", source: "registry" },
  [WSOL]: { symbol: "SOL", name: "Wrapped SOL", source: "registry" },
  [MINT_REG]: { symbol: "REG", name: "Registered", source: "registry" },
  [MINT_JUP]: { symbol: "JUP", name: "Jupiter listed", source: "jupiter" },
  [MINT_FAKE]: { symbol: "USDC", name: "Fake USD Coin", source: "chain" },
  [MINT_NONE]: { symbol: "Wat", name: "Wat", source: "chain" },
  [MINT_JUPUSD]: { symbol: "USDC", name: "Other USD", source: "jupiter" },
  [FIX.rome]: { symbol: "ROME", name: "Rome", source: "registry" },
};
const fakeService = () => {
  const calls = [];
  return {
    calls,
    async identity(_chain, mint) {
      calls.push(mint);
      const id = IDENTITIES[mint];
      if (!id) throw Object.assign(new Error("down"), { code: "unavailable" });
      return { mint, ...id, logo: false };
    },
  };
};

const mintAccount = (decimals, owner = TOKEN_PROGRAM) => { const d = new Uint8Array(82); d[44] = decimals; d[45] = 1; return { data: d, owner }; };
const stateAccount = (feesA = 0n, feesB = 0n) => {
  const d = new Uint8Array(308); d[0] = 2; d[1] = 1;
  const v = new DataView(d.buffer); v.setBigUint64(292, feesA, true); v.setBigUint64(300, feesB, true);
  return { data: d, owner: PROGRAM };
};
const vaultAccount = (amount) => { const d = new Uint8Array(165); new DataView(d.buffer).setBigUint64(64, BigInt(amount), true); return { data: d, owner: TOKEN_PROGRAM }; };
const MINT_ACCOUNTS = { [USDC]: mintAccount(6), [WSOL]: mintAccount(9), [MINT_REG]: mintAccount(6), [MINT_JUP]: mintAccount(6), [MINT_FAKE]: mintAccount(6), [MINT_NONE]: mintAccount(6), [MINT_JUPUSD]: mintAccount(6), [FIX.rome]: mintAccount(9) };

/** An open pool row and the accounts the indexer reads for it. `rawA`, `rawB`: vault balances in raw units. */
function pool({ mintA, mintB, rawA, rawB, fee = 30, ok = true, routable = true, feesA = 0n, feesB = 0n }) {
  const r = resolvePoolAddresses(PROGRAM, mintA, mintB, fee, TOKEN_PROGRAM, TOKEN_PROGRAM);
  return {
    row: { cluster: CLUSTER, address: r.pool, program: PROGRAM, mint_a: mintA, mint_b: mintB, fee_bps: fee, creator: null, first_seen_slot: 1, ok, routable, why: null },
    accounts: { [r.pool]: stateAccount(feesA, feesB), [r.vaultA]: vaultAccount(rawA), [r.vaultB]: vaultAccount(rawB) },
    address: r.pool,
  };
}

function fakeRpc(accounts) {
  const calls = [];
  return {
    calls,
    async accountsInfo(keys) {
      calls.push(keys);
      return { slot: 100, accounts: keys.map((k) => accounts[k] ?? null) };
    },
  };
}

/** The loop over one chain with fakes. `usdcFeedPrice`: the USDC price is 1 by rule; SOL is 150 from the feed. */
async function setup({ pools, chain = chainOf(), enabled = true, service = fakeService(), hidden = [], solPrice = 150, fetchPrice, now = () => 1_000_000, loopOpts = {}, priceTtlMs = 30_000 } = {}) {
  const store = createMemoryStore();
  await store.insertOpenPools(pools.map((p) => p.row));
  for (const a of hidden) store.state.openListing.set(`${chain.chainId}|${a}`, { chain_id: chain.chainId, address: a, hidden: true, listed: false, status: "hidden", reason: "hidden by operator", tvl_usd: null, updated_at: 0 });
  const accounts = Object.assign({}, MINT_ACCOUNTS, ...pools.map((p) => p.accounts));
  const rpc = fakeRpc(accounts);
  const feed = fetchPrice ?? (async (sym) => (sym === "SOL" ? { price: solPrice } : null));
  const calls = { price: 0 };
  const prices = createPriceSource({ fetchPrice: async (...a) => { calls.price++; return feed(...a); }, latestReserves: store.latestReserves, ttlMs: priceTtlMs });
  const logs = [];
  const loop = createOpenListingLoop({ chains: [chain], rpcFor: () => rpc, service, prices, store, enabled: () => enabled, log: (l) => logs.push(l), now, ...loopOpts });
  return { loop, store, rpc, service, calls, logs, chain };
}
const listingOf = (store, chainId, address) => store.state.openListing.get(`${chainId}|${address}`);

// ---- who is verified ----

test("verified = the registry or Jupiter's verified list; a name read from the chain, or nothing, is not", () => {
  assert.equal(isVerifiedSource("registry"), true);
  assert.equal(isVerifiedSource("jupiter"), true);
  assert.equal(isVerifiedSource("chain"), false);
  assert.equal(isVerifiedSource("none"), false);
  assert.equal(isVerifiedSource(undefined), false);
});

test("resolveTokens: registry, Jupiter and neither; decimals and token program come from the mint account", async () => {
  const rpc = fakeRpc({ ...MINT_ACCOUNTS, [MINT_REG]: mintAccount(7, TOKEN_2022_PROGRAM) });
  const rows = await resolveTokens({ chain: chainOf(), mints: [MINT_REG, MINT_JUP, MINT_NONE], service: fakeService(), rpc, now: 5 });
  const by = Object.fromEntries(rows.map((r) => [r.mint, r]));
  assert.deepEqual(by[MINT_REG], { chain_id: "200010", mint: MINT_REG, decimals: 7, token_program: TOKEN_2022_PROGRAM, symbol: "REG", name: "Registered", source: "registry", verified: true, lookalike_of: null, checked_at: 5 });
  assert.equal(by[MINT_JUP].source, "jupiter");
  assert.equal(by[MINT_JUP].verified, true);
  assert.equal(by[MINT_NONE].source, "chain");
  assert.equal(by[MINT_NONE].verified, false);
  assert.equal(rpc.calls.length, 1); // one batched read for all three mints
});

test("resolveTokens: a look-alike symbol is not verified and names the configured token it imitates", async () => {
  const rows = await resolveTokens({ chain: chainOf(), mints: [MINT_FAKE, USDC], service: fakeService(), rpc: fakeRpc(MINT_ACCOUNTS), now: 5 });
  const fake = rows.find((r) => r.mint === MINT_FAKE);
  assert.equal(fake.symbol, "USDC");
  assert.equal(fake.verified, false);
  assert.equal(fake.lookalike_of, USDC);
  assert.equal(rows.find((r) => r.mint === USDC).lookalike_of, null); // the configured token is not its own look-alike
});

test("resolveTokens: identities are asked a few at a time, never fifty in series, and the rows keep the order of the mints", async () => {
  const mints = [USDC, WSOL, MINT_REG, MINT_JUP, MINT_FAKE, MINT_NONE, MINT_JUPUSD];
  let open = 0, peak = 0;
  const service = {
    async identity(_c, mint) {
      open++; peak = Math.max(peak, open);
      await new Promise((r) => setTimeout(r, 5));
      open--;
      return { mint, ...IDENTITIES[mint], logo: false };
    },
  };
  const rows = await resolveTokens({ chain: chainOf(), mints, service, rpc: fakeRpc(MINT_ACCOUNTS), now: 5 });
  assert.deepEqual(rows.map((r) => r.mint), mints);
  assert.ok(peak > 1 && peak <= 5, `peak ${peak}`);
});

test("an unverified token (read from the chain, or nothing) is asked again hourly three times, then once a day; a verified one stays on its own schedule", async () => {
  const p = pool({ mintA: USDC, mintB: MINT_NONE, rawA: 5_000_000_000n, rawB: 9n, fee: 30 });
  const clk = { t: 1_000_000 };
  const t = await setup({ pools: [p], now: () => clk.t });
  const asked = () => t.service.calls.filter((m) => m === MINT_NONE).length;
  const H = 3600_000;
  await t.loop.pass(); // first read: miss 1
  assert.equal(asked(), 1);
  clk.t += H + 1; await t.loop.pass(); // miss 2
  assert.equal(asked(), 2);
  clk.t += H + 1; await t.loop.pass(); // miss 3
  assert.equal(asked(), 3);
  clk.t += H + 1; await t.loop.pass(); // backed off: a day, not an hour
  clk.t += 5 * H; await t.loop.pass();
  assert.equal(asked(), 3);
  clk.t += 24 * H; await t.loop.pass();
  assert.equal(asked(), 4);
});

test("a token that turns verified leaves the backoff: it is asked on the verified schedule, and a backed-off token that turns verified is picked up at its next check", async () => {
  const p = pool({ mintA: USDC, mintB: MINT_NONE, rawA: 5_000_000_000n, rawB: 9n, fee: 30 });
  const clk = { t: 1_000_000 };
  const t = await setup({ pools: [p], now: () => clk.t });
  const H = 3600_000;
  for (let i = 0; i < 3; i++) { await t.loop.pass(); clk.t += H + 1; }
  IDENTITIES[MINT_NONE] = { symbol: "Wat", name: "Wat", source: "jupiter" };
  try {
    clk.t += 24 * H; await t.loop.pass();
    assert.equal(t.store.state.openTokens.get(`200010|${MINT_NONE}`).verified, true);
  } finally { IDENTITIES[MINT_NONE] = { symbol: "Wat", name: "Wat", source: "chain" }; }
});

test("resolveTokens: a stored symbol is capped at 32 characters and a name at 64 (a Token-2022 metadata string can be kilobytes)", async () => {
  const service = { async identity(_c, mint) { return { mint, symbol: "S".repeat(4000), name: "N".repeat(4000), source: "chain", logo: false }; } };
  const [row] = await resolveTokens({ chain: chainOf(), mints: [MINT_NONE], service, rpc: fakeRpc(MINT_ACCOUNTS), now: 5 });
  assert.equal(row.symbol.length, 32);
  assert.equal(row.name.length, 64);
  assert.equal(row.lookalike_of, null);
});

test("lookalikeOf folds the symbol (case, width, compatibility forms) and needs a different mint", () => {
  const symbols = new Map([[USDC, "USDC"]]);
  assert.equal(lookalikeOf("usdc", MINT_FAKE, symbols), USDC);
  assert.equal(lookalikeOf("ＵＳＤＣ", MINT_FAKE, symbols), USDC); // full-width letters
  assert.equal(lookalikeOf("USDC", USDC, symbols), null);
  assert.equal(lookalikeOf("USDT", MINT_FAKE, symbols), null);
  assert.equal(lookalikeOf(null, MINT_FAKE, symbols), null);
});

test("resolveTokens: a token the service cannot read now gets no row (tried again later); a mint account that is missing gets none either", async () => {
  const unknownMint = "So11111111111111111111111111111111111111113";
  const rows = await resolveTokens({ chain: chainOf(), mints: [unknownMint, "So11111111111111111111111111111111111111114", MINT_REG], service: fakeService(), rpc: fakeRpc({ [unknownMint]: mintAccount(6), ...MINT_ACCOUNTS }), now: 1 });
  assert.deepEqual(rows.map((r) => r.mint), [MINT_REG]);
});

test("resolveTokens: not-a-token from the service is stored as source none, unverified", async () => {
  const service = { identity: async () => { throw Object.assign(new Error("x"), { code: "not-a-token" }); } };
  const [row] = await resolveTokens({ chain: chainOf(), mints: [MINT_NONE], service, rpc: fakeRpc(MINT_ACCOUNTS), now: 1 });
  assert.equal(row.source, "none");
  assert.equal(row.verified, false);
  assert.equal(row.symbol, null);
});

// ---- the floor ----

test("the floor is $1,000 unless the chain says otherwise", () => {
  assert.equal(DEFAULT_FLOOR_USD, 1000);
  assert.equal(floorFor(chainOf()), 1000);
  assert.equal(floorFor(chainOf({ openPoolFloorUsd: 250 })), 250);
  assert.equal(floorFor(chainOf({ openPoolFloorUsd: 0 })), 0);
});

test("configured mints and their symbols: tiers and concentrated pools, by mint", () => {
  const m = configuredMintSymbols(chainOf({ clmm: { pools: [{ mint0: MINT_REG, mint1: MINT_JUP, symbol0: "R", symbol1: "J" }] } }));
  assert.equal(m.get(USDC), "USDC");
  assert.equal(m.get(WSOL), "SOL");
  assert.equal(m.get(MINT_REG), "R");
  assert.equal(m.get(MINT_FAKE), undefined);
});

// ---- the decision ----

const base = { ok: true, routable: true, verifiedA: true, verifiedB: true, pricedUsd: 5000, floorUsd: 1000, hidden: false };

test("decideListing: both verified and priced value at or above the floor is listed", () => {
  assert.deepEqual(decideListing(base), { status: "listed", listed: true, reason: "both tokens verified, priced value at or above the floor" });
  assert.equal(decideListing({ ...base, pricedUsd: 1000 }).status, "listed"); // exactly at the floor
});

test("decideListing: below the floor, a token not verified, no price, not routable, tokens not read: each is unlisted with its reason", () => {
  assert.deepEqual(decideListing({ ...base, pricedUsd: 999.99 }), { status: "unlisted", listed: false, reason: "priced value below the floor" });
  assert.match(decideListing({ ...base, verifiedB: false }).reason, /not verified/);
  assert.match(decideListing({ ...base, verifiedA: false, verifiedB: false }).reason, /neither token is verified/);
  assert.equal(decideListing({ ...base, verifiedA: false }).status, "unlisted");
  assert.deepEqual(decideListing({ ...base, pricedUsd: null }), { status: "unlisted", listed: false, reason: "no USD price for either token" });
  assert.deepEqual(decideListing({ ...base, pricedUsd: null, noTvl: "reserves" }), { status: "unlisted", listed: false, reason: "reserves not read" });
  assert.deepEqual(decideListing({ ...base, pricedUsd: null, noTvl: "feed" }), { status: "unlisted", listed: false, reason: "price feed unavailable" });
  assert.match(decideListing({ ...base, routable: false }).reason, /not routable/);
  assert.match(decideListing({ ...base, verifiedA: null, verifiedB: null }).reason, /not read yet/);
  for (const bad of [{ routable: false }, { verifiedA: false }, { pricedUsd: null }, { pricedUsd: 1 }]) assert.equal(decideListing({ ...base, ...bad }).listed, false);
});

test("decideListing: one side unpriced is not listed even when the priced side is at or above the floor; both priced is listed", () => {
  assert.deepEqual(decideListing({ ...base, pricedUsd: 5000, partial: true }), { status: "unlisted", listed: false, reason: "a token has no USD price" });
  assert.equal(decideListing({ ...base, pricedUsd: 1000, partial: true }).listed, false);
  assert.equal(decideListing({ ...base, pricedUsd: 1000, partial: false }).listed, true);
  assert.equal(decideListing({ ...base, pricedUsd: 5000, partial: true, hidden: true }).status, "hidden");
});

test("decideListing: hidden always wins, even over a pool that would be listed", () => {
  assert.deepEqual(decideListing({ ...base, hidden: true }), { status: "hidden", listed: false, reason: "hidden by the operator" });
  assert.equal(decideListing({ ...base, hidden: true, pricedUsd: null, verifiedA: false }).status, "hidden");
});

// ---- the loop ----

test("TVL by mint: a pool with one unpriced side is never listed, however large the priced side; the shown figure is the priced value, never doubled", async () => {
  const atFloor = pool({ mintA: USDC, mintB: MINT_REG, rawA: 1_000_000_000n, rawB: 9n, fee: 30 }); // 1,000 USDC priced + REG (no price) -> unlisted: one side unpriced, shown 1,000
  const below = pool({ mintA: USDC, mintB: MINT_JUP, rawA: 999_990_000n, rawB: 9n, fee: 30 }); // 999.99 USDC priced + JUP (no price) -> unlisted
  const sixHundred = pool({ mintA: USDC, mintB: MINT_REG, rawA: 600_000_000n, rawB: 9n, fee: 25 }); // $600 USDC side, doubled would be 1,200, priced value is 600
  const t = await setup({ pools: [atFloor, below, sixHundred] });
  await t.loop.pass();
  const a = listingOf(t.store, "200010", atFloor.address);
  assert.equal(a.status, "unlisted");
  assert.equal(a.listed, false);
  assert.equal(a.reason, "a token has no USD price");
  assert.equal(Number(a.tvl_usd), 1000); // the stored figure is the priced value: never doubled
  const b = listingOf(t.store, "200010", below.address);
  assert.equal(b.status, "unlisted");
  assert.equal(b.reason, "a token has no USD price");
  assert.equal(Number(b.tvl_usd), 999.99);
  const c = listingOf(t.store, "200010", sixHundred.address);
  assert.equal(c.listed, false);
  assert.equal(c.reason, "a token has no USD price");
  assert.equal(Number(c.tvl_usd), 600);
});

test("TVL: both sides priced count as the sum; a pool priced on neither side is not listed", async () => {
  const both = pool({ mintA: USDC, mintB: WSOL, rawA: 400_000_000n, rawB: 4_000_000_000n, fee: 25 }); // 400 + 4 x 150 = 1,000: listed
  const bothBelow = pool({ mintA: USDC, mintB: WSOL, rawA: 399_000_000n, rawB: 4_000_000_000n, fee: 100 }); // 999: not listed
  const none = pool({ mintA: MINT_REG, mintB: MINT_JUP, rawA: 9_000_000_000_000n, rawB: 9_000_000_000_000n, fee: 100 });
  const t = await setup({ pools: [both, bothBelow, none] });
  await t.loop.pass();
  assert.equal(listingOf(t.store, "200010", both.address).listed, true);
  assert.equal(listingOf(t.store, "200010", bothBelow.address).listed, false);
  const n = listingOf(t.store, "200010", none.address);
  assert.equal(n.listed, false);
  assert.equal(n.tvl_usd, null);
});

test("TVL with a priced SOL side: both sides count; the SOL price comes from the feed by the configured mint", async () => {
  const p = pool({ mintA: USDC, mintB: WSOL, rawA: 600_000_000n, rawB: 4_000_000_000n, fee: 25 }); // 600 + 4 x 150 = 1200
  const t = await setup({ pools: [p] });
  await t.loop.pass();
  assert.equal(Number(listingOf(t.store, "200010", p.address).tvl_usd), 1200);
});

test("protocol fees are not LP reserves: TVL is the vault balance minus the accrued counter", async () => {
  const p = pool({ mintA: USDC, mintB: MINT_REG, rawA: 1_200_000_000n, rawB: 9n, feesA: 200_000_000n });
  const t = await setup({ pools: [p] });
  await t.loop.pass();
  assert.equal(Number(listingOf(t.store, "200010", p.address).tvl_usd), 1000); // 1,200 - 200, the priced side alone
});

test("an unpriceable token: a pool of two tokens with no feed has no TVL, is unlisted and says so", async () => {
  const p = pool({ mintA: MINT_REG, mintB: MINT_JUP, rawA: 9_000_000_000n, rawB: 9_000_000_000n });
  const t = await setup({ pools: [p] });
  await t.loop.pass();
  const l = listingOf(t.store, "200010", p.address);
  assert.equal(l.tvl_usd, null);
  assert.equal(l.status, "unlisted");
  assert.equal(l.reason, "no USD price for either token");
});

test("a look-alike USDC is never priced as USDC: its pool has no TVL from it, and is unverified, so unlisted", async () => {
  const p = pool({ mintA: MINT_FAKE, mintB: MINT_REG, rawA: 9_000_000_000_000n, rawB: 9_000_000_000_000n });
  const t = await setup({ pools: [p] });
  await t.loop.pass();
  const l = listingOf(t.store, "200010", p.address);
  assert.equal(l.tvl_usd, null);
  assert.equal(l.status, "unlisted");
  assert.match(l.reason, /not verified/);
  const tok = t.store.state.openTokens.get(`200010|${MINT_FAKE}`);
  assert.equal(tok.verified, false);
  assert.equal(tok.lookalike_of, USDC);
});

test("listed, unlisted and hidden together; hidden wins over a pool that would be listed, and the loop never clears it", async () => {
  const good = pool({ mintA: USDC, mintB: WSOL, rawA: 5_000_000_000n, rawB: 9n, fee: 25 });
  const taken = pool({ mintA: USDC, mintB: MINT_JUP, rawA: 5_000_000_000n, rawB: 9n, fee: 30 });
  const dust = pool({ mintA: USDC, mintB: MINT_NONE, rawA: 5_000_000_000n, rawB: 9n, fee: 30 }); // MINT_NONE is not verified
  const t = await setup({ pools: [good, taken, dust], hidden: [taken.address] });
  await t.loop.pass();
  assert.equal(listingOf(t.store, "200010", good.address).status, "listed");
  const h = listingOf(t.store, "200010", taken.address);
  assert.equal(h.status, "hidden");
  assert.equal(h.listed, false);
  assert.equal(h.hidden, true);
  assert.equal(listingOf(t.store, "200010", dust.address).status, "unlisted");
  await t.loop.pass();
  assert.equal(listingOf(t.store, "200010", taken.address).hidden, true);
});

test("the chain's own floor applies, per chain", async () => {
  const p = pool({ mintA: USDC, mintB: WSOL, rawA: 1_000_000_000n, rawB: 9n, fee: 25 }); // both sides priced, TVL about 1000
  const strict = await setup({ pools: [p], chain: chainOf({ openPoolFloorUsd: 1001 }) });
  await strict.loop.pass();
  assert.equal(listingOf(strict.store, "200010", p.address).status, "unlisted");
  const lax = await setup({ pools: [p], chain: chainOf({ openPoolFloorUsd: 10 }) });
  await lax.loop.pass();
  assert.equal(listingOf(lax.store, "200010", p.address).status, "listed");
});

test("configured pools and refused pools get no listing row; a pool that is not routable is unlisted", async () => {
  const configured = pool({ mintA: USDC, mintB: WSOL, rawA: 5_000_000_000n, rawB: 9n, fee: 5 });
  configured.row.address = CONFIGURED_POOL;
  const refused = pool({ mintA: USDC, mintB: MINT_REG, rawA: 5_000_000_000n, rawB: 9n, fee: 100, ok: false });
  Object.assign(refused.row, { mint_a: null, mint_b: null, fee_bps: null });
  const unroutable = pool({ mintA: USDC, mintB: MINT_JUP, rawA: 5_000_000_000n, rawB: 9n, fee: 30, routable: false });
  const t = await setup({ pools: [configured, refused, unroutable] });
  await t.loop.pass();
  assert.equal(listingOf(t.store, "200010", CONFIGURED_POOL), undefined);
  assert.equal(listingOf(t.store, "200010", refused.address), undefined);
  const u = listingOf(t.store, "200010", unroutable.address);
  assert.equal(u.status, "unlisted");
  assert.match(u.reason, /not routable/);
});

test("each token is resolved once, then kept: the next pass reads no mint and asks the service nothing", async () => {
  const p = pool({ mintA: USDC, mintB: MINT_REG, rawA: 5_000_000_000n, rawB: 9n });
  const t = await setup({ pools: [p] });
  await t.loop.pass();
  const asked = t.service.calls.length;
  assert.equal(asked, 2);
  assert.equal(t.store.state.openTokens.size, 2);
  await t.loop.pass();
  assert.equal(t.service.calls.length, asked);
});

test("a token answered 'chain' during an outage is verified on the next pass after the short re-check; its pool then stops being held by verification (a Jupiter token has no price, so it stays unlisted for that)", async () => {
  let t0 = 1_000_000;
  let outage = true;
  const service = { calls: [], async identity(_c, mint) {
    this.calls.push(mint);
    const id = IDENTITIES[mint];
    return { mint, ...id, ...(outage && id.source === "jupiter" ? { source: "chain" } : {}), logo: false };
  } };
  const p = pool({ mintA: USDC, mintB: MINT_JUP, rawA: 5_000_000_000n, rawB: 9n });
  const t = await setup({ pools: [p], service, now: () => t0 });
  await t.loop.pass();
  assert.equal(listingOf(t.store, "200010", p.address).status, "unlisted");
  assert.equal(t.store.state.openTokens.get(`200010|${MINT_JUP}`).verified, false);
  outage = false;
  t0 += 30 * 60_000; // 30 minutes: too soon, the token is not asked again
  await t.loop.pass();
  assert.equal(service.calls.filter((m) => m === MINT_JUP).length, 1);
  t0 += 31 * 60_000; // past the hour
  await t.loop.pass();
  assert.equal(service.calls.filter((m) => m === MINT_JUP).length, 2);
  assert.equal(t.store.state.openTokens.get(`200010|${MINT_JUP}`).verified, true);
  assert.equal(listingOf(t.store, "200010", p.address).reason, "a token has no USD price");
  // verified tokens (USDC) keep the 24 h re-check: not asked again at the hour
  assert.equal(service.calls.filter((m) => m === USDC).length, 1);
});

test("a never-read mint is resolved before any re-check, so the per-pass cap cannot starve a new token", async () => {
  let t0 = 1_000_000;
  const p1 = pool({ mintA: USDC, mintB: MINT_NONE, rawA: 5_000_000_000n, rawB: 9n });
  const t = await setup({ pools: [p1], now: () => t0, loopOpts: { maxTokensPerPass: 1 } });
  await t.loop.pass(); // cap 1: USDC first (pool order)
  await t.loop.pass(); // then MINT_NONE
  assert.equal(t.store.state.openTokens.size, 2);
  const p2 = pool({ mintA: USDC, mintB: MINT_REG, rawA: 5_000_000_000n, rawB: 9n, fee: 1 });
  await t.store.insertOpenPools([p2.row]);
  t0 += 25 * 3600_000; // USDC and MINT_NONE are due for a re-check, and MINT_REG was never read
  t.service.calls.length = 0;
  await t.loop.pass();
  assert.deepEqual(t.service.calls, [MINT_REG]);
});

test("a Jupiter-verified token that carries a configured token's symbol counts as verified (the rule is registry or Jupiter); it is tagged lookalike_of and never priced as that token", async () => {
  const p = pool({ mintA: MINT_JUPUSD, mintB: MINT_REG, rawA: 9_000_000_000_000n, rawB: 9_000_000_000_000n });
  const t = await setup({ pools: [p] });
  await t.loop.pass();
  const tok = t.store.state.openTokens.get(`200010|${MINT_JUPUSD}`);
  assert.equal(tok.verified, true);
  assert.equal(tok.lookalike_of, USDC);
  const l = listingOf(t.store, "200010", p.address);
  assert.equal(l.tvl_usd, null); // priced by mint: it is not the configured USDC
  assert.equal(l.status, "unlisted");
  assert.equal(l.reason, "no USD price for either token");
});

test("a token the service cannot read yet keeps its pool unlisted with a reason, and is tried again on the next pass", async () => {
  const unknown = "So11111111111111111111111111111111111111113";
  const r = resolvePoolAddresses(PROGRAM, USDC, unknown, 30, TOKEN_PROGRAM, TOKEN_PROGRAM);
  const p = { address: r.pool, row: { cluster: CLUSTER, address: r.pool, program: PROGRAM, mint_a: USDC, mint_b: unknown, fee_bps: 30, creator: null, first_seen_slot: 1, ok: true, routable: true, why: null }, accounts: { [unknown]: mintAccount(6) } };
  const t = await setup({ pools: [p] });
  await t.loop.pass();
  const l = listingOf(t.store, "200010", p.address);
  assert.equal(l.status, "unlisted");
  assert.match(l.reason, /not read yet/);
  const before = t.service.calls.filter((m) => m === unknown).length;
  await t.loop.pass();
  assert.equal(t.service.calls.filter((m) => m === unknown).length, before + 1);
});

test("a feed that is down is no price, and no estimate lists a pool: the pools that need it are unlisted, the pass still writes, and the other pools are decided as usual", async () => {
  const needsSol = pool({ mintA: USDC, mintB: WSOL, rawA: 600_000_000n, rawB: 4_000_000_000n, fee: 25 });
  const usdcOnly = pool({ mintA: USDC, mintB: MINT_REG, rawA: 5_000_000_000n, rawB: 9n, fee: 30 });
  const t = await setup({ pools: [needsSol, usdcOnly], fetchPrice: async () => { throw new FeedDownError("execution reverted"); } });
  await t.loop.pass();
  const a = listingOf(t.store, "200010", needsSol.address);
  assert.equal(a.status, "unlisted");
  assert.equal(a.tvl_usd, null); // never an old price
  assert.equal(a.reason, "price feed unavailable");
  const u = listingOf(t.store, "200010", usdcOnly.address); // decided as usual: its USDC side is priced without the feed, REG has no price
  assert.equal(u.reason, "a token has no USD price");
  assert.equal(Number(u.tvl_usd), 5000);
  assert.ok(t.logs.some((l) => /no price for/.test(l)));
  assert.ok(!t.logs.some((l) => /pass failed/.test(l)));
});

test("a feed going stale does not freeze the chain: a pool that does not need the feed is re-valued on the same pass, a pool that needs the dead feed is unlisted", async () => {
  const drained = pool({ mintA: USDC, mintB: MINT_REG, rawA: 5_000_000_000n, rawB: 9n, fee: 30 });
  const needsSol = pool({ mintA: USDC, mintB: WSOL, rawA: 600_000_000n, rawB: 4_000_000_000n, fee: 25 });
  let stale = false;
  const t = await setup({ pools: [drained, needsSol], fetchPrice: async () => { if (stale) throw new FeedDownError("execution reverted"); return { price: 150 }; }, priceTtlMs: 0 });
  await t.loop.pass();
  assert.equal(Number(listingOf(t.store, "200010", drained.address).tvl_usd), 5000);
  assert.equal(listingOf(t.store, "200010", needsSol.address).status, "listed");
  const r = resolvePoolAddresses(PROGRAM, USDC, MINT_REG, 30, TOKEN_PROGRAM, TOKEN_PROGRAM);
  new DataView(drained.accounts[r.vaultA].data.buffer).setBigUint64(64, 1_000_000n, true); // drained to 1 USDC
  stale = true;
  await t.loop.pass();
  assert.equal(Number(listingOf(t.store, "200010", drained.address).tvl_usd), 1);
  assert.equal(listingOf(t.store, "200010", needsSol.address).reason, "price feed unavailable");
});

test("a pool whose state or vaults cannot be read says so, not 'no USD price'", async () => {
  const p = pool({ mintA: USDC, mintB: MINT_REG, rawA: 5_000_000_000n, rawB: 9n, fee: 30 });
  for (const k of Object.keys(p.accounts)) delete p.accounts[k];
  const t = await setup({ pools: [p] });
  await t.loop.pass();
  const l = listingOf(t.store, "200010", p.address);
  assert.equal(l.status, "unlisted");
  assert.equal(l.tvl_usd, null);
  assert.equal(l.reason, "reserves not read");
});

test("switch off = no work: no store read, no chain read, no token lookup, no price read", async () => {
  const p = pool({ mintA: USDC, mintB: MINT_REG, rawA: 5_000_000_000n, rawB: 9n });
  const t = await setup({ pools: [p], enabled: false });
  const touched = [];
  for (const name of ["openPoolsOk", "openTokens", "upsertOpenTokens", "openListingHidden", "upsertOpenListing"]) {
    const orig = t.store[name];
    t.store[name] = async (...a) => { touched.push(name); return orig(...a); };
  }
  await t.loop.pass();
  assert.deepEqual(touched, []);
  assert.equal(t.rpc.calls.length, 0);
  assert.equal(t.service.calls.length, 0);
  assert.equal(t.calls.price, 0);
  assert.equal(t.store.state.openListing.size, 0);
  assert.equal(t.store.state.openTokens.size, 0);
});

test("many pools are read in batches of at most 100 keys (a pool's three accounts stay together)", async () => {
  const pools = [];
  for (let i = 0; i < 40; i++) pools.push(pool({ mintA: USDC, mintB: MINT_REG, rawA: 5_000_000_000n, rawB: 9n, fee: 1 + i }));
  const t = await setup({ pools });
  await t.loop.pass();
  const reads = t.rpc.calls.filter((k) => k.length !== 2 && !k.includes(MINT_REG)); // the pool reads (the mint read is one call of 2 keys)
  assert.ok(reads.length >= 2);
  for (const keys of reads) { assert.ok(keys.length <= 100); assert.equal(keys.length % 3, 0); }
  assert.equal(t.store.state.openListing.size, 40);
});

test("a token the chain prices from a named pool counts as priced: its open pool is listed; without the rule, or without recorded reserves, it stays unlisted", async () => {
  // 1,000 ROME + 1,000 USDC: ROME is $2 from the named pool (1,000 ROME / 2,000 USDC recorded), so $3,000; the floor is $1,000.
  const p = pool({ mintA: FIX.rome, mintB: USDC, rawA: 1_000_000_000_000n, rawB: 1_000_000_000n, fee: 30 });
  const recorded = (store) => store.state.actions.set("s1:0", { solana_signature: "s1", ix_index: 0, slot: 1, block_time: 1, pool: FIX.namedPool, status: "success", reserve_a_after: "1000000000000", reserve_b_after: "2000000000" });
  const on = await setup({ pools: [p], chain: poolSetChain() });
  recorded(on.store);
  await on.loop.pass();
  const listed = listingOf(on.store, "999001", p.address);
  assert.equal(listed.status, "listed");
  assert.equal(Number(listed.tvl_usd), 3000);

  const off = await setup({ pools: [p], chain: poolSetChain({ pricing: undefined }) });
  recorded(off.store);
  await off.loop.pass();
  assert.equal(listingOf(off.store, "999001", p.address).reason, "a token has no USD price");

  const empty = await setup({ pools: [p], chain: poolSetChain() }); // the rule is there but nothing is recorded for the named pool yet
  await empty.loop.pass();
  assert.equal(listingOf(empty.store, "999001", p.address).reason, "a token has no USD price");
});
