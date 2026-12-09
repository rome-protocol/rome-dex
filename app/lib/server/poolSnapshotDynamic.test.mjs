// The snapshot's tier and key lists may change while it runs (listed open pools come and go) without the
// snapshot being replaced, so a change never answers 503 for the ~1 s a new snapshot needs for its first read.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPoolSnapshot, freshView, SnapshotUnavailableError } from "./poolSnapshot.mjs";

function writeU64(buf, offset, v) { for (let i = 0; i < 8; i++) { buf[offset + i] = Number(v & 0xffn); v >>= 8n; } }
const swapAccount = () => { const b = new Uint8Array(308); b[0] = 2; b[1] = 1; return { data: b }; };
const tokenAccount = (amount) => { const b = new Uint8Array(165); writeU64(b, 64, amount); return { data: b }; };
const mintAccount = (supply) => { const b = new Uint8Array(82); writeU64(b, 36, supply); return { data: b }; };
const tier = (n) => ({ swapState: `S${n}`, vaultA: `A${n}`, vaultB: `B${n}`, poolMint: `M${n}` });
const world = () => ({
  S1: swapAccount(), A1: tokenAccount(1_000n), B1: tokenAccount(2_000n), M1: mintAccount(5n),
  S2: swapAccount(), A2: tokenAccount(7n), B2: tokenAccount(8n), M2: mintAccount(9n),
});
const readerOf = (w, calls = []) => async (keys) => { calls.push(keys); return keys.map((k) => w[k] ?? null); };

test("tiers and groups given as functions are asked on every read, so a changed list takes effect at the next read", async () => {
  let list = [tier(1)];
  const calls = [];
  const s = createPoolSnapshot({ tiers: async () => list, groups: (t) => t.map((x) => [x.swapState, x.vaultA, x.vaultB, x.poolMint]), readAccounts: readerOf(world(), calls), log: () => {} });
  await s.refresh();
  assert.deepEqual([...s.read().tiers.keys()], ["S1"]);
  list = [tier(1), tier(2)]; // a pool is listed
  await s.refresh();
  assert.deepEqual([...s.read().tiers.keys()], ["S1", "S2"]);
  assert.deepEqual(calls.at(-1), ["S1", "A1", "B1", "M1", "S2", "A2", "B2", "M2"]);
  list = [tier(1)]; // and delisted
  await s.refresh();
  assert.deepEqual([...s.read().tiers.keys()], ["S1"]);
});

test("a key-list change never leaves a moment with no snapshot: read() stays answered before, during and after the change", async () => {
  let list = [tier(1)];
  let release;
  const gate = new Promise((r) => { release = r; });
  let slow = false;
  const w = world();
  const s = createPoolSnapshot({
    tiers: () => list,
    groups: (t) => t.map((x) => [x.swapState, x.vaultA, x.vaultB, x.poolMint]),
    readAccounts: async (keys) => { if (slow) await gate; return keys.map((k) => w[k] ?? null); },
    log: () => {},
  });
  await s.refresh();
  assert.notEqual(s.read(), null);
  list = [tier(1), tier(2)];
  slow = true;
  const pending = s.refresh(); // the read with the new list is under way
  const during = s.read();
  assert.notEqual(during, null, "the last good snapshot is still served while the new list is read");
  assert.deepEqual([...during.tiers.keys()], ["S1"]);
  release();
  await pending;
  assert.deepEqual([...s.read().tiers.keys()], ["S1", "S2"]);
});

test("a failed read after a list change keeps serving the last good snapshot", async () => {
  let list = [tier(1)];
  let fail = false;
  const w = world();
  const s = createPoolSnapshot({ tiers: () => list, readAccounts: async (keys) => { if (fail) throw new Error("down"); return keys.map((k) => w[k] ?? null); }, log: () => {} });
  await s.refresh();
  list = [tier(1), tier(2)];
  fail = true;
  await s.refresh();
  assert.deepEqual([...s.read().tiers.keys()], ["S1"]);
});

test("a tier function that throws is a failed read, not a crash: the last good snapshot stays", async () => {
  let boom = false;
  const w = world();
  const s = createPoolSnapshot({ tiers: () => { if (boom) throw new Error("book down"); return [tier(1)]; }, readAccounts: readerOf(w), log: () => {} });
  await s.refresh();
  boom = true;
  await s.refresh();
  assert.notEqual(s.read(), null);
  assert.match(s.status().error.message, /book down/);
});

test("with plain arrays nothing changes: the same reads as before", async () => {
  const calls = [];
  const s = createPoolSnapshot({ tiers: [tier(1), tier(2)], readAccounts: readerOf(world(), calls), log: () => {} });
  await s.refresh();
  assert.deepEqual(calls[0], ["S1", "A1", "B1", "M1", "S2", "A2", "B2", "M2"]);
});

// ---- the age of the data (review: a list change must never make the whole chain answer 503) ----
const openTier = (n) => ({ ...tier(n), source: "open" });
const at = (e, readAt) => (e ? { ...e, readAt } : null);
const readerWithAges = (w, ages, optionalSeen = []) => async (keys, opts) => { optionalSeen.push(opts?.optional); return keys.map((k) => at(w[k] ?? null, ages[k] ?? ages.default)); };

test("an open pool's old accounts leave only that pool out: the configured pools stay fresh and nothing is refused", async () => {
  let t = 1_000_000;
  const ages = { default: t - 400, S2: t - 30_000, A2: t - 30_000, B2: t - 30_000, M2: t - 30_000 };
  const s = createPoolSnapshot({ tiers: [tier(1), openTier(2)], readAccounts: readerWithAges(world(), ages), now: () => t, log: () => {} });
  await s.refresh();
  const r = s.read();
  assert.ok(r.ageMs <= 1_000, `the age is the configured accounts' (${r.ageMs} ms), not the open pool's`);
  assert.equal(freshView(r).tiers.get("S1")?.reserveA, 1_000n);
  assert.equal(r.tiers.get("S2"), null);
  assert.deepEqual(r.unreadable, ["S2"]);
});

test("an open pool whose accounts are all fresh is served, and its read times count for nothing else", async () => {
  const t = 1_000_000;
  const ages = { default: t - 400, S2: t - 9_000, A2: t - 9_000, B2: t - 9_000, M2: t - 9_000 };
  const s = createPoolSnapshot({ tiers: [tier(1), openTier(2)], readAccounts: readerWithAges(world(), ages), now: () => t, log: () => {} });
  await s.refresh();
  assert.ok(s.read().ageMs <= 1_000);
  assert.equal(s.read().tiers.get("S2")?.reserveA, 7n);
});

test("an open pool with one account missing is unreadable; the reader is told which keys may be missing", async () => {
  const t = 1_000_000;
  const w = world();
  delete w.B2; // the indexer has not read this pool's vault yet
  const seen = [];
  const s = createPoolSnapshot({ tiers: [tier(1), openTier(2)], readAccounts: readerWithAges(w, { default: t }, seen), now: () => t, log: () => {} });
  await s.refresh();
  assert.equal(s.read().tiers.get("S2"), null);
  assert.notEqual(s.read().tiers.get("S1"), null);
  assert.deepEqual([...seen[0]].sort(), ["A2", "B2", "M2", "S2"], "only an open pool's own accounts may be missing");
});

test("a configured pool's old accounts still make the data old (the age is the configured accounts' minimum)", async () => {
  const t = 1_000_000;
  const s = createPoolSnapshot({ tiers: [tier(1), openTier(2)], readAccounts: readerWithAges(world(), { default: t, A1: t - 30_000 }), now: () => t, log: () => {} });
  await s.refresh();
  assert.throws(() => freshView(s.read()), SnapshotUnavailableError);
});

// ---- second review: the open pool's age is checked when the snapshot is served, not only when it was read ----
test("an open pool read at 9 s old passes at read time but is left out once it is older than the limit at serve time; the configured pools are served by the snapshot's own age", async () => {
  let t = 1_000_000;
  const ages = { default: t - 400, S2: t - 9_000, A2: t - 9_000, B2: t - 9_000, M2: t - 9_000 };
  const s = createPoolSnapshot({ tiers: [tier(1), openTier(2)], readAccounts: readerWithAges(world(), ages), now: () => t, log: () => {} });
  await s.refresh();
  assert.equal(s.read().tiers.get("S2")?.reserveA, 7n); // fresh enough when read
  t += 2_000; // the next read does not land; the open pool's data is now 11 s old, the configured pools' 2.4 s
  const r = s.read();
  assert.equal(r.tiers.get("S2"), null);
  assert.deepEqual(r.unreadable, ["S2"]);
  assert.equal(freshView(r).tiers.get("S1")?.reserveA, 1_000n);
  t -= 2_000;
  assert.equal(s.read().tiers.get("S2")?.reserveA, 7n); // nothing about the stored snapshot was changed by the check
});
