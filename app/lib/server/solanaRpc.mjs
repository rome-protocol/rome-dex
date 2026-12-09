// Routed Solana RPC for the app's server. Three upstreams per chain, tried in a fixed order the caller cannot change:
//   "inhouse"     = the chain entry's solanaRpc: our own node for the chain's Solana cluster (the service record's URL, rendered
//                 into chains.yaml by the deployment)
//   "helius"    = the paid endpoint in the SOLANA_RPC_PAID setting, read when a call is made
//   "quicknode" = the second paid endpoint in the SOLANA_RPC_QUICKNODE setting (optional)
// Routing (sends and point reads may go to our own node; scans never do):
//   - a call whose every method is in IN_HOUSE_METHODS (point reads on an account, slot or signature, and sendTransaction) goes to the in-house node,
//     then helius, then quicknode
//   - every other call goes hosted only: helius, then quicknode, never the in-house node. That covers the full-account-set scans
//     (getProgramAccounts, getTokenLargestAccounts, getTokenAccountsByDelegate, getLargestAccounts, getSupply), getTokenAccountsByOwner
//     (user-driven here, and the in-house node on mainnet has no index) and any method not listed: unsure means hosted. A body that mixes
//     classes, or cannot be parsed, is hosted
//   - the next tier is tried on a timeout, a transport error, an HTTP status other than 200 (429 and 5xx included), a tier at its cap, or
//     a JSON-RPC -32005 ("node is unhealthy": a node that is behind). Any other JSON-RPC error, -32601 included, is the answer.
//     A send that fails at one tier and is sent to the next may reach the chain twice: harmless, the signature is the same
//   - with no hosted setting at all, a hosted-only call fails with one error naming the settings and makes no call
// Each upstream has a cap on calls per second and on calls in flight (per process; the deployment divides them across site copies).
// A call over one tier's cap goes to the next tier; when every tier is full the call is "busy".
// Errors and logs name the upstream ("inhouse", "helius", "quicknode"), never its URL: every error that leaves the server goes
// through scrubUrls().
// Every attempt at an upstream is reported to `record` (appMetrics.mjs recordUpstream for the app's router): upstream name,
// kind (read or send), the failure reason (null on success) and the latency in ms. Names only, never an address.
// This file has no Next.js imports, so the /rpc route can reuse it.
import { Connection } from "@solana/web3.js";
import { recordUpstream } from "./appMetrics.mjs";

export const INHOUSE = "inhouse";
export const HELIUS = "helius";
export const QUICKNODE = "quicknode";

/** Defaults for the settings below. Each can be overridden by an environment setting, read when a call is made. */
export const DEFAULTS = Object.freeze({
  timeoutMs: 5_000, // SOLANA_RPC_TIMEOUT_MS: per upstream attempt
  inHouseMaxPerSecond: 200, // SOLANA_RPC_INHOUSE_MAX_PER_SECOND
  inHouseMaxInFlight: 64, // SOLANA_RPC_INHOUSE_MAX_IN_FLIGHT
  heliusMaxPerSecond: 100, // SOLANA_RPC_HELIUS_MAX_PER_SECOND
  heliusMaxInFlight: 32, // SOLANA_RPC_HELIUS_MAX_IN_FLIGHT
  quicknodeMaxPerSecond: 100, // SOLANA_RPC_QUICKNODE_MAX_PER_SECOND (plan limit not known: start as Helius)
  quicknodeMaxInFlight: 32, // SOLANA_RPC_QUICKNODE_MAX_IN_FLIGHT
});

/** JSON-RPC error code a node returns when it is behind and not fit to answer reads. */
export const NODE_UNHEALTHY = -32005;
/** Raised text when a hosted-only call is asked for and no hosted endpoint is set. Names the settings, never a value. */
export const NO_HOSTED_UPSTREAM_MESSAGE = "Solana scan reads need the SOLANA_RPC_PAID (Helius) or SOLANA_RPC_QUICKNODE setting; they never go to the in-house node, and neither is set";
/** The WebSocket address given to every server Connection: ".invalid" never resolves, so nothing can be reached through it. */
export const NO_WS_ENDPOINT = "wss://subscriptions-disabled.invalid/";
export const NO_SUBSCRIPTIONS_MESSAGE = "Solana subscriptions are not available on the server: reads and sends go through the router";
const SUBSCRIBE_METHODS = ["onAccountChange", "onProgramAccountChange", "onLogs", "onSlotChange", "onSlotUpdate", "onSignature", "onSignatureWithOptions", "onRootChange"];
/** The methods that may go to our own node first: the registry's methodClasses.inHouseFirst (HTTP). Everything else is hosted only.
 *  getSignaturesForAddress is left out (the registry allows it for one address and a small limit; this app makes no such call). */
export const IN_HOUSE_METHODS = new Set([
  "getAccountInfo", "getMultipleAccounts", "getBalance",
  "getSlot", "getBlockHeight", "getHealth", "getVersion", "getGenesisHash", "getEpochInfo", "getMinimumBalanceForRentExemption", "getRecentPrioritizationFees",
  "getLatestBlockhash", "isBlockhashValid", "getSignatureStatuses", "sendTransaction",
  "getBlock", "getBlocks", "getTransaction", "getFirstAvailableBlock",
  "getTokenSupply", "getTokenAccountBalance",
  "simulateTransaction",
]);
/** A caller's kind for a call that must go hosted only whatever its method, e.g. a history read that walks signatures from a hosted tier (the in-house node keeps about a day). */
export const HOSTED_ONLY_KIND = Object.freeze({ send: false, inHouse: false, methods: Object.freeze([]) });
const SEND_METHOD = "sendTransaction";

const URL_PATTERN = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>`)\]}]+/gi;
const KEY_PATTERN = /(api[-_]?key|token)=[^&\s"'<>]+/gi;

/**
 * Removes every URL from a text, so an upstream address (and the key inside it) never reaches a log or a response.
 * Also removes the paid endpoints' own text, host name and key value if they appear without their "https://".
 * @param {unknown} text
 * @param {string[]} [extraSecrets] more literal strings to remove
 */
export function scrubUrls(text, extraSecrets = []) {
  let s = typeof text === "string" ? text : text instanceof Error ? text.message : String(text);
  const hidden = [...extraSecrets, ...hostedParts(process.env)];
  for (const part of hidden) {
    if (typeof part === "string" && part.length >= 4) s = s.split(part).join("[removed]");
  }
  return s.replace(URL_PATTERN, "[url]").replace(KEY_PATTERN, "$1=[removed]");
}

// The pieces of the paid endpoints that must not appear on their own: the whole text, the host, the key values, the last path part.
const hostedParts = (env) => [...secretsFrom(env.SOLANA_RPC_PAID), ...secretsFrom(env.SOLANA_RPC_QUICKNODE)];
function secretsFrom(paid) {
  if (!paid) return [];
  const out = [paid];
  try {
    const u = new URL(paid);
    out.push(u.host);
    for (const v of u.searchParams.values()) out.push(v);
    const last = u.pathname.split("/").filter(Boolean).pop();
    if (last) out.push(last);
  } catch { /* not a URL: the literal text is already in the list */ }
  return out;
}

/** The message of any thrown value with every URL removed. Use this for every error text that leaves the server. */
export function safeErrorMessage(e) {
  return scrubUrls(e instanceof Error ? e.message : e);
}

/** Raised when no upstream could answer. `code` is "busy" (every upstream was at its cap) or "unavailable". */
export class RpcRouteError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "RpcRouteError";
    this.code = code;
  }
}

/** A positive whole number from a setting, else the fallback. */
export function intFromEnv(env, name, fallback) {
  const n = Number(env[name]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

/** The settings in force right now. */
export function readLimits(env = process.env) {
  return {
    timeoutMs: intFromEnv(env, "SOLANA_RPC_TIMEOUT_MS", DEFAULTS.timeoutMs),
    [INHOUSE]: {
      perSecond: intFromEnv(env, "SOLANA_RPC_INHOUSE_MAX_PER_SECOND", DEFAULTS.inHouseMaxPerSecond),
      inFlight: intFromEnv(env, "SOLANA_RPC_INHOUSE_MAX_IN_FLIGHT", DEFAULTS.inHouseMaxInFlight),
    },
    [HELIUS]: {
      perSecond: intFromEnv(env, "SOLANA_RPC_HELIUS_MAX_PER_SECOND", DEFAULTS.heliusMaxPerSecond),
      inFlight: intFromEnv(env, "SOLANA_RPC_HELIUS_MAX_IN_FLIGHT", DEFAULTS.heliusMaxInFlight),
    },
    [QUICKNODE]: {
      perSecond: intFromEnv(env, "SOLANA_RPC_QUICKNODE_MAX_PER_SECOND", DEFAULTS.quicknodeMaxPerSecond),
      inFlight: intFromEnv(env, "SOLANA_RPC_QUICKNODE_MAX_IN_FLIGHT", DEFAULTS.quicknodeMaxInFlight),
    },
  };
}

/** The kind of a call from its method names: whether it is a send, whether our own node may serve it first. The one place this is decided,
 *  for a body the router parses (classify) and for a caller that already knows its method (the /rpc route). */
export function kindOf(methods) {
  return {
    // a send only when every call is sendTransaction: any read in the body makes the whole body a read
    send: methods.length > 0 && methods.every((m) => m === SEND_METHOD),
    // our own node first only when every call is a listed point read or send: one other method (or an unreadable body) makes the whole body hosted
    inHouse: methods.length > 0 && methods.every((m) => IN_HOUSE_METHODS.has(m)),
    methods,
  };
}

/** What a request body asks for: its methods, whether it is a send, whether our own node may serve it first. */
export function classify(bodyText) {
  let parsed;
  try { parsed = JSON.parse(bodyText); } catch { return kindOf([]); }
  const calls = Array.isArray(parsed) ? parsed : [parsed];
  return kindOf(calls.map((c) => (c && typeof c.method === "string" ? c.method : "")));
}

/** The upstream names to try, in order, for a request, given the hosted ones that are set (helius, then quicknode). An in-house call
 *  starts at the in-house node; any other call is hosted only (empty when no hosted endpoint is set). */
export function upstreamOrder({ inHouse }, hosted) {
  return inHouse ? [INHOUSE, ...hosted] : [...hosted];
}

/** The JSON-RPC error objects inside a parsed response (single or batch). */
function rpcErrors(parsed) {
  const items = Array.isArray(parsed) ? parsed : [parsed];
  return items.filter((r) => r && typeof r === "object" && r.error).map((r) => r.error);
}

// Every string inside a value, scrubbed; other leaves and the shape stay as they are.
function scrubDeep(v) {
  if (typeof v === "string") return scrubUrls(v);
  if (Array.isArray(v)) return v.map(scrubDeep);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrubDeep(x)]));
  return v;
}

// Rewrites error messages and error data inside a JSON-RPC response so a URL an upstream put there cannot pass through.
function scrubResponseText(text, parsed) {
  const errors = rpcErrors(parsed);
  if (errors.length === 0) return text;
  for (const err of errors) {
    if (typeof err.message === "string") err.message = scrubUrls(err.message);
    if (err.data !== undefined) err.data = scrubDeep(err.data);
  }
  return JSON.stringify(parsed);
}

/** Fresh call counters and log throttle for a router. */
export function newRouterState() {
  return { counters: new Map(), lastLogged: new Map() };
}

/**
 * Builds a router. Tests pass their own fetch, clock and environment; the app uses the default one below.
 * `state` holds the call counters and the log throttle. Routers that share one state share one cap per upstream.
 * `record(upstream, kind, reason, ms)` is told about every attempt (reason null on success, ms null when it never went out); tests leave it out.
 * @param {{ record?: (upstream: string, kind: "read"|"send", reason: string | null, ms: number | null) => void, fetch?: typeof fetch, now?: () => number, env?: Record<string, string|undefined>, log?: (line: string) => void, state?: { counters: Map<string, { starts: number[], inFlight: number }>, lastLogged: Map<string, number> } }} [opts]
 */
export function createRouter(opts = {}) {
  const doFetch = opts.fetch ?? ((...a) => globalThis.fetch(...a));
  const now = opts.now ?? Date.now;
  const envOf = () => opts.env ?? process.env;
  const log = opts.log ?? ((line) => console.warn(line));
  const record = (upstream, kind, reason, ms) => { try { opts.record?.(upstream, kind, reason, ms); } catch { /* a metrics fault never fails a call */ } };
  const scrub = (e) => scrubUrls(e instanceof Error ? e.message : e, hostedParts(envOf()));

  // Call counters per upstream address. The address is only a map key here: it never goes into a message.
  const state = opts.state ?? newRouterState();
  const counters = state.counters;
  const counterFor = (key) => {
    let c = counters.get(key);
    if (!c) counters.set(key, (c = { starts: [], inFlight: 0 }));
    return c;
  };
  // Takes a slot on an upstream, or says it is full.
  function acquire(key, name, limits) {
    const c = counterFor(key);
    const t = now();
    while (c.starts.length && c.starts[0] <= t - 1000) c.starts.shift();
    if (c.starts.length >= limits[name].perSecond || c.inFlight >= limits[name].inFlight) return null;
    c.starts.push(t);
    c.inFlight += 1;
    let released = false;
    return () => { if (!released) { released = true; c.inFlight -= 1; } };
  }

  // One log line per upstream and reason every 10 seconds, so an outage does not flood the log.
  const lastLogged = state.lastLogged;
  function logOnce(name, reason) {
    const key = `${name}|${reason}`;
    const t = now();
    if (t - (lastLogged.get(key) ?? -Infinity) < 10_000) return;
    lastLogged.set(key, t);
    log(`[solana-rpc] ${name}: ${reason}`);
  }

  /**
   * Sends one JSON-RPC body through the routing rules and returns the answering upstream's response text.
   * Throws an RpcRouteError when nobody could answer.
   * @param {string} inHouseUrl the chain entry's solanaRpc (our own node)
   * @param {string} bodyText the JSON-RPC request body
   * @param {{ signal?: AbortSignal, timeoutMs?: number, kind?: { send: boolean, inHouse: boolean, methods: string[] } }} [extra]
   *   timeoutMs: this call's timeout per upstream attempt, instead of SOLANA_RPC_TIMEOUT_MS (a getProgramAccounts that needs longer);
   *   kind: what classify(bodyText) would say, for a caller that has already read the body. Trusted only when it narrows the call
   *   (hosted only, not a send); a claim of "send" or "in-house" is checked against the body itself
   * @returns {Promise<{ text: string, upstream: string }>}
   */
  async function call(inHouseUrl, bodyText, extra = {}) {
    const env = envOf();
    const urlOf = { [INHOUSE]: inHouseUrl, [HELIUS]: env.SOLANA_RPC_PAID || "", [QUICKNODE]: env.SOLANA_RPC_QUICKNODE || "" };
    const limits = readLimits(env);
    const kind = extra.kind && !extra.kind.send && !extra.kind.inHouse ? extra.kind : classify(bodyText);
    const kindName = kind.send ? "send" : "read";
    const order = upstreamOrder(kind, [HELIUS, QUICKNODE].filter((n) => urlOf[n]));
    // A hosted-only call with no hosted endpoint set: one clear error, no call. It never goes to the in-house node.
    if (order.length === 0) throw new RpcRouteError("unavailable", NO_HOSTED_UPSTREAM_MESSAGE);
    const notes = []; // what happened at each upstream, for the final error
    let unhealthy = null; // a -32005 answer, kept in case every later upstream fails
    let wentOutAfter = false; // a request was handed to fetch after that answer: a send may have landed there
    let tried = 0;

    for (let i = 0; i < order.length; i++) {
      const name = order[i];
      const last = i === order.length - 1;
      const release = acquire(`${name}|${urlOf[name]}`, name, limits);
      if (!release) { notes.push(`${name} busy`); logOnce(name, "at its call limit"); record(name, kindName, "over_cap", null); continue; }
      tried += 1;
      const began = now();
      let wentOut = false; // false until the request is handed to fetch; a call that never went out has no latency
      let reason = "transport"; // why this attempt failed, if it throws; the places that know better set it first
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(new Error("timeout")), extra.timeoutMs ?? limits.timeoutMs);
      const onCallerAbort = () => ctl.abort(extra.signal?.reason);
      extra.signal?.addEventListener("abort", onCallerAbort, { once: true });
      try {
        if (extra.signal?.aborted) throw extra.signal.reason ?? new Error("aborted");
        wentOut = true;
        if (unhealthy) wentOutAfter = true;
        const res = await doFetch(urlOf[name], {
          method: "POST", headers: { "content-type": "application/json" }, body: bodyText, cache: "no-store", signal: ctl.signal,
        });
        if (res.status !== 200) { await res.text().catch(() => ""); reason = "http_status"; throw new Error(`HTTP ${res.status}`); }
        const text = await res.text();
        let parsed;
        try { parsed = JSON.parse(text); } catch { reason = "bad_response"; throw new Error("answer was not JSON"); }
        const errors = rpcErrors(parsed);
        const behind = errors.some((e) => e.code === NODE_UNHEALTHY);
        record(name, kindName, errors.length ? (behind ? "node_unhealthy" : "json_rpc_error") : null, Math.max(0, now() - began)); // clamped: a wall clock stepped back must not give a negative latency
        if (behind && !last) {
          unhealthy = { text: scrubResponseText(text, parsed), upstream: name };
          notes.push(`${name} unhealthy`);
          logOnce(name, "node unhealthy, trying the next upstream");
          continue;
        }
        return { text: scrubResponseText(text, parsed), upstream: name };
      } catch (e) {
        const why = ctl.signal.aborted && !extra.signal?.aborted ? "timeout" : scrub(e);
        if (!extra.signal?.aborted && ctl.signal.aborted) reason = "timeout";
        record(name, kindName, extra.signal?.aborted ? "aborted" : reason, wentOut ? Math.max(0, now() - began) : null);
        if (extra.signal?.aborted) throw e;
        notes.push(`${name} failed (${why})`);
        logOnce(name, `failed (${why})`);
      } finally {
        clearTimeout(timer);
        extra.signal?.removeEventListener("abort", onCallerAbort);
        release();
      }
    }
    // A send that a later tier may have taken is never answered with the earlier refusal: the browser would show "failed" for a swap that can still land.
    if (unhealthy && !(kind.send && wentOutAfter)) return unhealthy;
    if (tried === 0) throw new RpcRouteError("busy", `Solana RPC is busy: ${notes.join(", ")}`);
    throw new RpcRouteError("unavailable", `Solana RPC unavailable: ${notes.join(", ")}`);
  }

  /**
   * A fetch for web3.js (ConnectionConfig.fetch). The address web3.js passes is ignored: inHouseUrl is the in-house upstream.
   * @param {string} inHouseUrl
   */
  function routedFetch(inHouseUrl) {
    return async (_input, init = {}) => {
      const body = typeof init.body === "string" ? init.body : init.body == null ? "" : String(init.body);
      const { text } = await call(inHouseUrl, body, { signal: init.signal ?? undefined });
      return new Response(text, { status: 200, headers: { "content-type": "application/json" } });
    };
  }

  /** A web3.js Connection that goes through the routing rules. It cannot open a WebSocket to the in-house node: web3.js would otherwise derive
   *  wss://<in-house address> for subscriptions, so the endpoint is one that never resolves and every on* subscription throws. */
  function connection(inHouseUrl, commitment = "confirmed") {
    const c = new Connection(inHouseUrl, { commitment, fetch: routedFetch(inHouseUrl), wsEndpoint: NO_WS_ENDPOINT });
    for (const m of SUBSCRIBE_METHODS) c[m] = () => { throw new Error(NO_SUBSCRIPTIONS_MESSAGE); };
    return c;
  }

  return { call, routedFetch, connection };
}

// Next.js can bundle this file more than once in one process (boot hook and routes). The default router keeps its
// counters on globalThis so every copy shares one cap per upstream. Only the state is shared, not the router, so an
// `instanceof RpcRouteError` check in each bundle still matches that bundle's own class.
const STATE_KEY = Symbol.for("rome-dex.solana-rpc.state");
const defaultRouter = createRouter({ state: (globalThis[STATE_KEY] ??= newRouterState()), record: recordUpstream });

/** Sends one JSON-RPC body through the app's router. */
export const routedCall = defaultRouter.call;
/** A fetch for web3.js or plain JSON-RPC code that follows the routing rules. */
export const routedFetch = defaultRouter.routedFetch;
/** The one way server code makes a Solana Connection: reads and sends follow the routing rules. */
export const solanaConnection = defaultRouter.connection;
