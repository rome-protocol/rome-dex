import { test } from "node:test";
import assert from "node:assert/strict";
import { buildHealth, HEALTH_MAX_AGE_MS } from "./health.mjs";

test("200 when every chain's snapshot is at most 10 s old", () => {
  const r = buildHealth({ "200010": 1200, "101": 10_000 });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, poolSource: "database", chains: { "200010": { snapshotAgeMs: 1200 }, "101": { snapshotAgeMs: 10_000 } }, indexer: null });
  assert.equal(HEALTH_MAX_AGE_MS, 10_000);
});

test("503 before the first snapshot, with a null age and a plain reason", () => {
  const r = buildHealth({ "200010": null });
  assert.equal(r.status, 503);
  assert.equal(r.body.ok, false);
  assert.match(r.body.reason, /chain 200010: no pool snapshot yet/);
  assert.deepEqual(r.body.chains, { "200010": { snapshotAgeMs: null } });
  assert.equal(r.body.indexer, null);
});

test("503 when one chain's snapshot is too old, naming it", () => {
  const r = buildHealth({ a: 500, b: 14_400 });
  assert.equal(r.status, 503);
  assert.match(r.body.reason, /chain b: the pool snapshot is 14 s old/);
  assert.ok(!r.body.reason.includes("chain a"));
  assert.equal(r.body.chains.a.snapshotAgeMs, 500);
});

test("503 when no chain is served, and the answer never holds a URL", () => {
  const r = buildHealth({});
  assert.equal(r.status, 503);
  assert.ok(!JSON.stringify(buildHealth({ x: null })).includes("://"));
});

test("the indexer lag is reported and never makes the answer a 503; null when no database is configured", () => {
  const lagging = buildHealth({ a: 500 }, HEALTH_MAX_AGE_MS, { lagSeconds: 4000 });
  assert.equal(lagging.status, 200);
  assert.deepEqual(lagging.body.indexer, { lagSeconds: 4000 });
  assert.deepEqual(buildHealth({ a: 500 }, HEALTH_MAX_AGE_MS, { lagSeconds: null }).body.indexer, { lagSeconds: null });
  assert.equal(buildHealth({ a: 500 }).body.indexer, null);
  assert.deepEqual(buildHealth({ a: null }, HEALTH_MAX_AGE_MS, { lagSeconds: 3 }).body.indexer, { lagSeconds: 3 });
});

test("poolSource is in the body; \"none\" (no database in production) is a 503 with the reason, \"database\" with fresh ages is 200", () => {
  const none = buildHealth({ a: 500 }, HEALTH_MAX_AGE_MS, null, "none");
  assert.equal(none.status, 503);
  assert.equal(none.body.poolSource, "none");
  assert.match(none.body.reason, /no pool database is configured/);
  const db = buildHealth({ a: 500 }, HEALTH_MAX_AGE_MS, null, "database");
  assert.equal(db.status, 200);
  assert.equal(db.body.poolSource, "database");
  assert.equal(buildHealth({ a: 500 }, HEALTH_MAX_AGE_MS, null, "chain").body.poolSource, "chain");
});
