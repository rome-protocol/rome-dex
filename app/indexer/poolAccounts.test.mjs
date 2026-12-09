import { test } from "node:test";
import assert from "node:assert/strict";
import { createPoolAccountsLoop } from "./poolAccounts.mjs";
import { normalizeChains } from "../lib/chains/core.mjs";

const tier = (n) => ({ swapState: `S${n}`, vaultA: `A${n}`, vaultB: `B${n}`, poolMint: `M${n}` });
const chainOf = (rpc, tiers, extra = {}) => ({ solanaRpc: rpc, dex: { tiers, ...(extra.farm ? { farm: { farm: extra.farm } } : {}) }, ...(extra.clmm ? { clmm: { pools: extra.clmm } } : {}) });
const clock = () => { const c = { t: 1_000_000 }; c.now = () => c.t; return c; };
// A fake rpc per node address: reads are recorded, missing accounts answer null.
const fakeRpcs = (have = () => true) => {
  const reads = [];
  const by = new Map();
  const rpcFor = (chain) => by.get(chain.solanaRpc) ?? by.set(chain.solanaRpc, {
    multipleAccounts: async (keys) => { reads.push(keys); return { slot: 77, accounts: keys.map((k) => (have(k) ? Buffer.from(k) : null)) }; },
  }).get(chain.solanaRpc);
  return { reads, rpcFor };
};

test("the keys: 4 per tier, 3 per CLMM pool and the farm, each once across two chains on one rpc", async () => {
  const { reads, rpcFor } = fakeRpcs();
  const written = [];
  const c1 = chainOf("rpc1", [tier(1), tier(2)], { clmm: [{ pool: "C1", vault0: "V0", vault1: "V1" }], farm: "F" });
  const c2 = chainOf("rpc1", [tier(2), tier(3)]);
  const loop = createPoolAccountsLoop({ chains: [c1, c2], rpcFor, write: async (rows) => { written.push(rows); } });
  await loop.pass();
  assert.equal(reads.length, 1);
  assert.deepEqual(reads[0], ["S1", "A1", "B1", "M1", "S2", "A2", "B2", "M2", "C1", "V0", "V1", "F", "S3", "A3", "B3", "M3"]);
  assert.equal(written.length, 1);
  assert.equal(written[0].length, 16);
});

test("more than 100 keys are read in two calls, written once", async () => {
  const { reads, rpcFor } = fakeRpcs();
  const written = [];
  const tiers = Array.from({ length: 30 }, (_, i) => tier(i));
  const loop = createPoolAccountsLoop({ chains: [chainOf("rpc1", tiers)], rpcFor, write: async (r) => { written.push(r); } });
  await loop.pass();
  assert.deepEqual(reads.map((r) => r.length), [100, 20]);
  assert.equal(written.length, 1);
  assert.equal(written[0].length, 120);
});

test("one write per rpc group with one read_at taken after the reads; a missing account is data null; the slot is the read's", async () => {
  const c = clock();
  const { rpcFor } = fakeRpcs((k) => k !== "M1");
  const written = [];
  const slow = (chain) => { const r = rpcFor(chain); return { multipleAccounts: async (k) => { const a = await r.multipleAccounts(k); c.t += 400; return a; } }; };
  const cache = new Map();
  const loop = createPoolAccountsLoop({ chains: [chainOf("rpc1", [tier(1)]), chainOf("rpc2", [tier(2)])], rpcFor: (ch) => cache.get(ch.solanaRpc) ?? cache.set(ch.solanaRpc, slow(ch)).get(ch.solanaRpc), write: async (r) => { written.push(r); }, now: c.now });
  await loop.pass();
  assert.equal(written.length, 2);
  for (const rows of written) assert.equal(new Set(rows.map((r) => r.read_at)).size, 1);
  assert.equal(written[0][0].read_at, 1_000_400);
  assert.equal(written[1][0].read_at, 1_000_800);
  const m1 = written[0].find((r) => r.address === "M1");
  assert.equal(m1.data, null);
  assert.equal(m1.slot, 77);
  assert.deepEqual([...written[0].find((r) => r.address === "S1").data], [...Buffer.from("S1")]);
});

test("a failing chunk writes nothing and logs once within a minute; recovery writes and logs 'reading again'", async () => {
  const c = clock();
  let down = true;
  const inner = fakeRpcs();
  const rpc = { multipleAccounts: async (k) => { if (down) throw new Error("boom at https://mainnet.helius-rpc.com/?api-key=SECRET"); return inner.rpcFor({ solanaRpc: "x" }).multipleAccounts(k); } };
  const written = [];
  const logs = [];
  const tiers = Array.from({ length: 30 }, (_, i) => tier(i));
  const loop = createPoolAccountsLoop({ chains: [chainOf("rpc1", tiers)], rpcFor: () => rpc, write: async (r) => { written.push(r); }, now: c.now, log: (l) => logs.push(l) });
  await loop.pass(); c.t += 3_000; await loop.pass(); c.t += 3_000; await loop.pass();
  assert.equal(written.length, 0);
  assert.equal(logs.length, 1);
  assert.ok(!logs[0].includes("SECRET"));
  c.t += 60_000; await loop.pass();
  assert.equal(logs.length, 2);
  down = false;
  await loop.pass();
  assert.equal(written.length, 1);
  assert.match(logs[2], /reading again/);
  assert.equal(logs.length, 3);
});

test("a failing write is a failed pass too", async () => {
  const logs = [];
  const { rpcFor } = fakeRpcs();
  const loop = createPoolAccountsLoop({ chains: [chainOf("rpc1", [tier(1)])], rpcFor, write: async () => { throw new Error("db down"); }, log: (l) => logs.push(l) });
  await loop.pass();
  assert.match(logs[0], /db down/);
});

test("the loop runs a pass every interval (default 3000) and stop() ends it at once", async () => {
  const { reads, rpcFor } = fakeRpcs();
  const seen = [];
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...a) => { seen.push(ms); return realSetTimeout(fn, 5, ...a); };
  const loop = createPoolAccountsLoop({ chains: [chainOf("rpc1", [tier(1)])], rpcFor, write: async () => {} });
  try {
    loop.start();
    await new Promise((r) => realSetTimeout(r, 60));
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
  assert.ok(reads.length >= 2);
  assert.ok(seen.length > 0 && seen.every((ms) => ms <= 3000 && ms > 2900), `sleeps ${seen}`);
  loop.stop();
  const after = reads.length;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(reads.length, after);
});

test("a custom interval is honoured", async () => {
  const { rpcFor } = fakeRpcs();
  const seen = [];
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...a) => { seen.push(ms); return realSetTimeout(fn, 1, ...a); };
  const loop = createPoolAccountsLoop({ chains: [chainOf("rpc1", [tier(1)])], rpcFor, write: async () => {}, intervalMs: 250 });
  try {
    loop.start();
    await new Promise((r) => realSetTimeout(r, 20));
    loop.stop();
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
  assert.ok(seen.length > 0 && seen.every((ms) => ms <= 250 && ms > 150), `sleeps ${seen}`);
});

test("a CLMM pool and its tick arrays are read in one call, even across the 100-key line", async () => {
  const { reads, rpcFor } = fakeRpcs();
  const tiers = Array.from({ length: 24 }, (_, i) => tier(i)); // 96 keys, then the pool group of 6
  const clmm = [{ pool: "C1", vault0: "V0", vault1: "V1", tickArrays: { 0: "T0", 704: "T1", 1408: "T2" } }];
  const loop = createPoolAccountsLoop({ chains: [chainOf("rpc1", tiers, { clmm })], rpcFor, write: async () => {} });
  await loop.pass();
  assert.deepEqual(reads.map((r) => r.length), [96, 6]);
  assert.deepEqual(reads[1], ["C1", "V0", "V1", "T0", "T1", "T2"]);
});

test("the repo's chains.yaml: tick arrays add a few keys, one batched read per pass", async () => {
  const { loadChains } = await import("../scripts/solana-stub.mjs");
  const chains = loadChains();
  const { reads, rpcFor } = fakeRpcs();
  const written = [];
  const loop = createPoolAccountsLoop({ chains, rpcFor, write: async (r) => { written.push(r); } });
  await loop.pass();
  const arrays = new Set(chains.flatMap((c) => (c.clmm?.pools ?? []).flatMap((p) => Object.values(p.tickArrays ?? {}))));
  assert.ok(arrays.size > 0);
  const rpcs = new Set(chains.map((c) => c.solanaRpc));
  assert.equal(reads.length, rpcs.size, "one read per Solana rpc when the accounts fit 100 keys");
  assert.ok(reads.every((r) => r.length <= 100));
  for (const a of arrays) assert.ok(reads.some((r) => r.includes(a)));
});

test("a CLMM pool or farm with a bad address in the chains file is left out of the read; the tiers and the good pool are still read", async (t) => {
  t.mock.method(console, "warn", () => {});
  const K = ["So11111111111111111111111111111111111111112", "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU", "Bi3veaLpRmVwtkDE7ERWsPkfZEPydZcr3x7dTRDmuUHw", "2krxPtrJCAghMFFn8roLm7cUxXHG242k7bgVHZBwPSvK"];
  const raw = { chains: [{
    chainId: "1", name: "X", evmRpc: "e", solanaRpc: "rpc1", explorerBase: "x", romeEvmProgramId: "R",
    dex: { dexProgram: "D", tiers: [{ swapState: K[0], vaultA: K[1], vaultB: K[2], poolMint: K[3] }], farm: { farm: "not-a-key" } },
    clmm: { program: "P", router: "0x1", pools: [{ pool: K[0], vault0: K[1], vault1: K[2], tickArrays: { 0: K[3] } }, { pool: "BAD", vault0: K[1], vault1: K[2] }] },
  }] };
  const chains = normalizeChains(raw);
  const { reads, rpcFor } = fakeRpcs();
  const written = [];
  await createPoolAccountsLoop({ chains, rpcFor, write: async (r) => { written.push(r); } }).pass();
  assert.deepEqual(reads, [[K[0], K[1], K[2], K[3]]]);
  assert.equal(written[0].length, 4);
});
