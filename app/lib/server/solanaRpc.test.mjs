import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  createRouter, newRouterState, classify, kindOf, upstreamOrder, IN_HOUSE_METHODS, readLimits, scrubUrls, safeErrorMessage, RpcRouteError, DEFAULTS, NO_HOSTED_UPSTREAM_MESSAGE, NO_WS_ENDPOINT,
} from "./solanaRpc.mjs";

const INHOUSE_URL = "https://inhouse.example/";
// Keys made up at run time: nothing credential-shaped sits in the source.
const PAID_KEY = `k${randomBytes(6).toString("hex")}`;
const QUICK_KEY = `q${randomBytes(6).toString("hex")}`;
const PAID_URL = "https://paid.example/?api-key=" + PAID_KEY;
const QUICK_URL = "https://quick.example/path/" + QUICK_KEY;
const body = (method, params = []) => JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
const ok = (result) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
const rpcError = (code, message = "failed") => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code, message } }), { status: 200 });

// A fake network: `handlers` maps a host to a function(callIndex, init) returning a Response (or throwing).
function harness(handlers, env = {}) {
  const calls = [];
  const logs = [];
  const fakeFetch = async (url, init) => {
    const host = new URL(url).host;
    calls.push(host);
    return handlers[host](calls.filter((h) => h === host).length, init);
  };
  const clock = { t: 1_000_000 };
  const router = createRouter({ fetch: fakeFetch, now: () => clock.t, env: { SOLANA_RPC_PAID: PAID_URL, SOLANA_RPC_QUICKNODE: QUICK_URL, ...env }, log: (l) => logs.push(l) });
  return { router, calls, logs, clock };
}
const answer = (result) => () => ok(result);

const INHOUSE = "inhouse.example", PAID = "paid.example", QUICK = "quick.example";
const down = () => { throw new TypeError("fetch failed"); };
const hang = (_n, init) => new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(init.signal.reason)));
const mustNotCall = (what) => () => { throw new Error(`${what} must never be called`); };

// The HTTP methods that may go to the in-house node first (getSignaturesForAddress is left out: it is allowed only for one address and a
// small limit, and this app makes no such call).
const REGISTRY_IN_HOUSE = [
  "getAccountInfo", "getMultipleAccounts", "getBalance", "getSlot", "getBlockHeight", "getHealth", "getVersion", "getGenesisHash", "getEpochInfo",
  "getMinimumBalanceForRentExemption", "getRecentPrioritizationFees", "getLatestBlockhash", "isBlockhashValid", "getSignatureStatuses", "sendTransaction",
  "getBlock", "getBlocks", "getTransaction", "getFirstAvailableBlock", "getTokenSupply", "getTokenAccountBalance", "simulateTransaction",
];
// Hosted only: the five full-scan methods the registry says are never in-house, getTokenAccountsByOwner (user-driven here), the Helius-only APIs,
// getSignaturesForAddress, and a method nobody has classified ("unsure means hosted").
const HOSTED_METHODS = [
  "getProgramAccounts", "getTokenLargestAccounts", "getTokenAccountsByDelegate", "getLargestAccounts", "getSupply",
  "getTokenAccountsByOwner", "getParsedTokenAccountsByOwner", "getAsset", "getProgramAccountsV2", "getSignaturesForAddress", "getBlockTime", "somethingNew",
];

test("classify: only sendTransaction is a send; a listed point read or a send may go in-house first; a scan may not", () => {
  assert.deepEqual(classify(body("sendTransaction")), { send: true, inHouse: true, methods: ["sendTransaction"] });
  assert.deepEqual(classify(body("getBalance")), { send: false, inHouse: true, methods: ["getBalance"] });
  assert.equal(classify(body("simulateTransaction")).send, false);
  assert.equal(classify(body("getProgramAccounts")).inHouse, false);
  assert.equal(classify(body("getTokenAccountsByOwner")).inHouse, false);
  assert.equal(classify("not json").inHouse, false);
  assert.equal(classify("not json").send, false);
});

test("the in-house list is the registry's inHouseFirst list, and none of the scan methods is on it", () => {
  assert.deepEqual([...IN_HOUSE_METHODS].sort(), [...REGISTRY_IN_HOUSE].sort());
  for (const m of HOSTED_METHODS) assert.ok(!IN_HOUSE_METHODS.has(m), m);
});

test("a body is in-house first only when every call in it is; a body with a scan or an unreadable body is hosted", () => {
  const mixed = JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "getBalance" }, { jsonrpc: "2.0", id: 2, method: "getProgramAccounts" }]);
  assert.equal(classify(mixed).inHouse, false);
  const twoReads = JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "getBalance" }, { jsonrpc: "2.0", id: 2, method: "getAccountInfo" }]);
  assert.equal(classify(twoReads).inHouse, true);
  const sendAndRead = JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "sendTransaction" }, { jsonrpc: "2.0", id: 2, method: "getBalance" }]);
  assert.deepEqual([classify(sendAndRead).send, classify(sendAndRead).inHouse], [false, true]);
  assert.equal(classify("{").inHouse, false);
  assert.equal(kindOf([]).inHouse, false);
  assert.equal(kindOf(["sendTransaction", "sendTransaction"]).send, true);
});

test("upstreamOrder: in-house first is the in-house node then the hosted tiers that are set; anything else is the hosted tiers alone (none: empty)", () => {
  assert.deepEqual(upstreamOrder({ inHouse: true }, ["helius", "quicknode"]), ["inhouse", "helius", "quicknode"]);
  assert.deepEqual(upstreamOrder({ inHouse: true }, ["helius"]), ["inhouse", "helius"]);
  assert.deepEqual(upstreamOrder({ inHouse: true }, []), ["inhouse"]);
  assert.deepEqual(upstreamOrder({ inHouse: false }, ["helius", "quicknode"]), ["helius", "quicknode"]);
  assert.deepEqual(upstreamOrder({ inHouse: false }, []), []);
});

test("a point read and a send go to the in-house node and stop there", async () => {
  for (const m of REGISTRY_IN_HOUSE) {
    const h = harness({ [INHOUSE]: answer("n"), [PAID]: mustNotCall("helius"), [QUICK]: mustNotCall("quicknode") });
    const r = await h.router.call(INHOUSE_URL, body(m));
    assert.equal(r.upstream, "inhouse", m);
    assert.deepEqual(h.calls, [INHOUSE], m);
  }
});

test("a scan, getTokenAccountsByOwner and an unlisted method go to helius and stop there; the in-house node is never called", async () => {
  for (const m of HOSTED_METHODS) {
    const h = harness({ [INHOUSE]: mustNotCall("inhouse"), [PAID]: answer("p"), [QUICK]: mustNotCall("quicknode") });
    assert.equal((await h.router.call(INHOUSE_URL, body(m))).upstream, "helius", m);
    assert.deepEqual(h.calls, [PAID], m);
  }
});

test("a point read falls to helius, then quicknode, on a transport error, a 429, a 5xx, a non-JSON answer and a timeout", async () => {
  const failures = {
    transport: down,
    tooMany: () => new Response("slow down", { status: 429 }),
    server: () => new Response("boom", { status: 503 }),
    notJson: () => new Response("<html>", { status: 200 }),
  };
  for (const [name, failing] of Object.entries(failures)) {
    const one = harness({ [INHOUSE]: failing, [PAID]: answer("p"), [QUICK]: mustNotCall("quicknode") });
    assert.equal((await one.router.call(INHOUSE_URL, body("getBalance"))).upstream, "helius", name);
    assert.deepEqual(one.calls, [INHOUSE, PAID], name);
    const two = harness({ [INHOUSE]: failing, [PAID]: failing, [QUICK]: answer("q") });
    assert.equal((await two.router.call(INHOUSE_URL, body("getBalance"))).upstream, "quicknode", name);
    assert.deepEqual(two.calls, [INHOUSE, PAID, QUICK], name);
  }
  const slow = harness({ [INHOUSE]: hang, [PAID]: answer("p") }, { SOLANA_RPC_TIMEOUT_MS: "20" });
  assert.equal((await slow.router.call(INHOUSE_URL, body("getBalance"))).upstream, "helius");
  assert.deepEqual(slow.calls, [INHOUSE, PAID]);
});

test("a send falls back the same way, the in-house node then helius then quicknode", async () => {
  const h = harness({ [INHOUSE]: down, [PAID]: () => new Response("no", { status: 502 }), [QUICK]: answer("sig") });
  assert.equal((await h.router.call(INHOUSE_URL, body("sendTransaction"))).upstream, "quicknode");
  assert.deepEqual(h.calls, [INHOUSE, PAID, QUICK]);
});

test("a scan falls from helius to quicknode and never to the in-house node, whatever happens at the hosted tiers", async () => {
  for (const method of HOSTED_METHODS) {
    const h = harness({ [INHOUSE]: mustNotCall("inhouse"), [PAID]: down, [QUICK]: answer("q") });
    assert.equal((await h.router.call(INHOUSE_URL, body(method))).upstream, "quicknode", method);
    const both = harness({ [INHOUSE]: mustNotCall("inhouse"), [PAID]: down, [QUICK]: () => new Response("x", { status: 500 }) });
    await assert.rejects(both.router.call(INHOUSE_URL, body(method)), (e) => e instanceof RpcRouteError && e.code === "unavailable", method);
    assert.deepEqual(both.calls, [PAID, QUICK], method);
  }
});

test("a JSON-RPC error answer is the answer, not a reason to try the next tier: -32601 included, on the in-house node and on a hosted tier", async () => {
  for (const [code, message] of [[-32601, "Method not found"], [-32602, "Invalid param"], [-32002, "Blockhash not found"]]) {
    const n = harness({ [INHOUSE]: () => rpcError(code, message), [PAID]: mustNotCall("helius") });
    const r = await n.router.call(INHOUSE_URL, body("sendTransaction"));
    assert.equal(r.upstream, "inhouse");
    assert.equal(JSON.parse(r.text).error.code, code);
    assert.deepEqual(n.calls, [INHOUSE]);
    const hst = harness({ [PAID]: () => rpcError(code, message), [QUICK]: mustNotCall("quicknode") });
    assert.equal(JSON.parse((await hst.router.call(INHOUSE_URL, body("getProgramAccounts"))).text).error.code, code);
    assert.deepEqual(hst.calls, [PAID]);
  }
});

test("-32005 (a node that is behind) goes to the next tier; on the last tier it is the answer, and it is kept if the later tiers fail", async () => {
  const h = harness({ [INHOUSE]: () => rpcError(-32005, "Node is unhealthy"), [PAID]: answer("p") });
  assert.equal((await h.router.call(INHOUSE_URL, body("getBalance"))).upstream, "helius");
  assert.deepEqual(h.calls, [INHOUSE, PAID]);

  const all = harness({ [INHOUSE]: () => rpcError(-32005, "n"), [PAID]: () => rpcError(-32005, "p"), [QUICK]: () => rpcError(-32005, "q") });
  const last = await all.router.call(INHOUSE_URL, body("getBalance"));
  assert.equal(last.upstream, "quicknode");
  assert.equal(JSON.parse(last.text).error.code, -32005);

  const lost = harness({ [INHOUSE]: () => rpcError(-32005, "behind"), [PAID]: down, [QUICK]: down });
  const kept = await lost.router.call(INHOUSE_URL, body("getBalance"));
  assert.equal(kept.upstream, "inhouse");
  assert.equal(JSON.parse(kept.text).error.message, "behind");
});

test("a send refused by the in-house node (-32005) whose later tiers then fail is unavailable, never the refusal (the bytes may have gone out)", async () => {
  const lost = harness({ [INHOUSE]: () => rpcError(-32005, "behind"), [PAID]: down, [QUICK]: down });
  await assert.rejects(lost.router.call(INHOUSE_URL, body("sendTransaction")), (e) => e instanceof RpcRouteError && e.code === "unavailable");
  assert.deepEqual(lost.calls, [INHOUSE, PAID, QUICK]);

  const noQuick = harness({ [INHOUSE]: () => rpcError(-32005, "behind"), [PAID]: down }, { SOLANA_RPC_QUICKNODE: "" });
  await assert.rejects(noQuick.router.call(INHOUSE_URL, body("sendTransaction")), (e) => e instanceof RpcRouteError && e.code === "unavailable");

  // Nothing else went out (the later tiers are at their cap): the in-house node's refusal is the answer.
  const capped = harness({ [INHOUSE]: () => rpcError(-32005, "behind"), [PAID]: answer("p") }, { SOLANA_RPC_HELIUS_MAX_PER_SECOND: "1", SOLANA_RPC_QUICKNODE: "" });
  await capped.router.call(INHOUSE_URL, body("sendTransaction")); // the in-house node refuses, helius takes its only slot
  const r = await capped.router.call(INHOUSE_URL, body("sendTransaction"));
  assert.equal(JSON.parse(r.text).error.code, -32005);
});

test("with no hosted setting a point read and a send go to the in-house node alone; a scan fails with one error naming the settings and makes no call", async () => {
  const h = harness({ [INHOUSE]: answer("n") }, { SOLANA_RPC_PAID: "", SOLANA_RPC_QUICKNODE: "" });
  assert.equal((await h.router.call(INHOUSE_URL, body("sendTransaction"))).upstream, "inhouse");
  assert.equal((await h.router.call(INHOUSE_URL, body("getBalance"))).upstream, "inhouse");
  h.calls.length = 0;
  for (const m of HOSTED_METHODS) {
    await assert.rejects(h.router.call(INHOUSE_URL, body(m)), (e) => e instanceof RpcRouteError && e.code === "unavailable" && e.message === NO_HOSTED_UPSTREAM_MESSAGE && /SOLANA_RPC_PAID/.test(e.message) && /SOLANA_RPC_QUICKNODE/.test(e.message), m);
  }
  assert.deepEqual(h.calls, []);
});

test("quicknode alone is enough for a scan; helius alone likewise", async () => {
  const q = harness({ [INHOUSE]: mustNotCall("inhouse"), [QUICK]: answer("q") }, { SOLANA_RPC_PAID: "" });
  assert.equal((await q.router.call(INHOUSE_URL, body("getProgramAccounts"))).upstream, "quicknode");
  const p = harness({ [INHOUSE]: mustNotCall("inhouse"), [PAID]: answer("p") }, { SOLANA_RPC_QUICKNODE: "" });
  assert.equal((await p.router.call(INHOUSE_URL, body("getProgramAccounts"))).upstream, "helius");
});

test("the hosted settings are read when the call is made", async () => {
  const live = { SOLANA_RPC_PAID: "", SOLANA_RPC_QUICKNODE: "" };
  const calls = [];
  const router = createRouter({ env: live, fetch: async (u) => { calls.push(new URL(u).host); return ok(1); }, log: () => {} });
  await router.call(INHOUSE_URL, body("getBalance"));
  await assert.rejects(router.call(INHOUSE_URL, body("getProgramAccounts")), /SOLANA_RPC_PAID/);
  live.SOLANA_RPC_PAID = PAID_URL;
  await router.call(INHOUSE_URL, body("getProgramAccounts"));
  live.SOLANA_RPC_QUICKNODE = QUICK_URL;
  live.SOLANA_RPC_PAID = "";
  await router.call(INHOUSE_URL, body("getProgramAccounts"));
  assert.deepEqual(calls, [INHOUSE, PAID, QUICK]);
});

test("a caller's kind that claims a send or in-house for a scan is checked against the body and still goes hosted only", async () => {
  for (const claim of [kindOf(["sendTransaction"]), kindOf(["getBalance"]), { send: true, inHouse: true, methods: [] }]) {
    for (const method of ["getProgramAccounts", "getTokenAccountsByOwner"]) {
      const h = harness({ [INHOUSE]: mustNotCall("inhouse"), [PAID]: down, [QUICK]: answer("q") });
      assert.equal((await h.router.call(INHOUSE_URL, body(method), { kind: claim })).upstream, "quicknode", method);
    }
  }
  // a caller may narrow: a point read it labels hosted-only stays off the in-house node
  const n = harness({ [INHOUSE]: mustNotCall("inhouse"), [PAID]: answer("p") });
  assert.equal((await n.router.call(INHOUSE_URL, body("getBalance"), { kind: kindOf(["getProgramAccounts"]) })).upstream, "helius");
});

test("a failed point read names every tier tried, never a URL or a key", async () => {
  const h = harness({
    [INHOUSE]: () => { throw new TypeError(`fetch failed for ${INHOUSE_URL}`); },
    [PAID]: () => { throw new TypeError(`connect ECONNREFUSED paid.example for ${PAID_URL}`); },
    [QUICK]: () => { throw new TypeError(`getaddrinfo ENOTFOUND quick.example ${QUICK_URL} ${QUICK_KEY}`); },
  });
  await assert.rejects(h.router.call(INHOUSE_URL, body("sendTransaction")), (e) => {
    assert.ok(e instanceof RpcRouteError && e.code === "unavailable");
    for (const name of ["inhouse", "helius", "quicknode"]) assert.match(e.message, new RegExp(name));
    for (const bad of [PAID_KEY, QUICK_KEY, "paid.example", "quick.example", "https://", "api-key"]) assert.ok(!e.message.includes(bad), bad);
    return true;
  });
  const everything = JSON.stringify(h.logs);
  for (const bad of [PAID_KEY, QUICK_KEY, "paid.example", "quick.example", "https://", "api-key"]) assert.ok(!everything.includes(bad), `log has ${bad}`);
});

test("a failed scan names the hosted tiers and never the in-house node", async () => {
  const h = harness({ [INHOUSE]: mustNotCall("inhouse"), [PAID]: down, [QUICK]: down });
  await assert.rejects(h.router.call(INHOUSE_URL, body("getProgramAccounts")), (e) => {
    assert.match(e.message, /helius/);
    assert.match(e.message, /quicknode/);
    assert.ok(!/inhouse/i.test(e.message), "the in-house tier was never tried");
    return true;
  });
});

test("a URL inside an upstream's own JSON-RPC error text is removed", async () => {
  const h = harness({ [PAID]: () => rpcError(-32602, `bad request to ${PAID_URL} and ${QUICK_URL}`) });
  const r = await h.router.call(INHOUSE_URL, body("getProgramAccounts"));
  assert.ok(!r.text.includes(PAID_KEY) && !r.text.includes(QUICK_KEY) && !r.text.includes("https://"));
});

test("calls per second: the in-house node at its cap sends the call to helius, helius at its cap to quicknode, and the window moves on", async () => {
  const h = harness({ [INHOUSE]: answer("n"), [PAID]: answer("p"), [QUICK]: answer("q") }, { SOLANA_RPC_INHOUSE_MAX_PER_SECOND: "1", SOLANA_RPC_HELIUS_MAX_PER_SECOND: "1" });
  const tiers = [];
  for (let i = 0; i < 4; i++) {
    try { tiers.push((await h.router.call(INHOUSE_URL, body("getBalance"))).upstream); } catch (e) { tiers.push(e.code); }
  }
  assert.deepEqual(tiers, ["inhouse", "helius", "quicknode", "quicknode"]);
  h.clock.t += 1001; // the window moves on
  assert.equal((await h.router.call(INHOUSE_URL, body("getBalance"))).upstream, "inhouse");
});

test("a scan over helius's cap goes to quicknode; with both full it is busy and the in-house node is not tried", async () => {
  const h = harness({ [INHOUSE]: mustNotCall("inhouse"), [PAID]: answer("p"), [QUICK]: answer("q") }, { SOLANA_RPC_HELIUS_MAX_PER_SECOND: "1", SOLANA_RPC_QUICKNODE_MAX_PER_SECOND: "1" });
  assert.equal((await h.router.call(INHOUSE_URL, body("getProgramAccounts"))).upstream, "helius");
  assert.equal((await h.router.call(INHOUSE_URL, body("getProgramAccounts"))).upstream, "quicknode");
  await assert.rejects(h.router.call(INHOUSE_URL, body("getProgramAccounts")), (e) => e instanceof RpcRouteError && e.code === "busy" && /busy/.test(e.message));
  assert.deepEqual(h.calls, [PAID, QUICK]);
});

test("a call that finds every cap full fails as busy and makes no call", async () => {
  const h = harness(
    { [INHOUSE]: answer("n"), [PAID]: answer("p"), [QUICK]: answer("q") },
    { SOLANA_RPC_INHOUSE_MAX_PER_SECOND: "1", SOLANA_RPC_HELIUS_MAX_PER_SECOND: "1", SOLANA_RPC_QUICKNODE_MAX_PER_SECOND: "1" },
  );
  for (let i = 0; i < 3; i++) await h.router.call(INHOUSE_URL, body("sendTransaction"));
  const before = h.calls.length;
  await assert.rejects(h.router.call(INHOUSE_URL, body("sendTransaction")), (e) => e instanceof RpcRouteError && e.code === "busy");
  assert.equal(h.calls.length, before);
});

test("calls in flight: the cap counts running calls, sends the next to the next tier and frees the slot when one finishes", async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const h = harness(
    { [INHOUSE]: async () => { await gate; return ok("n"); }, [PAID]: answer("p") },
    { SOLANA_RPC_INHOUSE_MAX_IN_FLIGHT: "1" },
  );
  const first = h.router.call(INHOUSE_URL, body("getBalance")); // holds the only the in-house node slot
  assert.equal((await h.router.call(INHOUSE_URL, body("getBalance"))).upstream, "helius");
  release();
  assert.equal((await first).upstream, "inhouse");
  assert.equal((await h.router.call(INHOUSE_URL, body("getBalance"))).upstream, "inhouse");
});

test("the default limits and the settings that override them", () => {
  assert.equal(readLimits({}).timeoutMs, 5000);
  assert.equal(readLimits({}).inhouse.perSecond, DEFAULTS.inHouseMaxPerSecond);
  assert.equal(readLimits({}).quicknode.perSecond, DEFAULTS.quicknodeMaxPerSecond);
  const l = readLimits({ SOLANA_RPC_TIMEOUT_MS: "250", SOLANA_RPC_HELIUS_MAX_IN_FLIGHT: "3", SOLANA_RPC_QUICKNODE_MAX_PER_SECOND: "7", SOLANA_RPC_INHOUSE_MAX_PER_SECOND: "nonsense" });
  assert.equal(l.timeoutMs, 250);
  assert.equal(l.helius.inFlight, 3);
  assert.equal(l.quicknode.perSecond, 7);
  assert.equal(l.inhouse.perSecond, DEFAULTS.inHouseMaxPerSecond);
});

test("scrubUrls removes URLs, both paid endpoints' hosts and keys, and key=value pairs", () => {
  const saved = [process.env.SOLANA_RPC_PAID, process.env.SOLANA_RPC_QUICKNODE];
  process.env.SOLANA_RPC_PAID = PAID_URL;
  process.env.SOLANA_RPC_QUICKNODE = QUICK_URL;
  try {
    const dirty = `failed https://mainnet.example/path?x=1 then getaddrinfo ENOTFOUND paid.example with ${PAID_KEY} and api-key=${PAID_KEY} and wss://a.b/c and quick.example ${QUICK_KEY}`;
    const clean = scrubUrls(dirty);
    for (const bad of ["https://", "wss://", "paid.example", "quick.example", PAID_KEY, QUICK_KEY, "mainnet.example"]) assert.ok(!clean.includes(bad), `${bad} left in: ${clean}`);
    assert.equal(safeErrorMessage(new Error(`x ${PAID_URL} ${QUICK_URL}`)).includes(PAID_KEY), false);
    assert.equal(safeErrorMessage("plain text"), "plain text");
  } finally {
    for (const [name, v] of [["SOLANA_RPC_PAID", saved[0]], ["SOLANA_RPC_QUICKNODE", saved[1]]]) { if (v === undefined) delete process.env[name]; else process.env[name] = v; }
  }
});

test("connection(): web3.js point reads and sends go to the in-house node; a scan goes hosted", async () => {
  const hosts = [];
  const router = createRouter({
    env: { SOLANA_RPC_PAID: PAID_URL },
    log: () => {},
    fetch: async (url, init) => {
      const { method, id } = JSON.parse(init.body);
      hosts.push(`${new URL(url).host} ${method}`);
      const reply = (result) => new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), { status: 200 });
      if (method === "getBalance") return reply({ context: { slot: 1 }, value: 42 });
      if (method === "getAccountInfo") return reply({ context: { slot: 1 }, value: null });
      if (method === "getProgramAccounts") return reply([]);
      if (method === "sendTransaction") return reply("5".repeat(88));
      throw new Error(`unexpected ${method}`);
    },
  });
  const c = router.connection(INHOUSE_URL, "confirmed");
  const { PublicKey } = await import("@solana/web3.js");
  const key = new PublicKey("11111111111111111111111111111111");
  assert.equal(await c.getBalance(key), 42);
  assert.equal(await c.getAccountInfo(key), null);
  await c.getProgramAccounts(key);
  await c.sendRawTransaction(new Uint8Array(10));
  assert.deepEqual(hosts, ["inhouse.example getBalance", "inhouse.example getAccountInfo", "paid.example getProgramAccounts", "inhouse.example sendTransaction"]);
  // With no hosted setting the same Connection still reads from the in-house node, and a scan fails with the clear error and sends nothing.
  const bare = createRouter({ env: { SOLANA_RPC_PAID: "" }, log: () => {}, fetch: async (u, init) => { if (new URL(u).host !== "inhouse.example") throw new Error("must not be called"); return new Response(JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(init.body).id, result: { context: { slot: 1 }, value: 7 } }), { status: 200 }); } });
  assert.equal(await bare.connection(INHOUSE_URL).getBalance(key), 7);
  await assert.rejects(bare.connection(INHOUSE_URL).getProgramAccounts(key), /SOLANA_RPC_PAID/);
});

test("routers that share one state share one cap per upstream; routers with their own state do not", async () => {
  const mk = (state) => createRouter({
    fetch: async () => { await new Promise((r) => setTimeout(r, 20)); return ok("x"); },
    env: { SOLANA_RPC_PAID: PAID_URL, SOLANA_RPC_HELIUS_MAX_IN_FLIGHT: "1" },
    state,
  });
  const shared = newRouterState();
  const a = mk(shared), b = mk(shared);
  // One scan in flight on router a fills helius for router b too (no other hosted tier is set).
  const first = a.call(INHOUSE_URL, body("getProgramAccounts"));
  await assert.rejects(b.call(INHOUSE_URL, body("getProgramAccounts")), (e) => e instanceof RpcRouteError && e.code === "busy");
  await first;
  // Separate state: no shared cap.
  const c = mk(newRouterState()), d = mk(newRouterState());
  const r = await Promise.all([c.call(INHOUSE_URL, body("getProgramAccounts")), d.call(INHOUSE_URL, body("getProgramAccounts"))]);
  assert.equal(r.length, 2);
});

// Metrics: the router tells `record` about every attempt.
function recorded(handlers, env = {}) {
  const events = [];
  const clock = { t: 1_000_000 };
  const fakeFetch = async (url, init) => { clock.t += 7; return handlers[new URL(url).host](init); };
  const router = createRouter({ fetch: fakeFetch, now: () => clock.t, env: { SOLANA_RPC_PAID: PAID_URL, SOLANA_RPC_QUICKNODE: QUICK_URL, ...env }, log: () => {}, record: (...e) => events.push(e) });
  return { router, events };
}

test("metrics: a point read answered by the in-house node is one successful attempt with its latency; a scan by helius likewise", async () => {
  const h = recorded({ [INHOUSE]: answer("n"), [PAID]: answer("p") });
  await h.router.call(INHOUSE_URL, body("getBalance"));
  await h.router.call(INHOUSE_URL, body("getProgramAccounts"));
  assert.deepEqual(h.events, [["inhouse", "read", null, 7], ["helius", "read", null, 7]]);
});

test("metrics: a failed attempt records its reason, then the next tier's attempt follows", async () => {
  const failures = {
    transport: [down, "transport"],
    http_status: [() => new Response("no", { status: 502 }), "http_status"],
    bad_response: [() => new Response("<html>", { status: 200 }), "bad_response"],
  };
  for (const [name, [handler, reason]] of Object.entries(failures)) {
    const h = recorded({ [INHOUSE]: handler, [PAID]: answer("p") });
    await h.router.call(INHOUSE_URL, body("getBalance"));
    assert.deepEqual(h.events.map((e) => e.slice(0, 3)), [["inhouse", "read", reason], ["helius", "read", null]], name);
  }
  const slow = recorded({ [INHOUSE]: (init) => hang(0, init), [PAID]: answer("p") }, { SOLANA_RPC_TIMEOUT_MS: "20" });
  await slow.router.call(INHOUSE_URL, body("getBalance"));
  assert.deepEqual(slow.events.map((e) => e.slice(0, 3)), [["inhouse", "read", "timeout"], ["helius", "read", null]]);
});

test("metrics: sends are kind send; a JSON-RPC error answer is a json_rpc_error attempt and the only one", async () => {
  const h = recorded({ [INHOUSE]: () => rpcError(-32002, "Blockhash not found"), [PAID]: mustNotCall("helius") });
  await h.router.call(INHOUSE_URL, body("sendTransaction"));
  assert.deepEqual(h.events.map((e) => e.slice(0, 3)), [["inhouse", "send", "json_rpc_error"]]);
});

test("metrics: an attempt over a cap is recorded as over_cap with no latency, then the next tier's attempt follows", async () => {
  const h = recorded({ [INHOUSE]: answer("n"), [PAID]: answer("p") }, { SOLANA_RPC_INHOUSE_MAX_PER_SECOND: "1" });
  await h.router.call(INHOUSE_URL, body("getBalance"));
  await h.router.call(INHOUSE_URL, body("getBalance"));
  assert.deepEqual(h.events, [["inhouse", "read", null, 7], ["inhouse", "read", "over_cap", null], ["helius", "read", null, 7]]);
});

test("metrics: a caller's abort is recorded as aborted, and a record that throws never fails the call", async () => {
  const ctl = new AbortController();
  const events = [];
  const router = createRouter({
    env: { SOLANA_RPC_PAID: PAID_URL }, log: () => {}, record: (...e) => { events.push(e); throw new Error("metrics broke"); },
    fetch: (_u, init) => new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(init.signal.reason))),
  });
  const p = router.call(INHOUSE_URL, body("getBalance"), { signal: ctl.signal });
  ctl.abort(new Error("gone"));
  await assert.rejects(p, /gone/);
  assert.equal(events.length, 1, "an abort stops the call: no next tier");
  assert.equal(events[0][2], "aborted");
  const fine = createRouter({ env: { SOLANA_RPC_PAID: PAID_URL }, log: () => {}, record: () => { throw new Error("x"); }, fetch: async () => ok1() });
  assert.equal((await fine.call(INHOUSE_URL, body("getBalance"))).upstream, "inhouse");
});
function ok1() { return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }), { status: 200 }); }

test("metrics: nothing recorded carries a URL or a key", async () => {
  const h = recorded({ [INHOUSE]: () => { throw new TypeError(`fetch failed ${INHOUSE_URL}`); }, [PAID]: () => { throw new TypeError(PAID_URL); }, [QUICK]: () => { throw new TypeError(QUICK_URL); } });
  await assert.rejects(h.router.call(INHOUSE_URL, body("getBalance")));
  await assert.rejects(h.router.call(INHOUSE_URL, body("sendTransaction")));
  const text = JSON.stringify(h.events);
  for (const leak of [PAID_KEY, QUICK_KEY, "paid.example", "quick.example", "inhouse.example", "https://"]) assert.ok(!text.includes(leak), leak);
});

test("metrics: a caller whose signal is already aborted records aborted with no latency (nothing went out)", async () => {
  const h = recorded({ [INHOUSE]: answer("n"), [PAID]: answer("p") });
  const ctl = new AbortController();
  ctl.abort(new Error("gone"));
  await assert.rejects(h.router.call(INHOUSE_URL, body("getBalance"), { signal: ctl.signal }));
  assert.deepEqual(h.events, [["inhouse", "read", "aborted", null]]);
});

test("metrics: -32005 is recorded as node_unhealthy, any other JSON-RPC error as json_rpc_error", async () => {
  const sick = recorded({ [INHOUSE]: () => rpcError(-32005, "Node is unhealthy"), [PAID]: answer("p") });
  await sick.router.call(INHOUSE_URL, body("getBalance"));
  assert.deepEqual(sick.events, [["inhouse", "read", "node_unhealthy", 7], ["helius", "read", null, 7]]);
  const bad = recorded({ [INHOUSE]: () => rpcError(-32602, "Invalid params"), [PAID]: answer("p") });
  await bad.router.call(INHOUSE_URL, body("getBalance"));
  assert.deepEqual(bad.events, [["inhouse", "read", "json_rpc_error", 7]]);
});

test("a call can set its own timeout per attempt; a slow scan then fails over to the next hosted tier, never the in-house node", async () => {
  const h = harness({ [INHOUSE]: mustNotCall("inhouse"), [PAID]: hang, [QUICK]: hang });
  await assert.rejects(h.router.call(INHOUSE_URL, body("getProgramAccounts"), { timeoutMs: 20 }), (e) => e instanceof RpcRouteError && e.code === "unavailable");
  assert.deepEqual(h.calls, [PAID, QUICK]);
});

// ---- Guard: scans never reach the in-house node; point reads and sends start there ----
test("GUARD: every method outside the in-house list reaches the hosted tiers and never the in-house node, whether they answer, error, time out, answer 429 or are over their caps", async () => {
  for (const method of [...HOSTED_METHODS, "getProgramAccounts"]) {
    const behaviours = {
      ok: answer("p"),
      rpcError: () => rpcError(-32005, "Node is unhealthy"),
      transport: down,
      http429: () => new Response("slow down", { status: 429 }),
      http500: () => new Response("boom", { status: 500 }),
      notJson: () => new Response("<html>", { status: 200 }),
    };
    for (const [name, handler] of Object.entries(behaviours)) {
      const h = harness({ [PAID]: handler, [QUICK]: handler, [INHOUSE]: mustNotCall(`in-house (${method}, ${name})`) });
      await h.router.call(INHOUSE_URL, body(method)).catch(() => {});
      assert.ok(!h.calls.includes(INHOUSE), `${method} ${name}`);
    }
    const capped = harness({ [PAID]: answer("p"), [QUICK]: answer("q"), [INHOUSE]: answer("n") }, { SOLANA_RPC_HELIUS_MAX_PER_SECOND: "1", SOLANA_RPC_QUICKNODE_MAX_PER_SECOND: "1" });
    await capped.router.call(INHOUSE_URL, body(method));
    await capped.router.call(INHOUSE_URL, body(method));
    await assert.rejects(capped.router.call(INHOUSE_URL, body(method)), (e) => e.code === "busy");
    assert.ok(!capped.calls.includes(INHOUSE), `${method} over the caps`);
    const slow = harness({ [PAID]: hang, [QUICK]: hang, [INHOUSE]: answer("n") }, { SOLANA_RPC_TIMEOUT_MS: "10" });
    await assert.rejects(slow.router.call(INHOUSE_URL, body(method)));
    assert.ok(!slow.calls.includes(INHOUSE), `${method} timeout`);
  }
});

test("GUARD: a batch with a scan in it, and a body that cannot be read, never reach the in-house node", async () => {
  const batch = JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "getAccountInfo" }, { jsonrpc: "2.0", id: 2, method: "getProgramAccounts" }]);
  for (const text of [batch, "{ not json", ""]) {
    const h = harness({ [PAID]: down, [QUICK]: down, [INHOUSE]: answer("n") });
    await assert.rejects(h.router.call(INHOUSE_URL, text));
    assert.deepEqual(h.calls, [PAID, QUICK]);
  }
});

test("GUARD: with no hosted setting every non-in-house method fails with the clear error and makes zero calls", async () => {
  for (const env of [{ SOLANA_RPC_PAID: "", SOLANA_RPC_QUICKNODE: "" }, { SOLANA_RPC_PAID: undefined, SOLANA_RPC_QUICKNODE: undefined }]) {
    const h = harness({ [INHOUSE]: mustNotCall("inhouse") }, env);
    for (const method of HOSTED_METHODS) {
      await assert.rejects(h.router.call(INHOUSE_URL, body(method)), (e) => e instanceof RpcRouteError && e.message === NO_HOSTED_UPSTREAM_MESSAGE, method);
    }
    assert.deepEqual(h.calls, []);
  }
});

test("GUARD: a server Connection cannot open a WebSocket to the in-house node: its WebSocket address is not the in-house node's, and subscriptions throw", async () => {
  const router = createRouter({ env: { SOLANA_RPC_PAID: PAID_URL }, log: () => {}, fetch: async () => { throw new Error("no network"); } });
  const c = router.connection("https://api.devnet.solana.com", "confirmed");
  assert.equal(c._rpcWsEndpoint, NO_WS_ENDPOINT);
  assert.ok(!/api\.devnet\.solana\.com|sol-api|romeprotocol/.test(c._rpcWsEndpoint));
  assert.ok(new URL(c._rpcWsEndpoint).hostname.endsWith(".invalid"));
  const { PublicKey } = await import("@solana/web3.js");
  const key = new PublicKey("11111111111111111111111111111111");
  assert.throws(() => c.onAccountChange(key, () => {}), /subscriptions are not available/);
  assert.throws(() => c.onSlotChange(() => {}), /subscriptions are not available/);
  assert.throws(() => c.onSignature("5".repeat(88), () => {}), /subscriptions are not available/);
  assert.throws(() => c.onLogs("all", () => {}), /subscriptions are not available/);
});
