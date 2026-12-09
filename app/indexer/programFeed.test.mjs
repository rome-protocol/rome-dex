// The program feed: one signature listing per program per pass, and the same rows as listing every pool on its own, on the real Hadrian fixtures.
import assert from "node:assert/strict";
import test from "node:test";
import { createProgramFeed, accountKeysOf } from "./programFeed.mjs";
import { createMemoryStore } from "./store.mjs";
import { syncPool } from "./sync.mjs";
import { fixture, POOL30, POOL5, PROGRAM } from "./helpers.mjs";

const prices = { forPool: async () => ({ A: 1, B: 150 }) };
const ALL = [POOL30.swapState, POOL5.swapState];
// Real transactions: four on pool 30, two on pool 5 (evm-swap-other-chain runs on a chain that is not served: a skipped row), and four that name neither pool.
const NAMES = ["hadrian-dotx-holder-2", "hadrian-dotx-holder-1", "hadrian-dotx-flag4", "sol-swap", "evm-swap", "sol-add", "sol-remove", "evm-add", "evm-swap-other-chain", "hadrian-dotx-no-priority-3", "hadrian-dotx-no-priority-1"];
const txs = Object.fromEntries(NAMES.map((n) => { const t = fixture(n); return [t.transaction.signatures[0], t]; }));
const info = (t) => ({ signature: t.transaction.signatures[0], slot: t.slot, blockTime: t.blockTime, err: t.meta.err });
const byAge = Object.values(txs).map(info).sort((a, b) => a.slot - b.slot); // oldest first
const newestFirst = (list) => [...list].sort((a, b) => b.slot - a.slot);

/** A fake indexer rpc over a growing chain history. Counts every call. Lists a pool or the program the way getSignaturesForAddress does (newest first, `until` and `before`). */
function fakeChain(initial) {
  let visible = [...initial]; // signatures on chain, oldest first
  const calls = { finalized: 0, signatures: [], transaction: [] };
  let failProgramListing = false;
  const missing = new Set();
  const rpc = {
    async finalized() { calls.finalized++; return { slot: 600_000_000, time: 1_800_000_000 }; },
    async signatures(address, { before, until, limit = 1000 } = {}) {
      calls.signatures.push({ address, before, until, limit });
      if (address === PROGRAM && failProgramListing) throw new Error("getSignaturesForAddress: both upstreams failed");
      let list = newestFirst(visible).filter((s) => address === PROGRAM || (accountKeysOf(txs[s.signature]).has(address)));
      if (before) list = list.slice(list.findIndex((s) => s.signature === before) + 1);
      if (until) { const i = list.findIndex((s) => s.signature === until); if (i >= 0) list = list.slice(0, i); }
      return list.slice(0, limit);
    },
    async transaction(signature) { calls.transaction.push(signature); return missing.has(signature) ? null : structuredClone(txs[signature]) ?? null; },
  };
  return { rpc, calls, add: (...more) => { visible = [...visible, ...more].sort((a, b) => a.slot - b.slot); }, failListing: (v) => { failProgramListing = v; }, hide: (s) => missing.add(s), show: (s) => missing.delete(s) };
}
const countOf = (calls, address) => calls.signatures.filter((c) => c.address === address).length;

function indexer(chain, store = createMemoryStore()) {
  const feed = createProgramFeed({ rpc: chain.rpc, program: PROGRAM, pools: [POOL30, POOL5] });
  const used = []; // how each pool was read in each pass: "feed" or "own"
  const run = async (pool, ctx) => {
    used.push(`${pool.swapState === POOL30.swapState ? "30" : "5"}:${ctx.signatures ? "feed" : "own"}`);
    const r = await syncPool(pool, { rpc: ctx.rpc, signatures: ctx.signatures, store, prices, resolveSender: async () => null, allPools: ALL });
    return !r.stopped;
  };
  return { store, used, pass: () => feed.pass(run) };
}
const snapshot = (store) => ({
  actions: [...store.state.actions].sort(([a], [b]) => (a < b ? -1 : 1)),
  unresolved: [...store.state.unresolved].sort(([a], [b]) => (a < b ? -1 : 1)),
  progress: [...store.state.progress].sort(([a], [b]) => (a < b ? -1 : 1)),
  through: store.state.through,
});

test("the pools read through the feed write the same rows, progress and indexed_through as each pool listing its own, on the same fixtures", async () => {
  // the current per-pool path: every pool lists its own signatures
  const own = createMemoryStore();
  const ownChain = fakeChain(byAge);
  for (const pool of [POOL30, POOL5]) await syncPool(pool, { rpc: ownChain.rpc, store: own, prices, resolveSender: async () => null, allPools: ALL });

  // the feed: the first pass reads the older half the old way; the later passes get the rest through the program listing, a few transactions at a time
  const chain = fakeChain(byAge.slice(0, 4));
  const ix = indexer(chain);
  await ix.pass();
  for (const next of [byAge.slice(4, 5), byAge.slice(5, 8), byAge.slice(8)]) { chain.add(...next); await ix.pass(); }
  assert.ok(ix.used.slice(2).includes("30:feed") && ix.used.includes("5:feed"));

  const want = snapshot(own);
  assert.ok(want.actions.length >= 6, "the fixtures give rows on both pools");
  assert.deepEqual(snapshot(ix.store).actions, want.actions);
  assert.deepEqual(snapshot(ix.store).unresolved, want.unresolved);
  assert.deepEqual(snapshot(ix.store).progress.map(([p, v]) => [p, v.last_signature]), want.progress.map(([p, v]) => [p, v.last_signature]));
});

test("a steady pass lists the program once and no pool, reads each new transaction once, and a quiet pass reads no transaction at all", async () => {
  const chain = fakeChain(byAge.slice(0, 6));
  const ix = indexer(chain);
  await ix.pass(); // first pass: the anchor, then every pool lists its own (backfill)
  assert.equal(countOf(chain.calls, PROGRAM), 1);
  assert.equal(countOf(chain.calls, POOL30.swapState) + countOf(chain.calls, POOL5.swapState) >= 2, true);

  // steady: the old path was one listing per pool (2 here); now one for the program
  for (const next of [byAge.slice(6, 8), [], byAge.slice(8, 9), [], byAge.slice(9)]) {
    const before = { program: countOf(chain.calls, PROGRAM), p30: countOf(chain.calls, POOL30.swapState), p5: countOf(chain.calls, POOL5.swapState), tx: chain.calls.transaction.length, slot: chain.calls.finalized };
    chain.add(...next);
    await ix.pass();
    assert.equal(countOf(chain.calls, PROGRAM) - before.program, 1);
    assert.equal(countOf(chain.calls, POOL30.swapState) - before.p30, 0);
    assert.equal(countOf(chain.calls, POOL5.swapState) - before.p5, 0);
    assert.equal(chain.calls.transaction.length - before.tx, next.length); // each new transaction once, however many pools parse it
    assert.equal(chain.calls.finalized - before.slot, 1); // one slot read per pass, not one per pool
  }
});

test("a pool that stopped reads its own signatures again until it is clean, then goes back to the feed; the other pool stays on the feed", async () => {
  const chain = fakeChain(byAge.slice(0, 3));
  const ix = indexer(chain);
  await ix.pass();
  // the newest pool 30 transaction is the one no upstream has yet
  const pool30Sigs = byAge.filter((s) => accountKeysOf(txs[s.signature]).has(POOL30.swapState));
  const gone = pool30Sigs[pool30Sigs.length - 1].signature;
  chain.hide(gone);
  chain.add(...byAge.slice(3));
  ix.used.length = 0;
  await ix.pass(); // the feed cannot read the transaction: every pool lists its own this pass, and pool 30 stops at it
  assert.deepEqual(ix.used, ["30:own", "5:own"]);
  ix.used.length = 0;
  chain.show(gone);
  await ix.pass();
  assert.deepEqual(ix.used, ["30:own", "5:feed"]); // pool 30 is not clean yet: its own listing; pool 5 was clean
  ix.used.length = 0;
  await ix.pass();
  assert.deepEqual(ix.used, ["30:feed", "5:feed"]);
});

test("when the program listing fails every pool lists its own, and the feed anchors again the next pass", async () => {
  const chain = fakeChain(byAge.slice(0, 5));
  const ix = indexer(chain);
  await ix.pass();
  chain.add(...byAge.slice(5));
  chain.failListing(true);
  ix.used.length = 0;
  await ix.pass();
  assert.deepEqual(ix.used, ["30:own", "5:own"]);
  chain.failListing(false);
  ix.used.length = 0;
  await ix.pass(); // anchors again; the pools were clean, so they join the feed from the next pass
  assert.deepEqual(ix.used, ["30:own", "5:own"]);
  ix.used.length = 0;
  await ix.pass();
  assert.deepEqual(ix.used, ["30:feed", "5:feed"]);
  // nothing was lost or doubled over the failure
  const full = createMemoryStore();
  const fullChain = fakeChain(byAge);
  for (const pool of [POOL30, POOL5]) await syncPool(pool, { rpc: fullChain.rpc, store: full, prices, resolveSender: async () => null, allPools: ALL });
  assert.deepEqual(snapshot(ix.store).actions, snapshot(full).actions);
});

/** The same chain, but a pool's own listing comes from a node that is behind: it sees only slots up to `state.view` and refuses a minContextSlot above it. The program listing (the feed's cursor) and every transaction are at the full view. */
function laggingPoolListing(chain, state) {
  const rpc = {
    ...chain.rpc,
    async finalized() { return { slot: state.view, time: 1_800_000_000 }; },
    async signatures(address, opts = {}) {
      const list = await chain.rpc.signatures(address, opts);
      if (address === PROGRAM) return list;
      if ((opts.minContextSlot ?? 0) > state.view) throw new Error("minContextSlot not reached");
      return list.filter((s) => s.slot <= state.view);
    },
  };
  return { ...chain, rpc };
}
const pool30Slots = byAge.filter((s) => accountKeysOf(txs[s.signature]).has(POOL30.swapState)).map((s) => s.slot);
const CAUGHT_UP = 600_000_000;
const fullRows = async () => {
  const full = createMemoryStore();
  const fullChain = fakeChain(byAge);
  for (const pool of [POOL30, POOL5]) await syncPool(pool, { rpc: fullChain.rpc, store: full, prices, resolveSender: async () => null, allPools: ALL });
  return snapshot(full).actions;
};

test("a first pass whose own listing comes from a node behind the feed's anchor does not join the feed over a gap: it refuses, lists again, and loses no row", async () => {
  const state = { view: Math.max(...pool30Slots) - 1 }; // one slot short of pool 30's newest transaction, below the anchor
  const chain = laggingPoolListing(fakeChain(byAge), state);
  const ix = indexer(chain);
  await ix.pass(); // the anchor is the program's newest signature; the lagging own listings are refused, nothing is written over the gap
  assert.equal(ix.store.state.actions.size, 0);
  state.view = CAUGHT_UP;
  await ix.pass();
  assert.deepEqual(ix.used.slice(-2), ["30:own", "5:own"]); // still own: it had not joined
  await ix.pass();
  assert.deepEqual(ix.used.slice(-2), ["30:feed", "5:feed"]);
  assert.deepEqual(snapshot(ix.store).actions, await fullRows());
});

test("a pass whose transactions could not be read, over a lagging own listing, does not let the pool join the feed past the cursor", async () => {
  const state = { view: CAUGHT_UP };
  const base = fakeChain(byAge.slice(0, 4));
  const chain = laggingPoolListing(base, state);
  const ix = indexer(chain);
  await ix.pass();
  await ix.pass(); // both pools are on the feed
  assert.deepEqual(ix.used.slice(-2), ["30:feed", "5:feed"]);
  const rest = byAge.slice(4);
  const gone = rest[rest.length - 1].signature;
  base.add(...rest);
  base.hide(gone); // the delta cannot be read: every pool lists its own, and the cursor has moved to the delta's newest
  state.view = Math.max(...pool30Slots) - 1; // and the node that answers them is behind the cursor
  await ix.pass();
  assert.deepEqual(ix.used.slice(-2), ["30:own", "5:own"]);
  base.show(gone);
  state.view = CAUGHT_UP;
  await ix.pass();
  await ix.pass();
  assert.deepEqual(ix.used.slice(-2), ["30:feed", "5:feed"]);
  assert.deepEqual(snapshot(ix.store).actions, await fullRows());
});

test("a transaction that names a pool only through a lookup table is still given to that pool", () => {
  const t = { transaction: { message: { accountKeys: [{ pubkey: "A" }, "B"] } }, meta: { loadedAddresses: { writable: ["C"], readonly: ["D"] } } };
  assert.deepEqual([...accountKeysOf(t)].sort(), ["A", "B", "C", "D"]);
});

test("a pool that leaves the pool list and comes back reads from its own last signature again: the feed passed its transactions while it was away", async () => {
  const chain = fakeChain(byAge.slice(0, 4));
  const store = createMemoryStore();
  const pools = [POOL30, POOL5]; // the list can change between passes (listed open pools)
  const feed = createProgramFeed({ rpc: chain.rpc, program: PROGRAM, pools });
  const used = [];
  const run = async (pool, ctx) => {
    used.push(`${pool.swapState === POOL30.swapState ? "30" : "5"}:${ctx.signatures ? "feed" : "own"}`);
    return !(await syncPool(pool, { rpc: ctx.rpc, signatures: ctx.signatures, store, prices, resolveSender: async () => null, allPools: ALL })).stopped;
  };
  await feed.pass(run);
  await feed.pass(run); // both pools are on the feed now
  assert.ok(used.slice(2).every((u) => u.endsWith("feed")));
  pools.splice(0, pools.length, POOL5); // pool 30 leaves
  chain.add(...byAge.slice(4)); // transactions of pool 30 are written on chain while it is away
  await feed.pass(run);
  pools.push(POOL30); // and comes back
  used.length = 0;
  await feed.pass(run);
  assert.ok(used.includes("30:own"), "pool 30 lists its own signatures after it comes back");
  const want = createMemoryStore();
  for (const pool of [POOL30, POOL5]) await syncPool(pool, { rpc: fakeChain(byAge).rpc, store: want, prices, resolveSender: async () => null, allPools: ALL });
  assert.deepEqual([...store.state.actions.keys()].sort(), [...want.state.actions.keys()].sort());
});
