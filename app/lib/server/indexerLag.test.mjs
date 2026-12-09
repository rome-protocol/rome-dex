import { test } from "node:test";
import assert from "node:assert/strict";
import { createLagReader, createUnresolvedReader } from "./indexerLag.mjs";
import { registry, setIndexerLag, setUnresolved } from "./appMetrics.mjs";

test("lag is now minus the block time at indexed_through, read at most once per ttl, shared by concurrent callers", async () => {
  let reads = 0;
  let clock = 1_000_000_000_000;
  const r = createLagReader({ now: () => clock, ttlMs: 10_000, query: async () => { reads++; return { rows: [{ block_time: "999999900" }] }; } });
  assert.equal(r.last(), undefined);
  assert.deepEqual(await Promise.all([r.read(), r.read()]), [100, 100]);
  assert.equal(reads, 1);
  clock += 5_000;
  assert.equal(await r.read(), 100); // still cached
  clock += 6_000;
  assert.equal(await r.read(), 111);
  assert.equal(reads, 2);
  assert.equal(r.last(), 111);
});

test("a database that cannot be read, or no block time yet, is a null lag, not an error", async () => {
  assert.equal(await createLagReader({ query: async () => { throw new Error("connect ECONNREFUSED 10.0.0.1:5432"); } }).read(), null);
  assert.equal(await createLagReader({ query: async () => ({ rows: [{ block_time: null }] }) }).read(), null);
  assert.equal(await createLagReader({ query: async () => ({ rows: [] }) }).read(), null);
});

test("the lag gauge is in /api/metrics, and left out when unknown", () => {
  setIndexerLag(42);
  assert.match(registry.render(), /^rome_dex_indexer_lag_seconds 42$/m);
  setIndexerLag(null);
  assert.doesNotMatch(registry.render(), /^rome_dex_indexer_lag_seconds /m);
});

test("the health value never waits on the database: null without a database, the last known lag with one", async () => {
  const { indexerLagForHealth } = await import("./indexerLag.mjs");
  const before = process.env.ROME_DEX_DATABASE_URL;
  try {
    delete process.env.ROME_DEX_DATABASE_URL;
    assert.equal(indexerLagForHealth(), null);
    process.env.ROME_DEX_DATABASE_URL = "postgres://nobody:fake@127.0.0.1:1/none"; // never connected to: nothing reads it
    assert.deepEqual(indexerLagForHealth(), { lagSeconds: null });
  } finally {
    if (before === undefined) delete process.env.ROME_DEX_DATABASE_URL; else process.env.ROME_DEX_DATABASE_URL = before;
  }
});

test("unresolved actions by reason are read from the database at most once per ttl, and reach /api/metrics as rome_dex_indexer_unresolved_total", async () => {
  let reads = 0;
  let clock = 1_000_000;
  const r = createUnresolvedReader({ now: () => clock, ttlMs: 10_000, query: async () => { reads++; return { rows: [{ reason: "unknown_hash", n: 2 }, { reason: "unrecoverable_signature", n: 1 }] }; } });
  assert.equal(r.last(), undefined);
  const counts = await r.read();
  assert.deepEqual(counts, { unknown_hash: 2, unrecoverable_signature: 1, unreadable_instruction: 0 });
  await r.read();
  assert.equal(reads, 1);
  setUnresolved(counts);
  assert.match(registry.render(), /^rome_dex_indexer_unresolved_total\{reason="unknown_hash"\} 2$/m);
  assert.match(registry.render(), /^rome_dex_indexer_unresolved_total\{reason="unrecoverable_signature"\} 1$/m);
  setUnresolved({ unknown_hash: 1 }); // a counter never goes down
  assert.match(registry.render(), /^rome_dex_indexer_unresolved_total\{reason="unknown_hash"\} 2$/m);
  setUnresolved({ unknown_hash: 3 });
  assert.match(registry.render(), /^rome_dex_indexer_unresolved_total\{reason="unknown_hash"\} 3$/m);
  // A table that cannot be read leaves the series as it was; nothing throws.
  assert.equal(await createUnresolvedReader({ query: async () => { throw new Error("permission denied for table unresolved_actions"); } }).read(), null);
  setUnresolved(null);
});

test("every known reason is a series from the start, at 0, so the first unresolved action of a reason shows as an increase", async () => {
  const counts = await createUnresolvedReader({ query: async () => ({ rows: [] }) }).read();
  assert.deepEqual(counts, { unknown_hash: 0, unrecoverable_signature: 0, unreadable_instruction: 0 });
  setUnresolved(counts);
  for (const reason of Object.keys(counts)) assert.match(registry.render(), new RegExp(`^rome_dex_indexer_unresolved_total\\{reason="${reason}"\\} (?:\\d+)$`, "m"));
});
