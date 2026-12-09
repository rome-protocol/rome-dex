import { test } from "node:test";
import assert from "node:assert/strict";
import { chainPoolKeys, chainPoolKeyGroups, chunkGroups, freshView, poolSource, POOL_DATA_MAX_AGE_MS, createPoolSnapshot, decodeSnapshot, snapshotKeys, chunk, tokenAccountAmount, mintSupply, SnapshotUnavailableError, readableTiers, MAX_KEYS_PER_READ } from "./poolSnapshot.mjs";

function writeU64(buf, offset, v) { for (let i = 0; i < 8; i++) { buf[offset + i] = Number(v & 0xffn); v >>= 8n; } }
const swapAccount = ({ feesA = 0n, feesB = 0n, initialized = 1 } = {}) => {
  const b = new Uint8Array(308); b[0] = 2; b[1] = initialized; writeU64(b, 292, feesA); writeU64(b, 300, feesB); return { data: b };
};
const tokenAccount = (amount) => { const b = new Uint8Array(165); writeU64(b, 64, amount); return { data: b }; };
const mintAccount = (supply) => { const b = new Uint8Array(82); writeU64(b, 36, supply); return { data: b }; };

const tier = (n) => ({ swapState: `S${n}`, vaultA: `A${n}`, vaultB: `B${n}`, poolMint: `M${n}` });
const tiers = [tier(1), tier(2)];
// A fake chain: address to account.
const world = () => ({
  S1: swapAccount({ feesA: 10n, feesB: 20n }), A1: tokenAccount(1_000n), B1: tokenAccount(2_000n), M1: mintAccount(555n),
  S2: swapAccount(), A2: tokenAccount(7n), B2: tokenAccount(8n), M2: mintAccount(9n),
});
const readerOf = (w, calls = []) => async (keys) => { calls.push(keys); return keys.map((k) => w[k] ?? null); };
const clock = () => { const c = { t: 5_000 }; c.now = () => c.t; return c; };

test("snapshotKeys lists each account once; chunk splits at 100", () => {
  assert.deepEqual(snapshotKeys(tiers), ["S1", "A1", "B1", "M1", "S2", "A2", "B2", "M2"]);
  assert.deepEqual(snapshotKeys([tier(1), tier(1)]).length, 4);
  const many = Array.from({ length: 250 }, (_, i) => `k${i}`);
  assert.deepEqual(chunk(many).map((c) => c.length), [100, 100, 50]);
  assert.equal(MAX_KEYS_PER_READ, 100);
});

test("token and mint readers refuse short data", () => {
  assert.equal(tokenAccountAmount(new Uint8Array(10)), null);
  assert.equal(mintSupply(null), null);
  assert.equal(tokenAccountAmount(tokenAccount(42n).data), 42n);
  assert.equal(mintSupply(mintAccount(77n).data), 77n);
});

test("decodeSnapshot: reserves are the vault minus the accrued fee counter, with the LP supply (mint supply 555 plus the 1,000 locked units)", () => {
  const w = world();
  const { pools: m, bad } = decodeSnapshot(tiers, new Map(Object.entries(w)));
  assert.deepEqual(bad, []);
  assert.deepEqual(m.get("S1"), { reserveA: 990n, reserveB: 1_980n, lpSupply: 1_555n, feesAccruedA: 10n, feesAccruedB: 20n });
  assert.equal(m.get("S2").reserveA, 7n);
});

test("decodeSnapshot: an unreadable pool is null and named, the other pool keeps its numbers, never a zero", () => {
  for (const key of ["S1", "A1", "B1", "M1"]) {
    const w = world(); delete w[key];
    const { pools, bad } = decodeSnapshot(tiers, new Map(Object.entries(w)));
    assert.equal(pools.get("S1"), null, key);
    assert.deepEqual(bad.map((b) => b.swapState), ["S1"], key);
    assert.match(bad[0].why, /missing or unreadable/);
    assert.equal(pools.get("S2").reserveA, 7n, key);
  }
  const uninit = world(); uninit.S1 = swapAccount({ initialized: 0 });
  assert.equal(decodeSnapshot(tiers, new Map(Object.entries(uninit))).pools.get("S1"), null);
  // An old-layout (version 1) pool: the decoder refuses it, and only that pool is lost.
  const v1 = world(); v1.S1.data[0] = 1;
  const r = decodeSnapshot(tiers, new Map(Object.entries(v1)));
  assert.equal(r.pools.get("S1"), null);
  assert.equal(r.pools.get("S2").reserveB, 8n);
});

test("before the first good read there is no snapshot and no zeros", async () => {
  const s = createPoolSnapshot({ tiers, readAccounts: async () => { throw new Error("down"); }, log: () => {} });
  assert.equal(s.read(), null);
  await s.refresh();
  assert.equal(s.read(), null);
  const st = s.status();
  assert.equal(st.ageMs, null);
  assert.match(st.error.message, /down/);
  assert.ok(new SnapshotUnavailableError() instanceof Error);
});

test("a good read gives numbers and an age that grows", async () => {
  const c = clock();
  const s = createPoolSnapshot({ tiers, readAccounts: readerOf(world()), now: c.now, log: () => {} });
  await s.refresh();
  c.t += 2_500;
  const r = s.read();
  assert.equal(r.ageMs, 2_500);
  assert.equal(r.error, null);
  assert.equal(r.tiers.get("S1").reserveA, 990n);
});

test("a failed read keeps the last good snapshot, records the error and its age, and recovers", async () => {
  const c = clock();
  const logs = [];
  let fail = false;
  const w = world();
  const s = createPoolSnapshot({
    tiers, now: c.now, log: (l) => logs.push(l),
    readAccounts: async (keys) => { if (fail) throw new Error("timeout at https://paid.example/?api-key=SECRET123"); return keys.map((k) => w[k] ?? null); },
  });
  await s.refresh();
  c.t += 1_000; fail = true;
  await s.refresh();
  c.t += 3_000;
  const r = s.read();
  assert.equal(r.tiers.get("S1").reserveA, 990n); // the old numbers, not zeros
  assert.equal(r.ageMs, 4_000);
  assert.equal(r.error.ageMs, 3_000);
  assert.ok(!JSON.stringify([r, logs]).includes("SECRET123"));
  assert.equal(logs.length, 1); // one line for a run of failures
  fail = false; w.A1 = tokenAccount(5_000n);
  await s.refresh();
  assert.equal(s.read().tiers.get("S1").reserveA, 4_990n);
  assert.equal(s.read().error, null);
});

test("an unreadable pool loses only itself: the other pool keeps its numbers, the snapshot stays fresh, one log line", async () => {
  const c = clock();
  const logs = [];
  const w = world();
  delete w.B1; // pool 1 cannot be read
  const s = createPoolSnapshot({ tiers, readAccounts: readerOf(w), now: c.now, log: (l) => logs.push(l) });
  await s.refresh();
  await s.refresh();
  c.t += 500;
  const r = s.read();
  assert.equal(r.tiers.get("S1"), null);
  assert.equal(r.tiers.get("S2").reserveA, 7n);
  assert.deepEqual(r.unreadable, ["S1"]);
  assert.equal(r.ageMs, 500);
  assert.equal(r.error, null); // the read itself was good
  assert.equal(logs.length, 1);
  assert.match(logs[0], /pool S1 cannot be read/);
  // the pool comes back
  w.B1 = tokenAccount(2_000n);
  await s.refresh();
  assert.equal(s.read().tiers.get("S1").reserveB, 1_980n);
  assert.deepEqual(s.read().unreadable, []);
});

test("a failed read keeps the whole last good snapshot", async () => {
  const w = world();
  let fail = false;
  const s = createPoolSnapshot({ tiers, readAccounts: async (keys) => { if (fail) throw new Error("down"); return keys.map((k) => w[k] ?? null); }, log: () => {} });
  await s.refresh();
  fail = true;
  await s.refresh();
  assert.equal(s.read().tiers.get("S1").reserveB, 1_980n);
  assert.match(s.read().error.message, /down/);
});

test("a read that returns the wrong number of accounts is a failed read", async () => {
  const s = createPoolSnapshot({ tiers, readAccounts: async () => [null], log: () => {} });
  await s.refresh();
  assert.equal(s.read(), null);
  assert.match(s.status().error.message, /wrong number/);
});

test("the snapshot is stamped when the read lands, so a slow first upstream does not make it look old", async () => {
  const c = clock();
  const w = world();
  const s = createPoolSnapshot({
    tiers, now: c.now, log: () => {},
    readAccounts: async (keys) => { c.t += 5_000; return keys.map((k) => w[k] ?? null); }, // the in-house node hangs 5 s, then helius answers
  });
  await s.refresh();
  assert.equal(s.read().ageMs, 0);
});

test("single flight: calls during a read share it, and more than 100 keys go in separate reads", async () => {
  const bigTiers = Array.from({ length: 30 }, (_, i) => tier(i)); // 120 keys
  const w = {};
  for (const t of bigTiers) Object.assign(w, { [t.swapState]: swapAccount(), [t.vaultA]: tokenAccount(1n), [t.vaultB]: tokenAccount(2n), [t.poolMint]: mintAccount(3n) });
  const calls = [];
  let release; const gate = new Promise((r) => { release = r; });
  const s = createPoolSnapshot({ tiers: bigTiers, log: () => {}, readAccounts: async (keys) => { calls.push(keys.length); await gate; return keys.map((k) => w[k]); } });
  const a = s.refresh(); const b = s.refresh(); const c = s.refresh();
  assert.equal(a, b); assert.equal(b, c);
  release();
  await a;
  assert.deepEqual(calls.sort((x, y) => y - x), [100, 20]);
  assert.equal(s.read().tiers.size, 30);
});

test("the loop reads about once an interval, and stop ends it", async () => {
  let reads = 0;
  const w = world();
  const s = createPoolSnapshot({ tiers, intervalMs: 20, log: () => {}, readAccounts: async (keys) => { reads += 1; return keys.map((k) => w[k]); } });
  s.start(); s.start(); // a second start does nothing
  await new Promise((r) => setTimeout(r, 110));
  s.stop();
  const seen = reads;
  assert.ok(seen >= 3 && seen <= 8, `reads ${seen}`);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(reads, seen);
});

test("with the in-house node hanging and helius answering through the real router, the snapshot age stays under the timeout plus the interval", async () => {
  const { createRouter } = await import("./solanaRpc.mjs");
  const { PublicKey } = await import("@solana/web3.js");
  const TIMEOUT = 50, INTERVAL = 10;
  const w = world();
  // web3.js needs real public keys, so map the fake names onto generated ones.
  const real = new Map();
  for (const k of Object.keys(w)) real.set(k, PublicKey.unique().toBase58());
  const realTiers = tiers.map((t) => Object.fromEntries(Object.entries(t).map(([f, v]) => [f, real.get(v)])));
  const byAddress = Object.fromEntries(Object.entries(w).map(([k, v]) => [real.get(k), v]));
  const fakeFetch = (url, init) => {
    if (new URL(url).host === "inhouse.example") return new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(new Error("aborted")))); // the in-house node hangs
    const req = JSON.parse(init.body);
    const value = req.params[0].map((k) => (byAddress[k] ? { data: [Buffer.from(byAddress[k].data).toString("base64"), "base64"], executable: false, lamports: 1, owner: "11111111111111111111111111111111", rentEpoch: 0 } : null));
    return Promise.resolve(new Response(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { context: { slot: 1 }, value } }), { status: 200 }));
  };
  const router = createRouter({ fetch: fakeFetch, env: { SOLANA_RPC_PAID: "https://paid.example/?api-key=SECRET123", SOLANA_RPC_TIMEOUT_MS: String(TIMEOUT) }, log: () => {} });
  const conn2 = router.connection("https://inhouse.example/", "confirmed");
  const s = createPoolSnapshot({
    tiers: realTiers, intervalMs: INTERVAL, log: () => {},
    readAccounts: (keys) => conn2.getMultipleAccountsInfo(keys.map((k) => new PublicKey(k)), "confirmed"),
  });
  s.start();
  let max = 0;
  const until = Date.now() + 600;
  while (Date.now() < until) {
    const r = s.read();
    if (r) max = Math.max(max, r.ageMs);
    await new Promise((r) => setTimeout(r, 2));
  }
  s.stop();
  assert.ok(s.read(), "a good snapshot came from helius");
  assert.ok(max < TIMEOUT + INTERVAL + 40, `largest age ${max} ms`);
});

test("readableTiers: nothing configured answers an empty list, not an error", () => {
  assert.deepEqual(readableTiers([], { tiers: new Map() }), []);
});

test("readableTiers: configured tiers none of which can be read throw SnapshotUnavailableError", () => {
  const all = [{ swapState: "A" }, { swapState: "B" }];
  assert.throws(() => readableTiers(all, { tiers: new Map([["A", null]]) }, "No pool of X can be read right now."), (e) => e instanceof SnapshotUnavailableError && /No pool of X/.test(e.message));
});

test("readableTiers: unreadable tiers are left out, the readable ones stay", () => {
  const all = [{ swapState: "A" }, { swapState: "B" }];
  assert.deepEqual(readableTiers(all, { tiers: new Map([["A", null], ["B", { x: 1 }]]) }), [{ swapState: "B" }]);
});

test("onReadFailed is called for each failed read, not for good ones, and a throwing hook changes nothing", async () => {
  let failures = 0;
  let fail = false;
  const w = world();
  const s = createPoolSnapshot({
    tiers, log: () => {}, onReadFailed: () => { failures++; throw new Error("metrics broke"); },
    readAccounts: async (keys) => { if (fail) throw new Error("down"); return keys.map((k) => w[k] ?? null); },
  });
  await s.refresh();
  fail = true;
  await s.refresh(); await s.refresh();
  assert.equal(failures, 2);
  assert.equal(s.read().tiers.get("S1").reserveA, 990n);
});

test("chainPoolKeys: tiers, then each CLMM pool with its two vaults, then the farm; each once", () => {
  const chain = { dex: { tiers: [tier(1), tier(1), tier(2)], farm: { farm: "F" } }, clmm: { pools: [{ pool: "C1", vault0: "V0", vault1: "V1" }, { pool: "C2", vault0: "V0", vault1: "V2" }] } };
  assert.deepEqual(chainPoolKeys(chain), ["S1", "A1", "B1", "M1", "S2", "A2", "B2", "M2", "C1", "V0", "V1", "C2", "V2", "F"]);
  assert.deepEqual(chainPoolKeys({ dex: { tiers: [tier(1)], farm: {} } }), ["S1", "A1", "B1", "M1"]);
  assert.deepEqual(chainPoolKeys({}), []);
});

test("answers with readAt stamp the age of the oldest read, not now; read().accounts holds the raw bytes", async () => {
  const c = clock();
  const w = world();
  const keys = [...snapshotKeys(tiers), "C1"];
  const readAccounts = async (ks) => ks.map((k, i) => (k === "C1" ? { data: new Uint8Array([7, 7]), readAt: 4_000 } : w[k] ? { ...w[k], readAt: 3_000 + i } : null));
  const s = createPoolSnapshot({ tiers, keys, readAccounts, now: c.now, log: () => {} });
  await s.refresh();
  const r = s.read();
  assert.equal(r.ageMs, 5_000 - 3_000);
  assert.deepEqual([...r.accounts.get("C1")], [7, 7]);
  assert.equal(r.accounts.get("S1").length, 308);
  assert.equal(r.tiers.get("S1").reserveA, 990n);
});

test("a missing account (null) does not count toward the read time; without readAt the age is from now", async () => {
  const c = clock();
  const w = world(); delete w.M2;
  const readAccounts = async (ks) => ks.map((k) => (w[k] ? { ...w[k], readAt: 4_900 } : null));
  const s = createPoolSnapshot({ tiers, readAccounts, now: c.now, log: () => {} });
  await s.refresh();
  assert.equal(s.read().ageMs, 100);
  assert.equal(s.read().accounts.get("M2"), null);
  const plain = createPoolSnapshot({ tiers, readAccounts: readerOf(world()), now: c.now, log: () => {} });
  await plain.refresh();
  assert.equal(plain.read().ageMs, 0);
});

test("freshView passes at exactly 10 s and refuses above it with a plain message", () => {
  assert.equal(POOL_DATA_MAX_AGE_MS, 10_000);
  const v = { ageMs: 10_000 };
  assert.equal(freshView(v), v);
  assert.throws(() => freshView({ ageMs: 10_001 }), (e) => e instanceof SnapshotUnavailableError && e.message === "Pool data is out of date right now (last read 10 s ago), so nothing is quoted. Try again in a moment.");
});

test("poolSource: the database when the URL is set, the chain in local dev, none in production", () => {
  assert.equal(poolSource({ ROME_DEX_DATABASE_URL: "postgres://x", NODE_ENV: "production" }), "database");
  assert.equal(poolSource({ ROME_DEX_DATABASE_URL: "", NODE_ENV: "development" }), "chain");
  assert.equal(poolSource({}), "chain");
  assert.equal(poolSource({ ROME_DEX_DATABASE_URL: "", NODE_ENV: "production" }), "none");
  assert.equal(poolSource({ NODE_ENV: "production" }), "none");
});

const clmmChain = (n, arrays = 3) => ({ clmm: { pools: Array.from({ length: n }, (_, i) => ({ pool: `C${i}`, vault0: `X${i}`, vault1: `Y${i}`, tickArrays: Object.fromEntries(Array.from({ length: arrays }, (_, j) => [String(j * 704), `T${i}_${j}`])) })) } });

test("chainPoolKeys: each CLMM pool is followed by its tick arrays", () => {
  const keys = chainPoolKeys(clmmChain(2, 2));
  assert.deepEqual(keys, ["C0", "X0", "Y0", "T0_0", "T0_1", "C1", "X1", "Y1", "T1_0", "T1_1"]);
});

test("chunkGroups: a pool is never split from its tick arrays; each key once; a group over the size is reported", () => {
  const groups = [["a"], ["P", "V", "W", "T1", "T2"], ["P", "V"], ["b", "c"]];
  assert.deepEqual(chunkGroups(groups, 6), [["a", "P", "V", "W", "T1", "T2"], ["b", "c"]]);
  assert.deepEqual(chunkGroups(groups, 5), [["a"], ["P", "V", "W", "T1", "T2"], ["b", "c"]]);
  const seen = [];
  const big = Array.from({ length: 7 }, (_, i) => `k${i}`);
  assert.deepEqual(chunkGroups([big], 5, (g) => seen.push(g.length)).map((c) => c.length), [5, 2]);
  assert.deepEqual(seen, [7]);
});

test("a snapshot with groups reads a CLMM pool and its tick arrays in one call", async () => {
  const chain = clmmChain(3, 3);
  const groups = [...chainPoolKeyGroups(chain)];
  const filler = Array.from({ length: 95 }, (_, i) => [`f${i}`]);
  const calls = [];
  const s = createPoolSnapshot({ tiers: [], keys: [...filler, ...groups].flat(), groups: [...filler, ...groups], readAccounts: async (ks) => { calls.push(ks); return ks.map(() => ({ data: new Uint8Array(1) })); }, log: () => {} });
  await s.refresh();
  for (const g of groups) assert.ok(calls.some((c) => g.every((k) => c.includes(k))), `${g[0]} and its arrays share a call`);
  assert.ok(calls.every((c) => c.length <= MAX_KEYS_PER_READ));
});
