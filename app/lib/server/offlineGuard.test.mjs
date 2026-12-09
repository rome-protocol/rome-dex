// The outside-network guard of the stub e2e suite (scripts/offline-guard.mjs): in stub mode a server-side request to a host that is not this machine
// throws and is logged; a local one goes through; Jupiter answers a fixed empty list. Each case runs in a child node with the guard preloaded, the way dev-stub.mjs starts the server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isLocalHost } from "../../scripts/offline-guard.mjs";

const GUARD = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "offline-guard.mjs")).href;

/** Runs `code` in a node with the guard preloaded; returns its stdout (JSON) and the lines the guard logged. */
function run(code) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "offline-guard-"));
  const file = path.join(dir, "outside.jsonl");
  const r = spawnSync(process.execPath, ["--import", GUARD, "--input-type=module", "-e", code], {
    env: { ...process.env, E2E_OFFLINE_GUARD: "1", E2E_OUTSIDE_LOG: file, NODE_OPTIONS: "" },
    encoding: "utf8",
    timeout: 20_000,
  });
  const logged = fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  fs.rmSync(dir, { recursive: true, force: true });
  return { out: r.stdout.trim(), err: r.stderr, status: r.status, logged };
}

test("isLocalHost: loopback names and addresses are local, everything else is not", () => {
  for (const h of ["localhost", "127.0.0.1", "127.1.2.3", "::1", "[::1]", "app.localhost", "0.0.0.0"]) assert.equal(isLocalHost(h), true, h);
  for (const h of ["example.com", "hadrian-lt.testnet.romeprotocol.xyz", "10.0.0.1", "localhost.evil.com", "127.0.0.1.evil.com", "lite-api.jup.ag"]) assert.equal(isLocalHost(h), false, h);
});

test("fetch to an outside host throws and is logged without its query", () => {
  const r = run(`try { await fetch("https://api.example.com/v1/x?key=SECRET"); console.log("went out"); } catch (e) { console.log(JSON.stringify({ name: e.name, msg: e.message })); }`);
  const o = JSON.parse(r.out);
  assert.equal(o.name, "OutsideRequestError");
  assert.match(o.msg, /api\.example\.com\/v1\/x/);
  assert.doesNotMatch(o.msg + r.err, /SECRET/);
  assert.deepEqual(r.logged, [{ side: "server", kind: "fetch", url: "https://api.example.com/v1/x" }]);
});

test("fetch to a local server goes through", () => {
  const r = run(`
    import http from "node:http";
    const s = http.createServer((q, a) => a.end("ok")).listen(0, "127.0.0.1", async () => {
      const t = await (await fetch("http://127.0.0.1:" + s.address().port + "/")).text();
      console.log(t); s.close();
    });`);
  assert.equal(r.out, "ok");
  assert.deepEqual(r.logged, []);
});

test("http and https requests and DNS lookups to an outside host are refused", () => {
  const r = run(`
    import http from "node:http"; import https from "node:https"; import dns from "node:dns"; import dnsp from "node:dns/promises";
    const res = [];
    for (const f of [() => http.get("http://outside.example/a"), () => https.request({ hostname: "outside.example", path: "/b" }), () => https.get(new URL("https://outside.example/c"))]) {
      try { f(); res.push("went out"); } catch (e) { res.push(e.name); }
    }
    try { await dnsp.lookup("outside.example"); res.push("resolved"); } catch (e) { res.push(e.name); }
    await new Promise((ok) => dns.lookup("outside.example", (e) => { res.push(e ? e.name : "resolved"); ok(); }));
    console.log(JSON.stringify(res));`);
  assert.deepEqual(JSON.parse(r.out), Array(5).fill("OutsideRequestError"));
  assert.equal(r.logged.length, 5);
});

test("a named ESM import of a guarded function (import { lookup } from \"node:dns/promises\") is guarded too", () => {
  const r = run(`
    import { lookup as dnspLookup } from "node:dns/promises";
    import { lookup as dnsLookup } from "node:dns";
    import { get as httpsGet } from "node:https";
    const res = [];
    try { await dnspLookup("outside.example"); res.push("resolved"); } catch (e) { res.push(e.name); }
    await new Promise((ok) => dnsLookup("outside.example", (e) => { res.push(e ? e.name : "resolved"); ok(); }));
    try { httpsGet("https://outside.example/a"); res.push("went out"); } catch (e) { res.push(e.name); }
    console.log(JSON.stringify(res));`);
  assert.deepEqual(JSON.parse(r.out), Array(3).fill("OutsideRequestError"));
  assert.equal(r.logged.length, 3);
});

test("Jupiter's token list answers a fixed empty list and its lookup resolves to a public address, with nothing logged", () => {
  const r = run(`
    import dnsp from "node:dns/promises";
    const body = await (await fetch("https://lite-api.jup.ag/tokens/v2/search?query=abc")).json();
    const a = await dnsp.lookup("lite-api.jup.ag", { all: true });
    console.log(JSON.stringify({ body, a }));`);
  const o = JSON.parse(r.out);
  assert.deepEqual(o.body, []);
  assert.equal(o.a.length, 1);
  assert.deepEqual(r.logged, []);
});

test("the dev server's own Next.js version check is answered with a not-ok status, nothing logged", () => {
  const r = run(`const res = await fetch("https://registry.npmjs.org/-/package/next/dist-tags"); console.log(JSON.stringify({ ok: res.ok, status: res.status }));`);
  assert.deepEqual(JSON.parse(r.out), { ok: false, status: 503 });
  assert.deepEqual(r.logged, []);
});

test("the guard installs nothing unless the stub mode asks for it", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "offline-guard-"));
  const r = spawnSync(process.execPath, ["--import", GUARD, "--input-type=module", "-e", `console.log(globalThis.fetch.name)`], { env: { ...process.env, E2E_OFFLINE_GUARD: "", NODE_OPTIONS: "" }, encoding: "utf8" });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(r.stdout.trim(), "fetch");
});
