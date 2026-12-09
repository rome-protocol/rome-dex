// Warms the dev server once, before the first test. `next dev` builds a route on its first request, and every build is also a rebuild that the open pages
// hear about (hot update), so a test that is the first to reach a route waits out the build on a loaded CI runner and sees its page restart under it.
// 1. every page and every API route found under app/ is requested once (a new route is warmed without touching this file);
// 2. a browser then opens each page, so the client chunks, the fonts and the calls each page makes on load are built and cached too.
// A miss here is not an error; the tests say what is wrong.
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
import { guardContext, HERMETIC, HOST_RESOLVER_RULE } from "./hermetic";

const APP = path.join(__dirname, "..", "app");

/** The URL path of every page.tsx and route.ts under app/, a dynamic segment ([id]) filled with a pool that exists (30). */
function routesUnderApp(): { pages: string[]; apis: string[] } {
  const pages: string[] = [];
  const apis: string[] = [];
  const walk = (dir: string, url: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) { walk(path.join(dir, e.name), `${url}/${/^\[.+\]$/.test(e.name) ? "30" : e.name}`); continue; }
      const here = url || "/";
      if (/^page\.(tsx|ts|jsx|js)$/.test(e.name)) pages.push(here);
      else if (/^route\.(tsx|ts|jsx|js)$/.test(e.name)) (url.startsWith("/api") ? apis : pages).push(here);
    }
  };
  walk(APP, "");
  return { pages: pages.sort(), apis: apis.sort() };
}

export default async function globalSetup(config: { projects: { use: { baseURL?: string } }[] }) {
  const base = config.projects[0]?.use.baseURL ?? process.env.E2E_BASE_URL ?? "http://localhost:3200";
  const hit = async (p: string, init?: RequestInit) => {
    try { await fetch(new URL(p, base), { ...init, signal: AbortSignal.timeout(120_000) }); } catch { /* the test that needs it will report it */ }
  };
  const { pages, apis } = routesUnderApp();
  const pagePaths = pages.filter((p) => p !== "/rpc");
  for (const p of pagePaths) await hit(p);
  for (let i = 0; i < apis.length; i += 4) await Promise.all(apis.slice(i, i + 4).map((p) => hit(p)));
  await hit("/api/price?symbols=SOL,USDC");
  await hit("/rpc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getHealth", params: [] }) });

  // Then a browser opens each page the way a user does, and waits until the page has gone quiet.
  let browser;
  try {
    browser = await chromium.launch(HERMETIC ? { args: [HOST_RESOLVER_RULE] } : {});
    const context = await browser.newContext();
    if (HERMETIC) guardContext(context, "warm-up");
    const page = await context.newPage();
    for (const p of [...pagePaths, "/pools/30?tab=remove"]) {
      try {
        await page.goto(new URL(p, base).toString(), { waitUntil: "load", timeout: 120_000 });
        await page.waitForLoadState("networkidle", { timeout: 30_000 });
      } catch { /* the test that needs it will report it */ }
    }
  } catch { /* no browser here: the requests above still warmed the server */ } finally {
    await browser?.close().catch(() => {});
  }
}
