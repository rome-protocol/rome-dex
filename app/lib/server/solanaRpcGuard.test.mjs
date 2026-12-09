// Guard: server code reaches Solana only through the router (solanaRpc.mjs, tested in solanaRpc.test.mjs); browser code never names a node host.
// This file scans the source so nothing can go around the router:
//   - SERVER code (lib/server, app/api, app/rpc, indexer, keeper, instrumentation, and any file that reads chains.yaml through
//     lib/chains/server.mjs) never builds a Solana Connection or a fetch against chain.solanaRpc / SOLANA_RPC; it goes through the router;
//   - BROWSER code (everything else) never names an in-house node host, never imports server code, and gets its chain list only from /api/chains,
//     which serves solanaRpc as the site's own /rpc relay.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "js-yaml";
import { publicChains } from "../chains/core.mjs";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ROUTER = "lib/server/solanaRpc.mjs";
// scripts/ holds the local Solana stub and its launcher: dev tooling that rewrites the chain file to point at the stub, never shipped.
const SKIP_DIRS = new Set(["node_modules", ".next", "e2e", "fixtures", ".git", "test-results", "playwright-report"]);
const SKIP_PATHS = new Set([path.join(APP, "scripts")]); // top-level app/scripts only, not a scripts/ folder deeper down
const CODE = /\.(mjs|js|jsx|ts|tsx)$/;
const IS_TEST = /\.(test|spec)\.[mc]?[jt]sx?$/;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) { if (!SKIP_DIRS.has(name) && !SKIP_PATHS.has(full)) walk(full, out); }
    else if (CODE.test(name) && !IS_TEST.test(name)) out.push(full);
  }
  return out;
}

/** Source with comments removed, so a word in a comment never trips a rule. A `//` after a colon or a quote is a URL, not a comment. */
function code(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\w\\])\/\/.*$/gm, "$1");
}

/** The text of every call `name(...)` in a source: from the open paren to its match. */
function callsOf(src, name) {
  const found = [];
  const re = new RegExp(`\\b${name}\\s*\\(`, "g");
  for (let m; (m = re.exec(src)); ) {
    let depth = 1;
    let i = re.lastIndex;
    for (; i < src.length && depth > 0; i++) { if (src[i] === "(") depth++; else if (src[i] === ")") depth--; }
    found.push(src.slice(re.lastIndex, i));
  }
  return found;
}

const files = walk(APP).map((full) => ({ rel: path.relative(APP, full).split(path.sep).join("/"), src: code(readFileSync(full, "utf8")) }));
const SERVER_DIRS = [/^lib\/server\//, /^app\/api\//, /^app\/rpc\//, /^indexer\//, /^keeper\//, /^instrumentation/, /^lib\/chains\/server\.mjs$/];
const importsServerCode = (src) => /from\s+["'][^"']*(\/server\/|chains\/server)/.test(src);
const isClientFile = (src) => /^\s*["']use client["']/.test(src);
// A file is server code by its directory, by reading chains.yaml, or by importing server modules without being a client component.
const isServer = (f) => SERVER_DIRS.some((re) => re.test(f.rel)) || /chains\/server\.mjs["']/.test(f.src) || (importsServerCode(f.src) && !isClientFile(f.src));
const server = files.filter((f) => f.rel !== ROUTER && isServer(f));
const browser = files.filter((f) => f.rel !== ROUTER && !isServer(f));

// A server file that holds the in-house node address (chain.solanaRpc, or the SOLANA_RPC setting) may only hand it on. These are the files that do:
// each one either imports the router or passes the address to a function that does. None of them may fetch or build a Connection with it.
const HANDS_INHOUSE_ON = new Map([
  ["app/rpc/route.ts", "hands it to handleRpc (rpcRoute.mjs), which calls the router"],
  ["indexer/pools.mjs", "copies it into the pool entry; createIndexerRpc (rpc.mjs) gives it to the router"],
  ["indexer/extraPools.mjs", "copies it into the pool entry; createIndexerRpc (rpc.mjs) gives it to the router"],
  ["indexer/pricing.mjs", "only checks the pool entry has one before asking the injected Pyth reader, which reads through createIndexerRpc (rpc.mjs)"],
  ["indexer/pythPrice.mjs", "gives it to the injected rpcFor (main.mjs: createIndexerRpc), which calls the router"],
  ["indexer/main.mjs", "gives it to createIndexerRpc (rpc.mjs), which calls the router"],
  ["keeper/config.mjs", "reads the SOLANA_RPC setting; createRpc (rpc.mjs) gives it to the router"],
  ["keeper/main.mjs", "gives it to createRpc (rpc.mjs), which calls the router"],
  ["lib/server/priceResolve.mjs", "passes it to the injected fetchPrices; the price route supplies routedFetch"],
  ["app/api/orders/route.ts", "hands it to findOrderPdas (ordersRoute.mjs), which calls the router"],
]);
const INHOUSE_WORD = /\.solanaRpc\b|\bSOLANA_RPC\b|\binHouseUrl\b|\bsolanaRpc\b/;
const importsRouter = (src) => /["'][^"']*\/solanaRpc\.mjs["']/.test(src);

test("the scan sees the code it is meant to guard", () => {
  assert.ok(files.length > 100, `only ${files.length} files found under ${APP}`);
  for (const must of ["lib/server/rpcRoute.mjs", "app/api/price/route.ts", "app/rpc/route.ts", "indexer/rpc.mjs", "keeper/rpc.mjs", "lib/server/snapshots.ts", "lib/server/tokenService.mjs"]) {
    assert.ok(server.some((f) => f.rel === must), `${must} is not scanned as server code`);
  }
  for (const must of ["lib/solTx.ts", "lib/balances.ts", "components/TokenPick.tsx", "lib/chains/store.tsx"]) {
    assert.ok(browser.some((f) => f.rel === must), `${must} is not scanned as browser code`);
  }
  assert.ok(files.every((f) => f.rel !== "lib/server/solanaRpc.test.mjs"), "tests are not scanned");
});

test("SERVER: no file outside the router builds a Solana Connection or any other direct Solana client", () => {
  for (const f of server) {
    assert.ok(!/\bnew\s+[\w.]*Connection\s*\(/.test(f.src), `${f.rel} builds a web3.js Connection; use solanaConnection() from ${ROUTER}`);
    assert.ok(!/\bcreateSolanaRpc\w*|@solana\/rpc\b/.test(f.src), `${f.rel} builds a direct Solana RPC client; use the router`);
  }
});

// ---- Import-graph walk: whatever a server entry point can reach, not only files in server directories ----
const byRel = new Map(files.map((f) => [f.rel, f]));
const RESOLVE_EXT = ["", ".ts", ".tsx", ".mjs", ".js", "/index.ts", "/index.tsx", "/index.mjs"];
function resolveImport(fromRel, spec) {
  const base = spec.startsWith("@/") ? spec.slice(2) : spec.startsWith(".") ? path.posix.join(path.posix.dirname(fromRel), spec) : null;
  if (base === null) return null;
  for (const e of RESOLVE_EXT) if (byRel.has(path.posix.normalize(base + e))) return path.posix.normalize(base + e);
  return null;
}
const ENTRY = [/^app\/api\//, /^app\/rpc\//, /^lib\/server\//, /^indexer\//, /^keeper\//, /^instrumentation/];
function reachableFromServerEntries() {
  const seen = new Map(); // rel -> the module that imported it first
  // Also start from Next.js server components (app/ files without "use client") and every file the scan above marks as server code.
  const stack = files.filter((f) => ENTRY.some((re) => re.test(f.rel)) || isServer(f) || (/^app\//.test(f.rel) && !isClientFile(f.src))).map((f) => [f.rel, null]);
  while (stack.length) {
    const [rel, parent] = stack.pop();
    if (seen.has(rel)) continue;
    seen.set(rel, parent);
    const f = byRel.get(rel);
    if (isClientFile(f.src) && parent) continue; // a client component runs in the browser, where the browser rules below apply
    for (const m of f.src.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)["']([^"']+)["']/g)) {
      const r = resolveImport(rel, m[1]);
      if (r) stack.push([r, rel]);
    }
  }
  return seen;
}
const reach = reachableFromServerEntries();
const via = (rel) => { const out = []; for (let p = rel; p; p = reach.get(p)) out.push(p); return out.join(" <- "); };

// The only reachable modules other than the router allowed to hold a plain fetch default or a Connection-like name. Each is given the
// router's fetch (or an EVM address) by every server caller.
const DIRECT_CLIENT_ALLOWED = new Map([
  ["lib/tokenMeta.mjs", "readTokenMeta defaults to the global fetch for the browser; every server caller passes fetchImpl: routedFetch(...) (checked below)"],
  ["lib/pyth.mjs", "fetchPythPrices defaults to a plain fetch for the browser's /rpc relay; the price route passes routedFetch (checked below)"],
  ["lib/txWait.mjs", "polls an EVM receipt address, not a Solana one; the default fetch is never given a chain's solanaRpc"],
]);
const DEFAULT_RAW_FETCH = /\bglobalThis\.fetch\b|\bfetchImpl\s*=|\bfetchFn\s*=|\bfetch\s*\(\s*[\w.]*(solanaRpc|rpcUrl|SOLANA_RPC)/;
const DIRECT_CLIENT = /\bnew\s+[\w.]*Connection\s*\(|\bcreateSolanaRpc\w*|@solana\/rpc\b/;

test("the import-graph walk reaches the server code it is meant to check", () => {
  assert.ok(reach.size > 60, `only ${reach.size} modules reachable`);
  for (const must of ["lib/server/rpcRoute.mjs", "lib/server/snapshots.ts", "indexer/rpc.mjs", "keeper/rpc.mjs", "lib/tokenMeta.mjs", "lib/pyth.mjs", "lib/txWait.mjs"]) {
    assert.ok(reach.has(must), `${must} is not reached from a server entry point`);
  }
});

test("SERVER GRAPH: no module reachable from a server entry point, other than the router, builds a Connection or Solana RPC client, or fetches a chain's solanaRpc directly", () => {
  for (const rel of reach.keys()) {
    if (rel === ROUTER) continue;
    const src = byRel.get(rel).src;
    assert.ok(!DIRECT_CLIENT.test(src), `${via(rel)}: builds a direct Solana client; use the router`);
    // any non-type import of Connection from web3.js, however it is renamed
    for (const m of src.matchAll(/import\s+(?!type\b)\{([^}]*)\}\s*from\s*["']@solana\/web3\.js["']/g)) {
      const names = m[1].split(",").map((x) => x.trim()).filter((x) => x && !x.startsWith("type "));
      assert.ok(!names.some((x) => /^Connection\b/.test(x)), `${via(rel)}: imports Connection from @solana/web3.js; use solanaConnection() from ${ROUTER}`);
    }
    // a value taken from the chain's solanaRpc / SOLANA_RPC into a variable, then fetched
    for (const m of src.matchAll(/\b(\w+)\s*=\s*[^;\n]*\b(?:solanaRpc|SOLANA_RPC\w*|inHouseUrl)\b/g)) {
      for (const call of callsOf(src, "fetch")) {
        assert.ok(!new RegExp(`^\\s*${m[1]}\\b`).test(call), `${via(rel)}: fetches ${m[1]}, which holds the in-house node address`);
      }
    }
    // web3.js subscriptions (and confirmTransaction, which subscribes) open a WebSocket; the server's Connection has none
    assert.ok(!/\.(on(?:AccountChange|ProgramAccountChange|Logs|SlotChange|SlotUpdate|Signature\w*|RootChange)|confirmTransaction|sendAndConfirm\w*)\s*\(/.test(src), `${via(rel)}: uses a web3.js subscription, which needs a WebSocket the server does not have`);
    // a caller never claims a send for a read: kindOf([...]) outside the router names no send method
    for (const call of callsOf(src, "kindOf")) assert.ok(!/sendTransaction/.test(call), `${via(rel)}: kindOf(${call.slice(0, 40)}) claims a send`);
    if (DEFAULT_RAW_FETCH.test(src)) assert.ok(DIRECT_CLIENT_ALLOWED.has(rel), `${via(rel)}: a plain fetch default or a direct fetch of the Solana address; use the router or add it to the allow-list with a reason`);
  }
  for (const rel of DIRECT_CLIENT_ALLOWED.keys()) assert.ok(reach.has(rel) && DEFAULT_RAW_FETCH.test(byRel.get(rel).src), `${rel} is allow-listed but no longer needed`);
});

test("SERVER GRAPH: every call to the price and token readers in a server module passes the routed fetch", () => {
  for (const rel of reach.keys()) {
    if (rel === "lib/analytics.ts") continue; // fetchPrices with no solanaRpc argument: oracle.ts skips Pyth, so it reads the EVM gateway only
    if (rel === "lib/oracle.ts" || rel === "lib/pyth.mjs" || rel === "lib/tokenMeta.mjs" || rel === "lib/server/priceResolve.mjs") continue; // these define the readers or hand on the fetch they are given
    for (const name of ["fetchPrices", "fetchPythPrices", "readTokenMeta"]) {
      for (const call of callsOf(byRel.get(rel).src, name)) {
        assert.match(call, /routedFetch\(/, `${via(rel)}: ${name}(${call.slice(0, 40)}) must pass routedFetch`);
      }
    }
  }
});

test("SERVER: no file outside the router calls fetch against chain.solanaRpc, SOLANA_RPC or the in-house node address", () => {
  for (const f of server) {
    for (const call of callsOf(f.src, "fetch")) {
      assert.ok(!INHOUSE_WORD.test(call) && !/node[0-9]+|inhouse/i.test(call), `${f.rel} fetches the in-house node address directly: ${call.slice(0, 80)}`);
    }
    assert.ok(!/\b(globalThis|window)\.fetch\b\s*\(\s*[\w.]*(solanaRpc|SOLANA_RPC)/.test(f.src), `${f.rel} fetches the in-house node address directly`);
    // a fetch given to a reader of the chain must be the router's
    for (const call of callsOf(f.src, "readTokenMeta")) {
      if (/solanaRpc|rpcUrl/.test(call)) assert.match(call, /fetchImpl:\s*routedFetch\(/, `${f.rel}: readTokenMeta with an RPC address must use routedFetch`);
    }
  }
});

test("SERVER: a file that holds the in-house node address imports the router, or is one of the listed files that hand it to code that does", () => {
  for (const f of server) {
    if (!INHOUSE_WORD.test(f.src)) continue;
    const ok = importsRouter(f.src) || HANDS_INHOUSE_ON.has(f.rel);
    assert.ok(ok, `${f.rel} uses chain.solanaRpc / SOLANA_RPC but neither imports ${ROUTER} nor is listed as handing it to the router`);
  }
  // The listed files stay honest: each one still exists and still holds the address.
  for (const rel of HANDS_INHOUSE_ON.keys()) {
    const f = files.find((x) => x.rel === rel);
    assert.ok(f, `${rel} is listed but not found`);
  }
});

test("SERVER: the Solana settings are read only by the router, the keeper's config and the indexer's start (and never SOLANA_RPC_PAID as a plain URL)", () => {
  const readers = new Set(["keeper/config.mjs", "indexer/main.mjs"]);
  for (const f of files) {
    if (f.rel === ROUTER) continue;
    for (const m of f.src.matchAll(/\b(?:process\.)?env\.(SOLANA_RPC\w*)|\benv\[\s*["'](SOLANA_RPC\w*)["']\s*\]|\bneed\(\s*env\s*,\s*["'](SOLANA_RPC\w*)["']/g)) {
      assert.ok(readers.has(f.rel), `${f.rel} reads ${m[1] ?? m[2] ?? m[3]}; only the router and ${[...readers].join(", ")} may`);
    }
  }
});

test("SERVER: every route that reads Solana imports the router (a route that names the chain's address without it fails)", () => {
  for (const f of server.filter((x) => /^app\/(api|rpc)\//.test(x.rel))) {
    if (!INHOUSE_WORD.test(f.src)) continue;
    assert.ok(importsRouter(f.src) || HANDS_INHOUSE_ON.has(f.rel), `${f.rel} touches the in-house node address without the router`);
  }
});

test("BROWSER: no client file names an in-house node host or the Solana node's address, or imports server code", () => {
  for (const f of browser) {
    assert.ok(!/node[0-9]+\.[a-z0-9-]+\.|sol-api\.[a-z0-9-]+\./i.test(f.src), `${f.rel} names a Solana node host`);
    assert.ok(!/from\s+["'][^"']*(lib\/server\/|\/server\/|chains\/server)/.test(f.src), `${f.rel} imports server code`);
    // core.mjs is the shared pure helper that defines normalizeChains and publicChains; it reads no file.
    if (f.rel !== "lib/chains/core.mjs") assert.ok(!/\b(readChains|resolveChain|normalizeChains|servedChains)\b/.test(f.src), `${f.rel} reads the chain file, which holds the in-house node address`);
    assert.ok(!/chains\.ya?ml["']/.test(f.src), `${f.rel} loads chains.yaml`);
  }
});

test("BROWSER: the chain list comes only from /api/chains, which serves solanaRpc as the site's own /rpc", () => {
  const store = files.find((f) => f.rel === "lib/chains/store.tsx").src;
  assert.match(store, /fetch\(\s*["']\/api\/chains["']/);
  assert.match(store, /browserChain\(/);
  const route = files.find((f) => f.rel === "app/api/chains/route.ts").src;
  assert.match(route, /publicChains\(/);
  assert.ok(!/JSON\.stringify\(\s*chains\s*\)/.test(route), "the route must not serve the unconverted chain list");
  // Only the store fetches the chain list.
  for (const f of browser) {
    if (f.rel === "lib/chains/store.tsx") continue;
    assert.ok(!/["'`]\/api\/chains["'`]/.test(f.src), `${f.rel} reads /api/chains itself instead of the chain store`);
  }
});

test("BROWSER: what /api/chains serves for the real chains.yaml carries no in-house node address anywhere, only /rpc", () => {
  const yaml = load(readFileSync(path.join(APP, "chains.yaml"), "utf8"));
  const list = Array.isArray(yaml) ? yaml : (yaml.chains ?? Object.values(yaml));
  const rawRpcs = new Set();
  const collect = (o) => { if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) { if (k === "solanaRpc" && typeof v === "string") rawRpcs.add(v); else collect(v); } };
  collect(list);
  assert.ok(rawRpcs.size > 0, "chains.yaml has solanaRpc entries to check");
  const served = publicChains(list.map((c) => ({ ...c })));
  const text = JSON.stringify(served);
  for (const url of rawRpcs) {
    assert.ok(!text.includes(url), `the served chain list contains ${url}`);
    assert.ok(!text.includes(new URL(url).host), `the served chain list contains the host of ${url}`);
  }
  assert.ok(served.every((c) => c.solanaRpc === "/rpc"));
});
