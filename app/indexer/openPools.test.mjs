// The indexer finds the pools anyone creates. No chain call anywhere here: the rpc and the store are fakes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import {
  POOL_STATE_LEN, SWAP_V2_VERSION_BYTE, poolAccountFilters, newAddresses, checkPool, createOpenPoolsLoop, openPoolsEnabled, openPoolGroups, readNewPools,
} from "./openPools.mjs";
import { createIndexerRpc } from "./rpc.mjs";
import { createMemoryStore } from "./store.mjs";
import { b58decode } from "../lib/base58.mjs";
import { resolvePoolAddresses, TOKEN_PROGRAM, TOKEN_2022_PROGRAM } from "../lib/poolPda.mjs";
import { RpcRouteError } from "../lib/server/solanaRpc.mjs";
import { PROGRAM, USDC } from "./helpers.mjs";

const k = (b58) => new PublicKey(b58).toBytes();
const MINT_X = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs";
const CREATOR = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const CLUSTER = "devnet";
const acct = (data, owner = PROGRAM) => ({ data, owner });

/** A SwapV2 account the way the program packs it (lib/swapState.mjs offsets). */
function stateBytes({ resolved, mintA, mintB, feeBps = 30, tokenProgram = TOKEN_PROGRAM, version = 2, init = 1, curve = 0, vaultA, vaultB, lpMint, bump }) {
  const b = new Uint8Array(308);
  b[0] = version; b[1] = init; b[2] = bump ?? resolved.authorityBump;
  b.set(k(tokenProgram), 3); b.set(k(vaultA ?? resolved.vaultA), 35); b.set(k(vaultB ?? resolved.vaultB), 67);
  b.set(k(lpMint ?? resolved.lpMint), 99); b.set(k(mintA), 131); b.set(k(mintB), 163);
  const dv = new DataView(b.buffer);
  const owner = Math.floor(feeBps / 6);
  dv.setBigUint64(195, BigInt(feeBps - owner), true); dv.setBigUint64(203, 10000n, true); // trade
  dv.setBigUint64(211, BigInt(owner), true); dv.setBigUint64(219, 10000n, true); // owner
  b[259] = curve;
  return b;
}
/** An SPL token account owned by `owner` (only the owner field, bytes 32..64, matters here). */
const tokenAccount = (owner) => { const b = new Uint8Array(165); b.set(k(owner), 32); return b; };
const mintAcct = (programId) => acct(new Uint8Array(82), programId);

/** A pool the way CreatePool leaves it, plus the accounts the indexer reads for it. */
function honest({ mintA = USDC, mintB = MINT_X, feeBps = 30, tokenA = TOKEN_PROGRAM, tokenB = TOKEN_PROGRAM } = {}) {
  const resolved = resolvePoolAddresses(PROGRAM, mintA, mintB, feeBps, tokenA, tokenB);
  return {
    address: resolved.pool, resolved, mintA, mintB,
    state: acct(stateBytes({ resolved, mintA, mintB, feeBps })),
    dest: acct(tokenAccount(CREATOR), TOKEN_PROGRAM),
    accountA: mintAcct(tokenA), accountB: mintAcct(tokenB),
  };
}
const inputOf = (p, over = {}) => ({ address: p.address, program: PROGRAM, state: p.state, dest: p.dest, mintAccountA: p.accountA, mintAccountB: p.accountB, ...over });

// ---- the gPA filters ----

test("the filters: account size 308 and version byte 2 at offset 0", () => {
  assert.equal(POOL_STATE_LEN, 308);
  assert.equal(SWAP_V2_VERSION_BYTE, 2);
  const f = poolAccountFilters();
  assert.equal(f.length, 2);
  assert.deepEqual(f[0], { dataSize: 308 });
  assert.equal(f[1].memcmp.offset, 0);
  assert.deepEqual([...b58decode(f[1].memcmp.bytes)], [2]);
});

test("the rpc call: one getProgramAccounts on the dex program, dataSlice length 0, the filters, a longer timeout; the answer is addresses and the slot", async () => {
  const seen = [];
  const call = async (url, body, extra) => {
    seen.push({ url, body: JSON.parse(body), extra });
    return { text: JSON.stringify({ jsonrpc: "2.0", id: 1, result: { context: { slot: 42 }, value: [{ pubkey: "A1", account: { data: ["", "base64"] } }, { pubkey: "A2", account: { data: ["", "base64"] } }] } }), upstream: "helius" };
  };
  const rpc = createIndexerRpc("http://inhouse.invalid", call);
  assert.deepEqual(await rpc.poolAddresses(PROGRAM), { slot: 42, addresses: ["A1", "A2"] });
  assert.equal(seen.length, 1);
  const { method, params } = seen[0].body;
  assert.equal(method, "getProgramAccounts");
  assert.equal(params[0], PROGRAM);
  assert.deepEqual(params[1].dataSlice, { offset: 0, length: 0 });
  assert.deepEqual(params[1].filters, poolAccountFilters());
  assert.equal(params[1].withContext, true);
  assert.ok(seen[0].extra.timeoutMs >= 10_000);
});

test("the rpc read of accounts carries each account's owner, and null for a missing one", async () => {
  const call = async () => ({ text: JSON.stringify({ jsonrpc: "2.0", id: 1, result: { context: { slot: 7 }, value: [{ data: [Buffer.from([1, 2, 3]).toString("base64"), "base64"], owner: PROGRAM }, null] } }), upstream: "helius" });
  const rpc = createIndexerRpc("http://inhouse.invalid", call);
  const out = await rpc.accountsInfo(["a", "b"]);
  assert.equal(out.slot, 7);
  assert.deepEqual([...out.accounts[0].data], [1, 2, 3]);
  assert.equal(out.accounts[0].owner, PROGRAM);
  assert.equal(out.accounts[1], null);
});

test("the rpc read of accounts sends minContextSlot when asked, and not otherwise", async () => {
  const seen = [];
  const call = async (_u, body) => { seen.push(JSON.parse(body).params[1]); return { text: JSON.stringify({ jsonrpc: "2.0", id: 1, result: { context: { slot: 7 }, value: [null] } }), upstream: "helius" }; };
  const rpc = createIndexerRpc("http://inhouse.invalid", call);
  await rpc.accountsInfo(["a"], { minContextSlot: 901 });
  await rpc.accountsInfo(["a"]);
  assert.equal(seen[0].minContextSlot, 901);
  assert.ok(!("minContextSlot" in seen[1]));
});

// ---- the new-address diff ----

test("the diff: only addresses not stored yet, each once, in the order found", () => {
  const known = new Set(["A", "B"]);
  assert.deepEqual(newAddresses(["A", "C", "B", "D", "C"], known), ["C", "D"]);
  assert.deepEqual(newAddresses([], known), []);
  assert.deepEqual(newAddresses(["A", "B"], known), []);
});

test("the diff is capped per pass, so a flood of spam pools is read over several passes", () => {
  const many = Array.from({ length: 250 }, (_, i) => `P${i}`);
  assert.equal(newAddresses(many, new Set(), 100).length, 100);
  assert.equal(newAddresses(many, new Set(["P0", "P1"]), 100)[0], "P2");
});

// ---- the derivation check ----

test("accepts an honest classic pool: stored with its mints, fee, creator, routable", () => {
  const r = checkPool(inputOf(honest()));
  assert.equal(r.ok, true);
  assert.deepEqual({ mint_a: r.mint_a, mint_b: r.mint_b, fee_bps: r.fee_bps, creator: r.creator, routable: r.routable, why: r.why }, { mint_a: USDC, mint_b: MINT_X, fee_bps: 30, creator: CREATOR, routable: true, why: null });
});

test("accepts a pool with a Token-2022 mint (that mint's own program decides its vault), but it is not routable yet", () => {
  const r = checkPool(inputOf(honest({ tokenB: TOKEN_2022_PROGRAM })));
  assert.equal(r.ok, true);
  assert.equal(r.routable, false);
});

test("rejects a forged pool: a real pool's state parked at an address that is not its PDA", () => {
  const p = honest();
  const r = checkPool(inputOf(p, { address: honest({ feeBps: 5 }).address }));
  assert.equal(r.ok, false);
  assert.match(r.why, /address/);
  assert.deepEqual([r.mint_a, r.mint_b, r.fee_bps, r.creator, r.routable], [null, null, null, null, false]);
});

test("rejects a forged pool whose state names a creator-chosen vault, nothing is derived from it", () => {
  const p = honest();
  const r = checkPool(inputOf(p, { state: acct(stateBytes({ resolved: p.resolved, mintA: USDC, mintB: MINT_X, vaultA: MINT_X })) }));
  assert.equal(r.ok, false);
  assert.match(r.why, /vault/);
  assert.equal(r.mint_a, null);
});

test("rejects a stored LP mint that is not the canonical one, and a wrong authority bump", () => {
  const p = honest();
  assert.match(checkPool(inputOf(p, { state: acct(stateBytes({ resolved: p.resolved, mintA: USDC, mintB: MINT_X, lpMint: USDC })) })).why, /LP mint/);
  assert.match(checkPool(inputOf(p, { state: acct(stateBytes({ resolved: p.resolved, mintA: USDC, mintB: MINT_X, bump: (p.resolved.authorityBump + 1) % 256 })) })).why, /bump/);
});

test("rejects fees that say another tier than the address was derived with", () => {
  const p = honest();
  assert.equal(checkPool(inputOf(p, { state: acct(stateBytes({ resolved: p.resolved, mintA: USDC, mintB: MINT_X, feeBps: 5 })) })).ok, false);
});

test("rejects a vault derived under the wrong token program for its mint", () => {
  const p = honest({ tokenB: TOKEN_2022_PROGRAM }); // vault B derived under Token-2022 ...
  const r = checkPool(inputOf(p, { mintAccountB: mintAcct(TOKEN_PROGRAM) })); // ... but the mint is a classic mint
  assert.equal(r.ok, false);
  assert.match(r.why, /vault/);
});

test("rejects: not initialized, not constant-product, old version, short state, state not owned by the dex program, mint not an SPL mint or missing", () => {
  const p = honest();
  const st = (over) => acct(stateBytes({ resolved: p.resolved, mintA: USDC, mintB: MINT_X, ...over }));
  assert.equal(checkPool(inputOf(p, { state: st({ init: 0 }) })).ok, false);
  assert.equal(checkPool(inputOf(p, { state: st({ curve: 1 }) })).ok, false);
  assert.equal(checkPool(inputOf(p, { state: st({ version: 1 }) })).ok, false);
  assert.equal(checkPool(inputOf(p, { state: acct(new Uint8Array(10)) })).ok, false);
  assert.equal(checkPool(inputOf(p, { state: acct(p.state.data, TOKEN_PROGRAM) })).ok, false);
  assert.equal(checkPool(inputOf(p, { mintAccountA: acct(new Uint8Array(82), PROGRAM) })).why, "a mint is not an SPL token mint");
  assert.equal(checkPool(inputOf(p, { mintAccountA: acct(new Uint8Array(81), TOKEN_PROGRAM) })).why, "a mint is not an SPL token mint");
  assert.equal(checkPool(inputOf(p, { mintAccountA: null })).why, "a mint account is missing");
  assert.equal(checkPool(inputOf(p, { state: null })).ok, false);
});

test("a creator that cannot be read is not a reason to refuse a pool that derives", () => {
  const r = checkPool(inputOf(honest(), { dest: null }));
  assert.equal(r.ok, true);
  assert.equal(r.creator, null);
});

// ---- reading new pools: batched reads, no unverified derivation is ever stored ----

/** A fake rpc keeping accounts by address; records every call. */
function fakeRpc({ pools = [], accounts = new Map(), fail = null, lagAfterFirstRead = false }) {
  const calls = { poolAddresses: 0, multipleAccounts: [], opts: [] };
  let reads = 0;
  return {
    calls,
    async poolAddresses() { calls.poolAddresses++; if (fail) throw fail; return { slot: 900, addresses: pools }; },
    async accountsInfo(keys, opts = {}) {
      calls.multipleAccounts.push(keys);
      calls.opts.push(opts);
      assert.ok(keys.length <= 100);
      reads++;
      // a node behind the first read: its view is slot 900 and it sees none of what the first read's slot (901) made. Like the real
      // node, it refuses a read whose minContextSlot it has not reached; without one it answers from its older view (mints missing).
      if (lagAfterFirstRead && reads > 1) {
        if ((opts.minContextSlot ?? 0) > 900) throw new Error("getMultipleAccounts: minContextSlot not reached");
        return { slot: 900, accounts: keys.map(() => null) };
      }
      return { slot: 901, accounts: keys.map((a) => accounts.get(a) ?? null) };
    },
  };
}
const accountsOf = (...ps) => {
  const m = new Map();
  for (const p of ps) {
    m.set(p.address, p.state);
    m.set(p.resolved.destination, p.dest);
    m.set(p.mintA, p.accountA);
    m.set(p.mintB, p.accountB);
  }
  return m;
};

test("readNewPools: two batched reads for many pools (states, then mints and destinations), a verified pool becomes an ok row, a forged one an ok=false row with nothing derived", async () => {
  const good = honest();
  const other = honest({ feeBps: 100 });
  const liar = honest({ feeBps: 5 });
  const accounts = accountsOf(good, other);
  const fakeAddr = "11111111111111111111111111111112"; // the 5 bps pool's state sitting at an address that is not its PDA
  accounts.set(fakeAddr, liar.state);
  const rpc = fakeRpc({ accounts });
  const rows = await readNewPools({ rpc, cluster: CLUSTER, program: PROGRAM, addresses: [good.address, other.address, fakeAddr] });
  assert.equal(rpc.calls.multipleAccounts.length, 2);
  assert.deepEqual(rpc.calls.multipleAccounts[0], [good.address, other.address, fakeAddr]);
  assert.equal(rows.length, 3);
  const by = Object.fromEntries(rows.map((r) => [r.address, r]));
  assert.equal(by[good.address].ok, true);
  assert.equal(by[good.address].cluster, CLUSTER);
  assert.equal(by[good.address].program, PROGRAM);
  assert.equal(by[good.address].first_seen_slot, 901);
  assert.equal(by[other.address].fee_bps, 100);
  assert.equal(by[fakeAddr].ok, false);
  assert.equal(by[fakeAddr].mint_a, null);
  // the forged pool was refused before the second read: its destination was never asked for
  assert.ok(!rpc.calls.multipleAccounts[1].includes(liar.resolved.destination));
  // the second read has each mint once, however many pools use it
  assert.equal(rpc.calls.multipleAccounts[1].filter((x) => x === USDC).length, 1);
});

test("readNewPools: an address that is gone by the time it is read gets no row (it is tried again if the listing still has it)", async () => {
  const rows = await readNewPools({ rpc: fakeRpc({}), cluster: CLUSTER, program: PROGRAM, addresses: [honest().address] });
  assert.deepEqual(rows, []);
});

test("readNewPools: the second read must have reached the slot of the first (minContextSlot)", async () => {
  const good = honest();
  const rpc = fakeRpc({ accounts: accountsOf(good) });
  await readNewPools({ rpc, cluster: CLUSTER, program: PROGRAM, addresses: [good.address] });
  assert.equal(rpc.calls.opts.length, 2);
  assert.equal(rpc.calls.opts[1].minContextSlot, 901);
});

test("readNewPools: a node behind the first read fails the pass, so a mint it cannot see yet is never stored as a refusal", async () => {
  const good = honest();
  const rpc = fakeRpc({ accounts: accountsOf(good), lagAfterFirstRead: true });
  await assert.rejects(readNewPools({ rpc, cluster: CLUSTER, program: PROGRAM, addresses: [good.address] }), /minContextSlot/);
});

test("the loop: a lagging second read stores nothing, backs off, and the pool is stored on the retry once the node has caught up", async () => {
  const clock = { t: 0 };
  const good = honest();
  const rpc = fakeRpc({ pools: [good.address], accounts: accountsOf(good), lagAfterFirstRead: true });
  const store = createMemoryStore();
  const logs = [];
  const loop = createOpenPoolsLoop({ groups: [group(rpc)], store, enabled: () => true, now: () => clock.t, log: (l) => logs.push(l), intervalMs: 30_000 });
  await loop.pass();
  assert.equal(store.state.openPools.size, 0);
  assert.equal(loop.waitMs(0), 60_000);
  assert.ok(logs.some((l) => /backing off/.test(l)), logs.join("\n"));
  // the node catches up: reads answer at 901 again
  const caught = fakeRpc({ pools: [good.address], accounts: accountsOf(good) });
  rpc.accountsInfo = caught.accountsInfo;
  clock.t = 61_000;
  await loop.pass();
  assert.equal(store.state.openPools.size, 1);
  const row = store.state.openPools.get(`${CLUSTER}|${good.address}`);
  assert.equal(row.ok, true);
  assert.equal(row.creator, CREATOR);
});

// ---- the loop ----

test("groups: one per (cluster, dex program), chains sharing both share one listing; a chain without a dex program is skipped", () => {
  const chains = [
    { chainId: "1", solanaCluster: "devnet", solanaRpc: "r", dex: { dexProgram: "P1" } },
    { chainId: "2", solanaCluster: "devnet", solanaRpc: "r", dex: { dexProgram: "P1" } },
    { chainId: "3", solanaCluster: "devnet", solanaRpc: "r", dex: { dexProgram: "P2" } },
    { chainId: "4", solanaCluster: "mainnet", solanaRpc: "r", dex: { dexProgram: "P1" } },
    { chainId: "5", solanaCluster: "devnet", solanaRpc: "r", dex: {} },
  ];
  const g = openPoolGroups(chains, (c) => ({ for: c.chainId }));
  assert.deepEqual(g.map((x) => [x.cluster, x.program]), [["devnet", "P1"], ["devnet", "P2"], ["mainnet", "P1"]]);
  assert.equal(g[0].rpc.for, "1");
});

const group = (rpc, over = {}) => ({ cluster: CLUSTER, program: PROGRAM, rpc, ...over });

test("switch off: nothing new is done, no rpc call and no store call", async () => {
  const good = honest();
  const rpc = fakeRpc({ pools: [good.address], accounts: accountsOf(good) });
  const touched = [];
  const store = new Proxy({}, { get: (_t, name) => { touched.push(String(name)); return () => Promise.resolve([]); } });
  const loop = createOpenPoolsLoop({ groups: [group(rpc)], store, enabled: () => false, log: () => {} });
  await loop.pass();
  await loop.pass();
  loop.start();
  loop.stop();
  assert.equal(rpc.calls.poolAddresses, 0);
  assert.equal(rpc.calls.multipleAccounts.length, 0);
  assert.deepEqual(touched, []);
});

test("the switch is read from ROME_DEX_FEATURES: off when unset, broken, off or missing; on for on, and for a wallet list (the team rollout)", () => {
  assert.equal(openPoolsEnabled({}), false);
  assert.equal(openPoolsEnabled({ ROME_DEX_FEATURES: "not json" }), false);
  assert.equal(openPoolsEnabled({ ROME_DEX_FEATURES: JSON.stringify({ swap: "on" }) }), false);
  assert.equal(openPoolsEnabled({ ROME_DEX_FEATURES: JSON.stringify({ "open-pools": "off" }) }), false);
  assert.equal(openPoolsEnabled({ ROME_DEX_FEATURES: JSON.stringify({ "open-pools": "on" }) }), true);
  assert.equal(openPoolsEnabled({ ROME_DEX_FEATURES: JSON.stringify({ "open-pools": [CREATOR] }) }), true);
  assert.equal(openPoolsEnabled({ ROME_DEX_FEATURES: JSON.stringify({ "open-pools": [] }) }), false);
});

test("switch on: a pass lists once, reads only the new addresses, stores them, and the next pass reads nothing for them", async () => {
  const good = honest();
  const second = honest({ feeBps: 100 });
  const store = createMemoryStore();
  const rpc = fakeRpc({ pools: [good.address, second.address], accounts: accountsOf(good, second) });
  const loop = createOpenPoolsLoop({ groups: [group(rpc)], store, enabled: () => true, log: () => {} });
  await loop.pass();
  assert.equal(rpc.calls.poolAddresses, 1);
  assert.equal(rpc.calls.multipleAccounts.length, 2);
  assert.equal(store.state.openPools.size, 2);
  assert.equal(store.state.openPools.get(`${CLUSTER}|${good.address}`).ok, true);
  await loop.pass();
  assert.equal(rpc.calls.poolAddresses, 2);
  assert.equal(rpc.calls.multipleAccounts.length, 2); // no new read for pools already stored
  assert.equal(store.state.openPools.size, 2);
});

test("the per-pass cap is wired through the loop: more new addresses than maxNewPerPass are read over several passes", async () => {
  const pools = [honest(), honest({ feeBps: 100 }), honest({ feeBps: 5 })];
  const store = createMemoryStore();
  const rpc = fakeRpc({ pools: pools.map((p) => p.address), accounts: accountsOf(...pools) });
  const loop = createOpenPoolsLoop({ groups: [group(rpc)], store, enabled: () => true, log: () => {}, maxNewPerPass: 2 });
  await loop.pass();
  assert.deepEqual(rpc.calls.multipleAccounts[0], [pools[0].address, pools[1].address]);
  assert.equal(store.state.openPools.size, 2);
  await loop.pass();
  assert.deepEqual(rpc.calls.multipleAccounts[2], [pools[2].address]);
  assert.equal(store.state.openPools.size, 3);
});

test("a restart reads the stored addresses first, so known pools are not read again", async () => {
  const good = honest();
  const store = createMemoryStore();
  await store.insertOpenPools([{ cluster: CLUSTER, address: good.address, program: PROGRAM, mint_a: USDC, mint_b: MINT_X, fee_bps: 30, creator: null, first_seen_slot: 1, ok: true, routable: true, why: null }]);
  const rpc = fakeRpc({ pools: [good.address], accounts: accountsOf(good) });
  const loop = createOpenPoolsLoop({ groups: [group(rpc)], store, enabled: () => true, log: () => {} });
  await loop.pass();
  assert.equal(rpc.calls.multipleAccounts.length, 0);
});

test("two clusters keep their pools apart even at the same address", async () => {
  const good = honest();
  const store = createMemoryStore();
  const a = fakeRpc({ pools: [good.address], accounts: accountsOf(good) });
  const b = fakeRpc({ pools: [good.address], accounts: accountsOf(good) });
  const loop = createOpenPoolsLoop({ groups: [group(a, { cluster: "devnet" }), group(b, { cluster: "mainnet" })], store, enabled: () => true, log: () => {} });
  await loop.pass();
  assert.equal(store.state.openPools.size, 2);
});

test("a failing listing (429) backs the group off, doubling to a 5 minute cap; it stores nothing and never throws", async () => {
  const clock = { t: 0 };
  const rpc = fakeRpc({ fail: new RpcRouteError("unavailable", "Solana RPC unavailable: helius failed (HTTP 429)") });
  const store = createMemoryStore();
  const logs = [];
  const loop = createOpenPoolsLoop({ groups: [group(rpc)], store, enabled: () => true, now: () => clock.t, log: (l) => logs.push(l), intervalMs: 30_000 });
  await loop.pass(); // fails: waits 60 s
  assert.equal(rpc.calls.poolAddresses, 1);
  clock.t = 30_000;
  await loop.pass(); // inside the back-off: no call
  assert.equal(rpc.calls.poolAddresses, 1);
  clock.t = 61_000;
  await loop.pass(); // retried, fails again: waits 120 s
  assert.equal(rpc.calls.poolAddresses, 2);
  clock.t = 61_000 + 100_000;
  await loop.pass();
  assert.equal(rpc.calls.poolAddresses, 2);
  for (let i = 0; i < 10; i++) { clock.t += 400_000; await loop.pass(); }
  assert.equal(loop.waitMs(0), 300_000);
  assert.equal(store.state.openPools.size, 0);
  assert.ok(logs.some((l) => /429/.test(l) && /backing off/.test(l)), logs.join("\n"));
});

test("a good pass after a back-off resets it", async () => {
  const clock = { t: 0 };
  const good = honest();
  const rpc = fakeRpc({ pools: [good.address], accounts: accountsOf(good) });
  let failing = true;
  const real = rpc.poolAddresses;
  rpc.poolAddresses = async () => { if (failing) { rpc.calls.poolAddresses++; throw new Error("HTTP 429"); } return real(); };
  const loop = createOpenPoolsLoop({ groups: [group(rpc)], store: createMemoryStore(), enabled: () => true, now: () => clock.t, log: () => {}, intervalMs: 30_000 });
  await loop.pass();
  assert.equal(loop.waitMs(0), 60_000);
  failing = false;
  clock.t = 61_000;
  await loop.pass();
  assert.equal(loop.waitMs(0), 30_000);
});

test("the call counts are logged once a minute: listings, reads, new pools, ok and refused", async () => {
  const clock = { t: 0 };
  const good = honest();
  const rpc = fakeRpc({ pools: [good.address], accounts: accountsOf(good) });
  const logs = [];
  const loop = createOpenPoolsLoop({ groups: [group(rpc)], store: createMemoryStore(), enabled: () => true, now: () => clock.t, log: (l) => logs.push(l) });
  await loop.pass();
  assert.equal(logs.filter((l) => /calls/.test(l)).length, 0); // not yet a minute
  clock.t = 61_000;
  await loop.pass();
  const line = logs.find((l) => /open pools/.test(l) && /calls/.test(l));
  assert.ok(line, logs.join("\n"));
  assert.match(line, /2 getProgramAccounts/);
  assert.match(line, /2 getMultipleAccounts/);
  assert.match(line, /1 new/);
});
