// The outside-network guard of the stub e2e suite. `npm run dev:stub` starts the dev server with this file preloaded (NODE_OPTIONS --import), so
// in that mode (and only there) a server-side request to a host that is not this machine throws, and is written to E2E_OUTSIDE_LOG for the run's
// teardown to fail on. The deployed app never loads this file.
// Three things are covered: fetch, node:http/https requests and DNS lookups. A host named in STUBBED answers a fixed body (what the upstream says
// when it knows nothing); every other outside host is refused.
import fs from "node:fs";
import module from "node:module";
import http from "node:http";
import https from "node:https";
import dns from "node:dns";
import dnsPromises from "node:dns/promises";

/** Hosts the server may name in stub mode, each answered here with a fixed body instead of the network. */
export const STUBBED = {
  // Jupiter's verified token list (lib/server/jupiterList.mjs): it knows no mint, so every token is read from its own metadata.
  "lite-api.jup.ag": () => new Response("[]", { status: 200, headers: { "content-type": "application/json" } }),
  // The dev server's own "is this Next.js version stale" check (the dev overlay badge). An answer that is not ok is what it reads as "unknown", the same as an unreachable registry.
  "registry.npmjs.org": () => new Response("{}", { status: 503, headers: { "content-type": "application/json" } }),
};
// What a lookup of a STUBBED host answers: a public address (the logo guard refuses a private one). No request goes there: fetch is answered first.
const STUB_ADDRESS = "203.0.113.1";

export class OutsideRequestError extends Error {
  constructor(what) { super(`blocked outside request (stub e2e mode): ${what}`); this.name = "OutsideRequestError"; }
}

/** Whether a host is this machine: localhost, a loopback address, or a *.localhost name. */
export function isLocalHost(host) {
  const h = String(host ?? "").replace(/^\[|\]$/g, "").toLowerCase();
  return h === "" || h === "localhost" || h.endsWith(".localhost") || h === "::1" || h === "0.0.0.0" || /^127(\.\d{1,3}){3}$/.test(h);
}

/** The host and the address without query or credentials (a URL may carry a key; the log never does). */
function describe(url) {
  try { const u = new URL(url); return { host: u.hostname, shown: `${u.protocol}//${u.host}${u.pathname}` }; } catch { return { host: "", shown: String(url) }; }
}

/**
 * Installs the guard on the process. `log` gets one line per refused request; `file` (default E2E_OUTSIDE_LOG) one JSON line each.
 * Returns an undo function (tests only).
 */
export function installOfflineGuard({ file = process.env.E2E_OUTSIDE_LOG, log = (line) => console.error(line), stubs = STUBBED } = {}) {
  const refuse = (kind, shown) => {
    log(`[offline-guard] BLOCKED ${kind} ${shown}`);
    if (file) { try { fs.appendFileSync(file, JSON.stringify({ side: "server", kind, url: shown }) + "\n"); } catch { /* the log line above remains */ } }
    return new OutsideRequestError(`${kind} ${shown}`);
  };

  const realFetch = globalThis.fetch;
  globalThis.fetch = function guardedFetch(input, init) {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url;
    const { host, shown } = describe(raw);
    if (isLocalHost(host)) return realFetch.call(this, input, init);
    const stub = stubs[host.toLowerCase()];
    if (stub) return Promise.resolve(stub());
    return Promise.reject(refuse("fetch", shown));
  };

  const hostOfRequestArgs = (args) => {
    const [a, b] = args;
    if (typeof a === "string" || a instanceof URL) return { ...describe(String(a)), options: typeof b === "object" ? b : null };
    const o = a ?? {};
    const host = o.hostname ?? (typeof o.host === "string" ? o.host.replace(/:\d+$/, "") : "");
    return { host, shown: `${o.protocol ?? "http:"}//${host}${o.path ?? ""}`.replace(/\?.*$/, "") };
  };
  const wrapped = [];
  for (const mod of [http, https]) {
    for (const name of ["request", "get"]) {
      const real = mod[name];
      mod[name] = function guardedRequest(...args) {
        const { host, shown } = hostOfRequestArgs(args);
        if (!isLocalHost(host)) throw refuse(`${mod === https ? "https" : "http"}.${name}`, shown);
        return real.apply(this, args);
      };
      wrapped.push([mod, name, real]);
    }
  }

  const realLookup = dns.lookup;
  const realPromisesLookup = dnsPromises.lookup;
  dns.lookup = function guardedLookup(host, ...rest) {
    if (isLocalHost(host)) return realLookup.call(this, host, ...rest);
    const cb = rest[rest.length - 1];
    const opts = rest.length > 1 && typeof rest[0] === "object" ? rest[0] : {};
    const hit = stubs[String(host).toLowerCase()];
    const done = hit ? null : refuse("dns", String(host));
    queueMicrotask(() => (done ? cb(done) : opts.all ? cb(null, [{ address: STUB_ADDRESS, family: 4 }]) : cb(null, STUB_ADDRESS, 4)));
  };
  dnsPromises.lookup = async function guardedPromisesLookup(host, opts) {
    if (isLocalHost(host)) return realPromisesLookup.call(this, host, opts);
    if (stubs[String(host).toLowerCase()]) return opts?.all ? [{ address: STUB_ADDRESS, family: 4 }] : { address: STUB_ADDRESS, family: 4 };
    throw refuse("dns", String(host));
  };
  // A named ESM import (import { lookup } from "node:dns/promises") is a binding to the module's export snapshot, not to the property patched above:
  // sync the snapshots so those imports see the guarded functions too.
  module.syncBuiltinESMExports();

  return () => {
    globalThis.fetch = realFetch;
    for (const [mod, name, real] of wrapped) mod[name] = real;
    dns.lookup = realLookup;
    dnsPromises.lookup = realPromisesLookup;
    module.syncBuiltinESMExports();
  };
}

// Loaded as a preload (`node --import offline-guard.mjs`): installs itself. Imported by a test: nothing happens until it calls installOfflineGuard.
if (process.env.E2E_OFFLINE_GUARD === "1") installOfflineGuard();
