/**
 * The stub suite's outside-network guard (e2e/hermetic.ts, e2e/fixtures.ts): what it counts, what it answers, and that no spec can step around it.
 * The server half (scripts/offline-guard.mjs) is pinned by lib/server/offlineGuard.test.mjs.
 */
import fs from "node:fs";
import path from "node:path";
import { test as raw, expect } from "@playwright/test";
import { guardContext, HERMETIC, isLocalUrl, shown } from "./hermetic";

raw("isLocalUrl: this machine is local, every other host is not", () => {
  for (const u of ["http://localhost:3200/x", "http://127.0.0.1:8998", "http://[::1]:3000/", "http://app.localhost/"]) expect(isLocalUrl(u), u).toBe(true);
  for (const u of ["https://fonts.googleapis.com/css", "https://hadrian-lt.testnet.romeprotocol.xyz/", "http://localhost.evil.com/", "http://127.0.0.1.evil.com/", "http://10.0.0.5/", "not a url"]) expect(isLocalUrl(u), u).toBe(false);
});

raw("a reported URL carries no query and no fragment", () => {
  expect(shown("https://api.example.com/v1/x?key=SECRET#frag")).toBe("https://api.example.com/v1/x");
});

raw("no spec takes test or expect from @playwright/test, and a second browser context carries the guard", () => {
  const dir = __dirname;
  const own = new Set(["fixtures.ts", "hermetic-guard.spec.ts"]);
  const bad: string[] = [];
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".ts") && !own.has(n))) {
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    if (/import\s*\{[^}]*\b(test|expect)\b[^}]*\}\s*from\s*"@playwright\/test"/.test(src)) bad.push(`${f}: imports test/expect from @playwright/test (use ./fixtures)`);
    if (/\bbrowser\.(newContext|newPage)\(/.test(src) && !src.includes("guardContext")) bad.push(`${f}: opens a browser context without guardContext`);
  }
  expect(bad).toEqual([]);
});

raw.describe("the browser guard on a context", () => {
  raw.skip(!HERMETIC, "a run against a real server is not hermetic");

  raw("a request to an outside host is refused and named; a local one and the chains' EVM RPC are not counted", async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL });
    const guard = guardContext(context, "hermetic-guard.spec", { record: false });
    try {
      const page = await context.newPage();
      await page.goto("/api/health");
      const r = await page.evaluate(async () => {
        const call = (url: string, init?: RequestInit) => fetch(url, init).then((x) => x.status, () => "failed");
        const rpc = (method: string) => fetch("https://hadrian-lt.testnet.romeprotocol.xyz/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [] }) }).then((x) => x.json());
        return {
          outside: await call("https://api.example.com/v1/prices?key=SECRET"),
          balance: (await rpc("eth_getBalance")).result,
          unknown: (await rpc("eth_somethingElse")).error?.code,
          local: await call("/api/health"),
        };
      });
      expect(r.outside).toBe("failed");
      expect(r.balance).toBe("0x" + (10n * 10n ** 18n).toString(16));
      expect(r.unknown).toBe(-32601);
      expect([200, 503]).toContain(r.local);
      expect(guard.outside).toEqual(["https://api.example.com/v1/prices"]);
    } finally { await context.close(); }
  });

  raw("a route that lets a request go out still cannot reach the host, and the failure is counted", async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL });
    const guard = guardContext(context, "hermetic-guard.spec", { record: false });
    try {
      const page = await context.newPage();
      await page.route((u) => u.hostname === "slipped.example", (route) => route.continue());
      await page.goto("/api/health");
      expect(await page.evaluate(() => fetch("https://slipped.example/x").then((x) => x.status, () => "failed"))).toBe("failed");
      await expect.poll(() => guard.outside).toEqual(["https://slipped.example/x"]);
    } finally { await context.close(); }
  });

  raw("a spec's own mock answers before the guard counts anything", async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL });
    const guard = guardContext(context, "hermetic-guard.spec", { record: false });
    try {
      const page = await context.newPage();
      await page.route((u) => u.hostname === "mocked.example", (route) => route.fulfill({ json: { ok: true } }));
      await page.goto("/api/health");
      expect(await page.evaluate(() => fetch("https://mocked.example/x").then((x) => x.json()))).toEqual({ ok: true });
      expect(guard.outside).toEqual([]);
    } finally { await context.close(); }
  });

  raw("after stop() nothing is counted and the routes are gone", async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL });
    const guard = guardContext(context, "hermetic-guard.spec", { record: false });
    try {
      const page = await context.newPage();
      await page.goto("/api/health");
      await guard.stop();
      expect(await page.evaluate(() => fetch("https://after.example/x").then((x) => x.status, () => "failed"))).toBe("failed"); // Chromium cannot resolve it
      await page.waitForTimeout(300);
      expect(guard.outside).toEqual([]);
    } finally { await context.close(); }
  });
});
