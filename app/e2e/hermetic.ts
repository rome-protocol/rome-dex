/**
 * hermetic.ts — the stub suite never leaves this machine.
 *
 * The browser half: `guardContext` makes every request a page sends to a host that is not localhost fail the test that sent it (and names the URL), after
 * answering the one thing the pages legitimately ask a chain host (the EVM RPC: priority fee, gas balance) with fixed data. The server half is
 * scripts/offline-guard.mjs, preloaded into the dev server by `npm run dev:stub`. Both write what they refused to E2E_OUTSIDE_LOG; e2e/global-teardown.ts fails
 * the run on any line in it. Chromium itself is also launched unable to resolve any other host (playwright.config.ts), so a request that slips past still cannot go out.
 * A run against a real server (E2E_REUSE_SERVER=1, the @onchain specs) is not hermetic by nature, and none of this applies to it.
 */
import fs from "node:fs";
import path from "node:path";
import type { BrowserContext } from "@playwright/test";
import { evmRpcHandler, isRomeHost } from "./helpers";

export const HERMETIC = process.env.E2E_REUSE_SERVER !== "1";

/** Where both guards write what they refused (one JSON object per line); the config sets it so every worker and the server share one file. */
export const OUTSIDE_LOG = process.env.E2E_OUTSIDE_LOG ?? path.resolve(__dirname, "..", ".hermetic", "outside-requests.jsonl");

/** The Chromium switch that makes every host but this machine unresolvable. */
export const HOST_RESOLVER_RULE = "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1, EXCLUDE [::1]";

/** Whether a URL stays on this machine (localhost, a loopback address, *.localhost). */
export function isLocalUrl(raw: string | URL): boolean {
  let host: string;
  try { host = new URL(String(raw)).hostname; } catch { return false; }
  host = host.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127(\.\d{1,3}){3}$/.test(host);
}

/** A URL as it is reported: no query, no credentials. */
export const shown = (raw: string): string => { try { const u = new URL(raw); return `${u.protocol}//${u.host}${u.pathname}`; } catch { return raw; } };

export function recordOutside(entry: { side: "browser" | "server"; kind?: string; url: string; test?: string }): void {
  try {
    fs.mkdirSync(path.dirname(OUTSIDE_LOG), { recursive: true });
    fs.appendFileSync(OUTSIDE_LOG, JSON.stringify(entry) + "\n");
  } catch { /* the thrown error of the test still names the URL */ }
}

/** `outside`: the URLs refused (no query); `detail`: the same with the method and kind of each request, for the failure message. */
export interface ContextGuard { outside: string[]; detail: string[]; stop(): Promise<void> }

/** Installs the guard on a context. `record: false` keeps what it refuses out of the run's log (only hermetic-guard.spec.ts, which sends outside requests on purpose). Routes a spec adds later run first, so a spec's own mock of any URL (including the EVM RPC) always wins. */
export function guardContext(context: BrowserContext, label: string, opts: { record?: boolean } = {}): ContextGuard {
  let stopped = false;
  const guard: ContextGuard = {
    outside: [], detail: [],
    // The test body is over: nothing is counted from here on, and the routes come off without waiting for a handler that is still answering a request the page left in flight
    // (such a handler would otherwise fail with "Route is already handled" and the request fall through to the guard as if the page had just sent it).
    async stop() {
      stopped = true;
      await Promise.all(context.pages().map((p) => p.unrouteAll({ behavior: "ignoreErrors" }).catch(() => undefined)));
      await context.unrouteAll({ behavior: "ignoreErrors" }).catch(() => undefined);
    },
  };
  const note = (raw: string, how: string) => {
    if (stopped) return;
    const url = shown(raw);
    if (!guard.outside.includes(url)) guard.outside.push(url);
    if (!guard.detail.includes(`${how} ${url}`)) guard.detail.push(`${how} ${url}`);
    if (opts.record !== false) recordOutside({ side: "browser", kind: how, url, test: label });
  };
  // Lowest priority: a request to any host that is not this machine (and that no spec answered) is refused and counted.
  context.route((url) => (url.protocol === "http:" || url.protocol === "https:" || url.protocol === "ws:" || url.protocol === "wss:") && !isLocalUrl(url), (route) => {
    note(route.request().url(), `${route.request().method()} (${route.request().resourceType()})`);
    return route.abort("blockedbyclient");
  });
  // Next: the chains' EVM RPC answers fixed data (what mockEvmRpc gives by default), so the priority-fee and gas-balance reads of a page never go to a chain.
  context.route(isRomeHost, evmRpcHandler({ unknown: "error" }));
  // A request that went to the network on its own (a route that continued it) fails to resolve: counted as well.
  context.on("requestfailed", (req) => {
    if (!isLocalUrl(req.url()) && /^https?:/.test(req.url()) && /ERR_NAME_NOT_RESOLVED/.test(req.failure()?.errorText ?? "")) note(req.url(), `${req.method()} (failed to resolve)`);
  });
  return guard;
}
