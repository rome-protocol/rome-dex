import { test } from "node:test";
import assert from "node:assert/strict";
import { registry, instrumentRoute, recordUpstream, recordSend, recordSnapshotFailure, setSnapshotAges, renderMetrics } from "./appMetrics.mjs";
import * as again from "./appMetrics.mjs?second-copy";
import { bearerMatches, serveMetrics } from "./metricsRoute.mjs";

const line = (text, start) => text.split("\n").find((l) => l.startsWith(start));

test("a second copy of the module shares the one registry through globalThis", () => {
  assert.equal(again.registry, registry);
  recordSend("sent", "helius");
  again.recordSend("sent", "helius");
  assert.equal(line(renderMetrics(), 'rome_dex_rpc_send_total{outcome="sent",upstream="helius"}'), 'rome_dex_rpc_send_total{outcome="sent",upstream="helius"} 2');
});

test("instrumentRoute counts the status class and times the call; a throw is a 500 and is rethrown", async () => {
  const ok = instrumentRoute("/t/ok", async () => new Response("x", { status: 201 }));
  const bad = instrumentRoute("/t/bad", () => new Response("x", { status: 503 }));
  const boom = instrumentRoute("/t/boom", async () => { throw new Error("x"); });
  await ok(); await ok(); await bad();
  await assert.rejects(boom(), /x/);
  const text = renderMetrics();
  assert.ok(text.includes('rome_dex_http_requests_total{route="/t/ok",class="2xx"} 2'));
  assert.ok(text.includes('rome_dex_http_requests_total{route="/t/bad",class="5xx"} 1'));
  assert.ok(text.includes('rome_dex_http_requests_total{route="/t/boom",class="5xx"} 1'));
  assert.ok(text.includes('rome_dex_http_request_duration_seconds_count{route="/t/ok"} 2'));
});

test("upstream attempts: calls, errors by reason, and latency only for attempts that went out", () => {
  recordUpstream("inhouse", "read", null, 30);
  recordUpstream("inhouse", "read", "timeout", 5000);
  recordUpstream("helius", "send", "over_cap", null);
  const text = renderMetrics();
  assert.ok(text.includes('rome_dex_solana_rpc_calls_total{upstream="inhouse",kind="read"} 2'));
  assert.ok(text.includes('rome_dex_solana_rpc_errors_total{upstream="inhouse",kind="read",reason="timeout"} 1'));
  assert.ok(text.includes('rome_dex_solana_rpc_errors_total{upstream="helius",kind="send",reason="over_cap"} 1'));
  assert.ok(text.includes('rome_dex_solana_rpc_duration_seconds_count{upstream="inhouse",kind="read"} 2'));
  assert.ok(!text.includes('rome_dex_solana_rpc_duration_seconds_count{upstream="helius",kind="send"}'));
});

test("snapshot gauges: age in seconds, ready flag, no age before the first snapshot; failures count per chain", () => {
  recordSnapshotFailure("200"); recordSnapshotFailure(200);
  setSnapshotAges({ 100: 2500, 200: null });
  let text = renderMetrics();
  assert.ok(text.includes('rome_dex_pool_snapshot_age_seconds{chain="100"} 2.5'));
  assert.ok(!text.includes('rome_dex_pool_snapshot_age_seconds{chain="200"}'));
  assert.ok(text.includes('rome_dex_pool_snapshot_ready{chain="100"} 1'));
  assert.ok(text.includes('rome_dex_pool_snapshot_ready{chain="200"} 0'));
  assert.ok(text.includes('rome_dex_pool_snapshot_read_failures_total{chain="200"} 2'));
  setSnapshotAges({ 100: 1000 }); // a chain no longer served disappears
  text = renderMetrics();
  assert.ok(!text.includes('chain="200"} 0'));
});

test("bearerMatches: exact token only", () => {
  assert.equal(bearerMatches("Bearer s3cret", "s3cret"), true);
  for (const h of [null, "", "s3cret", "Bearer ", "Bearer s3cre", "Bearer s3cret2", "bearer s3cret", "Basic s3cret", "Bearer  s3cret"]) assert.equal(bearerMatches(h, "s3cret"), false, String(h));
  assert.equal(bearerMatches("Bearer anything", undefined), false);
  assert.equal(bearerMatches("Bearer ", ""), false);
});

test("serveMetrics: 404 without the token or while the setting is unset; 200 text format with it; never cached", () => {
  let asked = 0;
  const getAges = () => { asked++; return { 100: 1000 }; };
  const none = serveMetrics({ authorization: null, token: "t", getAges });
  assert.equal(none.status, 404);
  assert.equal(none.headers["cache-control"], "no-store");
  assert.equal(serveMetrics({ authorization: "Bearer t", token: undefined, getAges }).status, 404);
  assert.equal(serveMetrics({ authorization: "Bearer wrong", token: "t", getAges }).status, 404);
  assert.equal(asked, 0);
  const ok = serveMetrics({ authorization: "Bearer t", token: "t", getAges });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers["cache-control"], "no-store");
  assert.match(ok.headers["content-type"], /^text\/plain; version=0\.0\.4/);
  assert.ok(ok.body.includes("# TYPE rome_dex_http_requests_total counter"));
  assert.ok(ok.body.includes('rome_dex_pool_snapshot_age_seconds{chain="100"} 1'));
});

test("serveMetrics: a failing snapshot read drops the snapshot gauges and still serves the rest", () => {
  const out = serveMetrics({ authorization: "Bearer t", token: "t", getAges: () => { throw new Error("no chains file"); } });
  assert.equal(out.status, 200);
  assert.ok(!out.body.includes("rome_dex_pool_snapshot_age_seconds{"));
  assert.ok(out.body.includes("rome_dex_http_requests_total"));
});

test("serveMetrics: the unresolved-action counts are served by reason, and a throwing reader does not stop the answer", () => {
  const ok = serveMetrics({ authorization: "Bearer t", token: "t", getAges: () => ({}), getUnresolved: () => ({ unknown_hash: 4 }) });
  assert.ok(ok.body.includes('rome_dex_indexer_unresolved_total{reason="unknown_hash"} 4'));
  assert.equal(serveMetrics({ authorization: "Bearer t", token: "t", getAges: () => ({}), getUnresolved: () => { throw new Error("x"); } }).status, 200);
});

test("serveMetrics: a token read from a file with a trailing newline still matches", () => {
  assert.equal(serveMetrics({ authorization: "Bearer t", token: "t\n", getAges: () => ({}) }).status, 200);
  assert.equal(serveMetrics({ authorization: "Bearer ", token: "\n", getAges: () => ({}) }).status, 404);
});

test("instrumentRoute: a route shows only the classes it answered with, and an odd status is \"other\"", async () => {
  await instrumentRoute("/t/odd", () => new Response(null, { status: 200 }))();
  await instrumentRoute("/t/odd", () => ({ status: 99 }))();
  const text = renderMetrics();
  assert.ok(text.includes('rome_dex_http_requests_total{route="/t/odd",class="2xx"} 1'));
  assert.ok(text.includes('rome_dex_http_requests_total{route="/t/odd",class="other"} 1'));
  assert.ok(!text.includes('rome_dex_http_requests_total{route="/t/odd",class="5xx"}'));
});
