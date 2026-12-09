// What the app measures about itself, on one registry shared by every module copy through globalThis (the
// same reason solanaRpc.mjs keeps its router state there). Served by GET /api/metrics (metricsRoute.mjs).
//   rome_dex_http_requests_total{route,class}            requests per API route and status class (2xx, 3xx, 4xx, 5xx)
//   rome_dex_http_request_duration_seconds{route}        latency per route
//   rome_dex_solana_rpc_calls_total{upstream,kind}       every attempt at an upstream; upstream is "inhouse", "helius" or "quicknode", kind "read" or "send"
//   rome_dex_solana_rpc_errors_total{upstream,kind,reason}  reason: timeout, transport, http_status, bad_response,
//                                                          json_rpc_error, node_unhealthy (JSON-RPC -32005, the in-house node's health signal), over_cap, aborted
//   rome_dex_solana_rpc_duration_seconds{upstream,kind}  latency of attempts that went out (an over-cap attempt never did)
//   rome_dex_pool_snapshot_ready{chain}, rome_dex_pool_snapshot_age_seconds{chain}   filled at each scrape; the age is left out before the first good snapshot
//   rome_dex_pool_snapshot_read_failures_total{chain}    failed snapshot reads
//   rome_dex_config_entries_dropped{chain}               CLMM pools and farms left out because the chains file gives a bad address
//   rome_dex_rpc_send_total{outcome,upstream}            /rpc sendTransaction outcomes: sent (upstream = who answered),
//                                                        refused_relay_rule, refused_request_rules, failed (upstream "none")
//   sent means an upstream answered, including a JSON-RPC error answer (a failed preflight, an expired blockhash); the
//   rejections per attempt are in rome_dex_solana_rpc_errors_total{kind="send",reason="json_rpc_error"}. failed also counts
//   a caller that went away mid-send.
// Send outcomes here are Solana-wallet sends only: an EVM wallet sends to the Rome EVM RPC, not through this server, so
// EVM-lane send outcomes come from the proxy's own metrics (rome_proxy_*), never from here.
//   rome_dex_indexer_lag_seconds                         seconds since the block time of the slot the DEX indexer is complete through
//                                                        filled at each scrape from the last read of the indexer database,
//                                                        left out when no database is configured or it cannot be read
//   rome_dex_indexer_unresolved_total{reason}            DEX actions the indexer could not find an EVM sender for (rows in unresolved_actions
//                                                        by reason: unknown_hash = the EVM RPC did not know the hash 10 minutes after its block time or answered with something that cannot be taken (another hash, a zero from, a wallet other than the Ed25519 signer of the holder hash); unrecoverable_signature, unreadable_instruction); each earns no Civitas point and is
//                                                        missing from analytics volume. Filled at each scrape from the same database read as
//                                                        the lag; left out when it cannot be read. The alert rule lives in the deployment configuration.
// The indexer's own Solana reads (indexer/main.mjs) go through the same router in its own process, so its
// rome_dex_solana_rpc_* counts live in that process, not in this app's /api/metrics.
// Every label value is a fixed word or a configured chain id, never text from a request, and never an address.
import { createRegistry } from "./metrics.mjs";

const REGISTRY_KEY = Symbol.for("rome-dex.metrics.registry");
/** The app's one registry. */
export const registry = (globalThis[REGISTRY_KEY] ??= createRegistry());

const HTTP_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
const RPC_BUCKETS = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

const httpRequests = registry.counter("rome_dex_http_requests_total", "Requests per API route and status class.", ["route", "class"]);
const httpDuration = registry.histogram("rome_dex_http_request_duration_seconds", "Request latency per API route.", ["route"], HTTP_BUCKETS);
const rpcCalls = registry.counter("rome_dex_solana_rpc_calls_total", "Attempts at a Solana upstream, by upstream and kind (read or send).", ["upstream", "kind"]);
const rpcErrors = registry.counter("rome_dex_solana_rpc_errors_total", "Failed attempts at a Solana upstream, by reason.", ["upstream", "kind", "reason"]);
const rpcDuration = registry.histogram("rome_dex_solana_rpc_duration_seconds", "Latency of attempts sent to a Solana upstream (over-cap and already-aborted attempts are left out).", ["upstream", "kind"], RPC_BUCKETS);
const snapshotReady = registry.gauge("rome_dex_pool_snapshot_ready", "1 when the chain has a good pool snapshot, 0 before the first.", ["chain"]);
const snapshotAge = registry.gauge("rome_dex_pool_snapshot_age_seconds", "Age of the chain's last good pool snapshot.", ["chain"]);
const snapshotFailures = registry.counter("rome_dex_pool_snapshot_read_failures_total", "Failed reads of the pool data (the database, or the chain in local dev).", ["chain"]);
const indexerLag = registry.gauge("rome_dex_indexer_lag_seconds", "Seconds since the block time of the slot the DEX indexer is complete through.");
const unresolved = registry.counter("rome_dex_indexer_unresolved_total", "DEX actions the indexer could not find an EVM sender for, by reason.", ["reason"]);
const configDropped = registry.gauge("rome_dex_config_entries_dropped", "CLMM pools and farms left out of a chain because the chains file gives an address that is not a valid public key.", ["chain"]);
const sendOutcomes = registry.counter("rome_dex_rpc_send_total", "/rpc sendTransaction outcomes (Solana-wallet sends only).", ["outcome", "upstream"]);

const CLASSES = ["other", "other", "2xx", "3xx", "4xx", "5xx"]; // indexed by Math.floor(status / 100); 0 and 1 are "other"
const classIndex = (status) => (status >= 200 && status < 600 ? Math.floor(status / 100) : 0);

/** Counts one answered request. Cold path: instrumentRoute binds its series once instead. */
export function recordHttp(route, status, seconds) {
  httpRequests.inc([route, CLASSES[classIndex(status)]]);
  httpDuration.observe([route], seconds);
}

/**
 * Wraps a route handler so every answer is counted and timed. A throw counts as a 500 and is rethrown.
 * The series for the route are bound here, once, so a request only bumps a few numbers.
 * @template {(...args: any[]) => Response | Promise<Response>} F
 * @param {string} route a fixed name such as "/api/pools"
 * @param {F} handler
 * @returns {F}
 */
export function instrumentRoute(route, handler) {
  const duration = httpDuration.child([route]);
  const counts = []; // bound per class on first use, so a route shows only the classes it has answered with
  return /** @type {F} */ (async (...args) => {
    const began = performance.now();
    let status = 500;
    try {
      const res = await handler(...args);
      status = res.status;
      return res;
    } finally {
      const i = classIndex(status);
      (counts[i] ??= httpRequests.child([route, CLASSES[i]])).inc();
      duration.observe((performance.now() - began) / 1000);
    }
  });
}

// Bound series per upstream -> kind -> reason, made on first use and kept, so an attempt allocates nothing.
const upstreamSeries = {};
function seriesFor(upstream, kind) {
  const byKind = (upstreamSeries[upstream] ??= {});
  return (byKind[kind] ??= { calls: rpcCalls.child([upstream, kind]), duration: null, errors: {} });
}

/**
 * Counts one attempt at a Solana upstream. `reason` is null when it succeeded; `ms` is null when it never went out.
 * @param {string} upstream "inhouse", "helius" or "quicknode"
 * @param {"read"|"send"} kind
 * @param {string | null} reason
 * @param {number | null} ms
 */
export function recordUpstream(upstream, kind, reason, ms) {
  const s = seriesFor(upstream, kind);
  s.calls.inc();
  if (reason) (s.errors[reason] ??= rpcErrors.child([upstream, kind, reason])).inc();
  if (ms !== null) (s.duration ??= rpcDuration.child([upstream, kind])).observe(ms / 1000);
}

// Bound series per outcome -> upstream, made on first use and kept.
const sendSeries = {};

/** One /rpc sendTransaction outcome. `upstream` is the answering upstream for "sent", otherwise "none". */
export function recordSend(outcome, upstream = "none") {
  ((sendSeries[outcome] ??= {})[upstream] ??= sendOutcomes.child([outcome, upstream])).inc();
}

/** A failed pool snapshot read for a chain. */
export function recordSnapshotFailure(chainId) {
  snapshotFailures.inc([String(chainId)]);
}

/** Sets the snapshot gauges from the ages in ms (null before a chain's first good snapshot). Called at each scrape. */
export function setSnapshotAges(ages) {
  snapshotReady.reset();
  snapshotAge.reset();
  for (const [chain, ageMs] of Object.entries(ages)) {
    snapshotReady.set([chain], ageMs === null ? 0 : 1);
    if (ageMs !== null) snapshotAge.set([chain], ageMs / 1000);
  }
}

/** Sets the config-problem gauge from `{ chainId: count }`, set each time the chains file is read; a chain with no problem is left out. */
export function setConfigDropped(counts) {
  configDropped.reset();
  for (const [chain, n] of Object.entries(counts)) if (n > 0) configDropped.set([chain], n);
}

/** Everything the app measures, in the Prometheus text format. */
export const renderMetrics = () => registry.render();

/** Sets the indexer lag gauge (seconds), or leaves it out when `seconds` is null or undefined. Called at each scrape. */
export function setIndexerLag(seconds) {
  indexerLag.reset();
  if (typeof seconds === "number" && Number.isFinite(seconds)) indexerLag.set([], seconds);
}

/** Sets the unresolved-action totals from `{ reason: count }` (read from the indexer database at each scrape); does nothing for null or undefined. */
export function setUnresolved(counts) {
  if (!counts) return;
  for (const [reason, n] of Object.entries(counts)) if (Number.isFinite(n)) unresolved.setTotal([reason], n);
}
