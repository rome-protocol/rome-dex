// open CLMM pools, indexer discovery: the rpc and the store are fakes, no chain call anywhere.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createOpenPoolsLoop, openPoolGroups } from "./openPools.mjs";
import { openClmmGroups, readNewClmmPools, creatorOf } from "./openClmm.mjs";
import { createIndexerRpc } from "./rpc.mjs";
import { createMemoryStore } from "./store.mjs";
import { clmmPoolFilters } from "../lib/clmmOpen.mjs";
import { CLMM, poolBytes } from "../lib/fixtures/clmmPool.mjs";

const CLUSTER = "devnet";
const PAYER = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const acct = (data, owner = CLMM) => ({ data, owner });
const bs58enc = (bytes) => {
  const ALPHA = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n; for (const b of bytes) n = n * 256n + BigInt(b);
  let s = ""; while (n > 0n) { s = ALPHA[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b === 0) s = "1" + s; else break; }
  return s;
};
const initIx = (pool, payer = PAYER) => ({ programId: CLMM, accounts: [pool, "b", "c", "d", "e", payer, "f"], data: bs58enc([0, 255, 1, 2]) });
const initTx = (pool, payer = PAYER) => ({
  transaction: { message: { accountKeys: [], instructions: [initIx(pool, payer)] } },
  meta: { err: null, innerInstructions: [] },
});
// EVM lane: the vault setup goes through the helper, InitPool is an inner instruction under the Rome program
const vaultTx = (pool) => ({
  transaction: { message: { accountKeys: [], instructions: [{ programId: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", accounts: [pool, "x"], data: "" }] } },
  meta: { err: null, innerInstructions: [] },
});
const romeInitTx = (pool, payer = PAYER) => ({
  transaction: { message: { accountKeys: [], instructions: [{ programId: "RPTWwELXAY4KC9ZPHhaxp7Sq1hHtU3HNEgLbSegCcWf", accounts: [], data: "" }] } },
  meta: { err: null, innerInstructions: [{ index: 0, instructions: [initIx(pool, payer)] }] },
});

/** A fake rpc over `accounts` (address -> {data, owner}) and per-address signature lists (newest first). */
function fakeRpc({ accounts = {}, listing = [], sigs = {}, txs = {} } = {}) {
  const calls = { gpa: 0, reads: [], sigs: [], tx: [] };
  return {
    calls,
    async clmmPoolAddresses(program) { calls.gpa++; calls.program = program; return { slot: 7, addresses: listing }; },
    async accountsInfo(keys) { calls.reads.push(keys); return { slot: 7, accounts: keys.map((k) => accounts[k] ?? null) }; },
    async signatures(address, opts = {}) { calls.sigs.push({ address, ...opts }); const all = sigs[address] ?? []; if (!opts.before) return all.slice(0, opts.limit ?? 1000); const i = all.findIndex((s) => s.signature === opts.before); return all.slice(i + 1, i + 1 + (opts.limit ?? 1000)); },
    async transaction(signature) { calls.tx.push(signature); return txs[signature] ?? null; },
  };
}

test("the rpc call: one getProgramAccounts on the CLMM program, dataSlice length 0, the CLMM filters, a longer timeout", async () => {
  const seen = [];
  const call = async (url, body, extra) => {
    seen.push({ body: JSON.parse(body), extra });
    return { text: JSON.stringify({ jsonrpc: "2.0", id: 1, result: { context: { slot: 42 }, value: [{ pubkey: "A1", account: { data: ["", "base64"] } }] } }), upstream: "helius" };
  };
  const rpc = createIndexerRpc("http://inhouse.invalid", call);
  assert.deepEqual(await rpc.clmmPoolAddresses(CLMM), { slot: 42, addresses: ["A1"] });
  const { method, params } = seen[0].body;
  assert.equal(method, "getProgramAccounts");
  assert.equal(params[0], CLMM);
  assert.deepEqual(params[1].dataSlice, { offset: 0, length: 0 });
  assert.deepEqual(params[1].filters, clmmPoolFilters());
  assert.ok(seen[0].extra.timeoutMs >= 10_000);
});

test("groups: one per (cluster, CLMM program) of the chains that have one; a chain without clmm is skipped; chains sharing both share one", () => {
  const rpcFor = (c) => c.id;
  const chains = [
    { id: "a", solanaCluster: CLUSTER, clmm: { program: CLMM } },
    { id: "b", solanaCluster: CLUSTER, clmm: { program: CLMM } },
    { id: "c", solanaCluster: CLUSTER },
    { id: "d", solanaCluster: "mainnet", clmm: { program: "Other1111111111111111111111111111111111111" } },
  ];
  const g = openClmmGroups(chains, rpcFor);
  assert.equal(g.length, 2);
  assert.deepEqual(g.map((x) => [x.kind, x.cluster, x.program]), [["clmm", CLUSTER, CLMM], ["clmm", "mainnet", "Other1111111111111111111111111111111111111"]]);
  assert.equal(openPoolGroups(chains.map((c) => ({ ...c, dex: { dexProgram: "D" } })), rpcFor).every((x) => x.kind === undefined), true);
});

test("creatorOf: the payer of the InitPool of the OLDEST successful signature; a failed first attempt is skipped", async () => {
  const sigs = { P: [{ signature: "s3", err: null }, { signature: "s2", err: null }, { signature: "s1", err: { x: 1 } }, { signature: "s0", err: null }].reverse().reverse() };
  // newest first: s3 (swap), s2 (init tick array), s1 (failed), s0 (InitPool)
  const rpc = fakeRpc({ sigs, txs: { s0: initTx("P") } });
  assert.deepEqual(await creatorOf(rpc, CLMM, "P"), { state: "found", creator: PAYER });
  assert.deepEqual(rpc.calls.tx, ["s0"]);
});

test("creatorOf: nothing finalized yet is pending (not stored, tried again); a pool with too many signatures gives null without paging forever", async () => {
  assert.deepEqual(await creatorOf(fakeRpc(), CLMM, "P"), { state: "pending" });
  const many = Array.from({ length: 3500 }, (_, i) => ({ signature: `m${i}`, err: null }));
  const r3 = fakeRpc({ sigs: { P: many } });
  assert.deepEqual(await creatorOf(r3, CLMM, "P"), { state: "found", creator: null });
  assert.ok(r3.calls.sigs.length <= 3, "bounded paging");
  assert.equal(r3.calls.tx.length, 0);
});

test("creatorOf: a transaction Helius does not have yet is pending", async () => {
  const rpc = fakeRpc({ sigs: { P: [{ signature: "q", err: null }] } });
  assert.deepEqual(await creatorOf(rpc, CLMM, "P"), { state: "pending" });
});

test("readNewClmmPools: an on-table pool is an ok row with its creator; off-table and wrong-vault pools are ok=false rows with a reason and no creator lookup; a gone address gets no row", async () => {
  const good = poolBytes(), squat = poolBytes({ feePips: 500, spacing: 1 }), forged = poolBytes({ feePips: 10000, spacing: 128, vault0: PAYER });
  const rpc = fakeRpc({
    accounts: { [good.address]: acct(good.data), [squat.address]: acct(squat.data), [forged.address]: acct(forged.data) },
    sigs: { [good.address]: [{ signature: "g0", err: null }] }, txs: { g0: initTx(good.address) },
  });
  const rows = await readNewClmmPools({ rpc, cluster: CLUSTER, program: CLMM, addresses: [good.address, squat.address, forged.address, "Gone1111111111111111111111111111111111111"] });
  assert.equal(rows.length, 3);
  const byAddr = Object.fromEntries(rows.map((r) => [r.address, r]));
  assert.equal(byAddr[good.address].ok, true); assert.equal(byAddr[good.address].creator, PAYER); assert.equal(byAddr[good.address].fee_bps, 30);
  assert.equal(byAddr[good.address].program, CLMM); assert.equal(byAddr[good.address].cluster, CLUSTER); assert.equal(byAddr[good.address].first_seen_slot, 7);
  assert.equal(byAddr[squat.address].ok, false); assert.match(byAddr[squat.address].why, /tier table/); assert.equal(byAddr[squat.address].routable, false);
  assert.equal(byAddr[forged.address].ok, false);
  assert.deepEqual(rpc.calls.sigs.map((s) => s.address), [good.address]);
});

test("readNewClmmPools: a pool whose creation is not finalized yet gets no row (tried again), the others are stored", async () => {
  const a = poolBytes(), b = poolBytes({ feePips: 500, spacing: 8 });
  const rpc = fakeRpc({ accounts: { [a.address]: acct(a.data), [b.address]: acct(b.data) }, sigs: { [b.address]: [{ signature: "b0", err: null }] }, txs: { b0: initTx(b.address) } });
  const rows = await readNewClmmPools({ rpc, cluster: CLUSTER, program: CLMM, addresses: [a.address, b.address] });
  assert.deepEqual(rows.map((r) => r.address), [b.address]);
});

test("the loop: a CLMM group lists with clmmPoolAddresses, stores rows under the CLMM program, and reads nothing more for them next pass", async () => {
  const good = poolBytes();
  const rpc = fakeRpc({ listing: [good.address], accounts: { [good.address]: acct(good.data) }, sigs: { [good.address]: [{ signature: "g0", err: null }] }, txs: { g0: initTx(good.address) } });
  const store = createMemoryStore();
  const loop = createOpenPoolsLoop({ groups: [{ kind: "clmm", cluster: CLUSTER, program: CLMM, rpc }], store, enabled: () => true });
  await loop.pass();
  assert.equal(rpc.calls.gpa, 1); assert.equal(rpc.calls.program, CLMM);
  assert.deepEqual(await store.openPoolAddresses(CLUSTER, CLMM), [good.address]);
  const [row] = await store.openPoolsOk(CLUSTER, CLMM);
  assert.equal(row.address, good.address);
  const reads = rpc.calls.reads.length;
  await loop.pass();
  assert.equal(rpc.calls.reads.length, reads);
  assert.deepEqual(await store.openPoolAddresses(CLUSTER, "SomeDexProgram"), []); // the simple program's rows are a different set
});

test("the loop: a pool that is pending is read again next pass and stored once its creation is final", async () => {
  const good = poolBytes();
  const sigs = {};
  const rpc = fakeRpc({ listing: [good.address], accounts: { [good.address]: acct(good.data) }, sigs, txs: { g0: initTx(good.address) } });
  const store = createMemoryStore();
  const loop = createOpenPoolsLoop({ groups: [{ kind: "clmm", cluster: CLUSTER, program: CLMM, rpc }], store, enabled: () => true });
  await loop.pass();
  assert.deepEqual(await store.openPoolAddresses(CLUSTER, CLMM), []);
  sigs[good.address] = [{ signature: "g0", err: null }];
  await loop.pass();
  assert.deepEqual(await store.openPoolAddresses(CLUSTER, CLMM), [good.address]);
});

test("the loop: switch off makes no call for a CLMM group either", async () => {
  const rpc = fakeRpc({ listing: ["x"] });
  const loop = createOpenPoolsLoop({ groups: [{ kind: "clmm", cluster: CLUSTER, program: CLMM, rpc }], store: createMemoryStore(), enabled: () => false });
  await loop.pass();
  assert.equal(rpc.calls.gpa, 0);
});

const noInit = { transaction: { message: { instructions: [] } }, meta: { err: null, innerInstructions: [] } };

test("creatorOf (EVM lane): two vault-setup transactions come first, InitPool is an inner instruction under the Rome program: the creator is the InitPool payer", async () => {
  const sigs = { P: [{ signature: "t3", err: null }, { signature: "t2", err: null }, { signature: "t1", err: null }, { signature: "t0", err: null }] };
  // newest first: t3 tick array, t2 InitPool (inner), t1 vault 1, t0 vault 0
  const rpc = fakeRpc({ sigs, txs: { t0: vaultTx("P"), t1: vaultTx("P"), t2: romeInitTx("P"), t3: noInit } });
  assert.deepEqual(await creatorOf(rpc, CLMM, "P"), { state: "found", creator: PAYER });
  assert.deepEqual(rpc.calls.tx, ["t0", "t1", "t2"], "oldest first, stops at the match");
});

test("creatorOf: an InitPool of ANOTHER pool in an earlier transaction that names this address is never this pool's creator", async () => {
  const OTHER = "Hr4aDDJAy6qSBSSUmCVSuRdZXzbHQq4GkQdW4RXSokRp";
  const sigs = { P: [{ signature: "t2", err: null }, { signature: "t1", err: null }, { signature: "t0", err: null }] };
  const rpc = fakeRpc({ sigs, txs: { t0: initTx("Q", OTHER), t1: vaultTx("P"), t2: initTx("P") } });
  assert.deepEqual(await creatorOf(rpc, CLMM, "P"), { state: "found", creator: PAYER });
});

test("creatorOf: fewer than K final transactions and no InitPool among them is pending (the InitPool may not be final yet); K reads with no match is null", async () => {
  const one = fakeRpc({ sigs: { P: [{ signature: "z", err: null }] }, txs: { z: vaultTx("P") } });
  assert.deepEqual(await creatorOf(one, CLMM, "P"), { state: "pending" });
  const many = Array.from({ length: 20 }, (_, i) => ({ signature: `n${20 - i}`, err: null }));
  const txs = Object.fromEntries(many.map((s) => [s.signature, vaultTx("P")]));
  const rpc = fakeRpc({ sigs: { P: many }, txs });
  assert.deepEqual(await creatorOf(rpc, CLMM, "P"), { state: "found", creator: null });
  assert.equal(rpc.calls.tx.length, 8);
  assert.deepEqual(rpc.calls.tx, ["n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8"]);
});

test("creatorOf: the oldest transaction not available yet is pending, even when a later one has the InitPool", async () => {
  const sigs = { P: [{ signature: "t1", err: null }, { signature: "t0", err: null }] };
  const rpc = fakeRpc({ sigs, txs: { t1: initTx("P") } });
  assert.deepEqual(await creatorOf(rpc, CLMM, "P"), { state: "pending" });
});

test("creatorOf (Solana lane): the InitPool at the top level of the first transaction gives the wallet", async () => {
  const sigs = { P: [{ signature: "t1", err: null }, { signature: "t0", err: null }] };
  const rpc = fakeRpc({ sigs, txs: { t0: initTx("P") } });
  assert.deepEqual(await creatorOf(rpc, CLMM, "P"), { state: "found", creator: PAYER });
});

// Multi-page creator lookup: getSignaturesForAddress pages run newest -> older, so the 8 OLDEST successful signatures overall sit at the end of the last page.
const paged = (n, { initAt, failed = [] } = {}) => {
  // newest first: c{n-1} ... c0; c0 is the oldest
  const list = Array.from({ length: n }, (_, i) => ({ signature: `c${n - 1 - i}`, err: failed.includes(`c${n - 1 - i}`) ? { x: 1 } : null }));
  const txs = Object.fromEntries(list.map((s) => [s.signature, vaultTx("P")]));
  if (initAt) txs[initAt] = initTx("P");
  return { list, txs };
};

test("creatorOf: 1 page (500 signatures), InitPool among the oldest 8", async () => {
  const { list, txs } = paged(500, { initAt: "c2" });
  const rpc = fakeRpc({ sigs: { P: list }, txs });
  assert.deepEqual(await creatorOf(rpc, CLMM, "P"), { state: "found", creator: PAYER });
  assert.deepEqual(rpc.calls.tx, ["c0", "c1", "c2"]);
  assert.equal(rpc.calls.sigs.length, 1);
});

test("creatorOf: 2 pages (1,500 signatures), InitPool in the oldest page: the kept set is the 8 oldest overall", async () => {
  const { list, txs } = paged(1500, { initAt: "c1" });
  const rpc = fakeRpc({ sigs: { P: list }, txs });
  assert.deepEqual(await creatorOf(rpc, CLMM, "P"), { state: "found", creator: PAYER });
  assert.deepEqual(rpc.calls.tx, ["c0", "c1"]);
  assert.equal(rpc.calls.sigs.length, 2);
});

test("creatorOf: 3 pages (2,500 signatures), InitPool in the oldest page: the 8 oldest overall are read, oldest first, never the oldest of the newest page", async () => {
  const { list, txs } = paged(2500, { initAt: "c5" });
  const rpc = fakeRpc({ sigs: { P: list }, txs });
  assert.deepEqual(await creatorOf(rpc, CLMM, "P"), { state: "found", creator: PAYER });
  assert.deepEqual(rpc.calls.tx, ["c0", "c1", "c2", "c3", "c4", "c5"]);
  assert.equal(rpc.calls.sigs.length, 3);
});

test("creatorOf: 3 pages with no InitPool in the 8 oldest overall is null after exactly 8 reads; failed signatures in the last page are skipped", async () => {
  const { list, txs } = paged(2500, { failed: ["c0", "c3"] });
  const rpc = fakeRpc({ sigs: { P: list }, txs });
  assert.deepEqual(await creatorOf(rpc, CLMM, "P"), { state: "found", creator: null });
  assert.deepEqual(rpc.calls.tx, ["c1", "c2", "c4", "c5", "c6", "c7", "c8", "c9"]);
});

test("creatorOf: the oldest page holds fewer than 8 successes: the rest come from the page above it, and the null/pending rules hold", async () => {
  // 2,003 signatures: pages of 1000, 1000, 3. The 3 oldest are c0..c2, the other 5 come from the 2nd page (c3..c7).
  const { list, txs } = paged(2003, { initAt: "c6" });
  const rpc = fakeRpc({ sigs: { P: list }, txs });
  assert.deepEqual(await creatorOf(rpc, CLMM, "P"), { state: "found", creator: PAYER });
  assert.deepEqual(rpc.calls.tx, ["c0", "c1", "c2", "c3", "c4", "c5", "c6"]);
  // fewer than 8 overall and no InitPool: pending
  const few = paged(3);
  assert.deepEqual(await creatorOf(fakeRpc({ sigs: { P: few.list }, txs: few.txs }), CLMM, "P"), { state: "pending" });
});
