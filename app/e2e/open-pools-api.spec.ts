/**
 * open-pools-api.spec.ts — the server side of open pools against the stub server, with no database: no open pool exists here, so this pins the
 * SHAPE. With the switch off (the default of playwright.config.ts) /api/pools and /api/tiers answer exactly what they always did, whatever flags are asked;
 * with E2E_OPEN_POOLS=on every pool row also carries its mints, addresses, fees, token facts and source, and ?all=1 adds the page of unlisted pools.
 */
import { test, expect } from "./fixtures";

const openOn = process.env.E2E_OPEN_POOLS === "on";
const TODAY = ["pairId", "pairName", "poolId", "tier", "bps", "program", "swapState", "reserveA", "reserveB", "lpSupply", "feesAccruedA", "feesAccruedB", "decimalsA", "decimalsB", "symbolA", "symbolB"];
const TIER_TODAY = ["tier", "bps", "swapState", "spotPrice", "amountIn", "amountOut", "feePaid", "isBest"];

async function json(request: import("@playwright/test").APIRequestContext, url: string) {
  const r = await request.get(url);
  expect(r.status(), url).toBe(200);
  return r.json();
}

test.describe("open-pools switch off", () => {
  test.skip(openOn, "the switch is on for this run");

  test("/api/pools is exactly today's shape, and the open-pools flags change nothing", async ({ request }) => {
    const plain = await json(request, "/api/pools");
    expect(Object.keys(plain)).toEqual(["ok", "pools", "snapshotAgeMs"]);
    expect(plain.pools.length).toBeGreaterThan(0);
    for (const p of plain.pools) expect(Object.keys(p)).toEqual(TODAY);
    for (const q of ["?all=1", "?open=1", "?all=1&open=1&limit=5&offset=2"]) {
      const flagged = await json(request, `/api/pools${q}`);
      expect(Object.keys(flagged)).toEqual(["ok", "pools", "snapshotAgeMs"]);
      expect(flagged.pools.map((p: Record<string, unknown>) => p.swapState)).toEqual(plain.pools.map((p: Record<string, unknown>) => p.swapState));
      for (const p of flagged.pools) expect(Object.keys(p)).toEqual(TODAY);
    }
  });

  test("/api/tiers is exactly today's shape, and the flags change nothing", async ({ request }) => {
    for (const q of ["", "&all=1", "&open=1"]) {
      const t = await json(request, `/api/tiers?dir=AtoB&amountIn=1000000${q}`);
      expect(Object.keys(t)).toEqual(["pairId", "dir", "mode", "bestTier", "tiers", "snapshotAgeMs", "decimalsA", "decimalsB", "symbolA", "symbolB"]);
      for (const x of t.tiers) expect(Object.keys(x)).toEqual(TIER_TODAY.slice(0, 2).concat(["swapState"], TIER_TODAY.slice(3)));
    }
  });
});

test.describe("open-pools switch on", () => {
  test.skip(!openOn, "run with E2E_OPEN_POOLS=on");

  test("without open=1 the answers are today's, so a client that does not know open pools never gets an open tier", async ({ request }) => {
    const plain = await json(request, "/api/pools");
    expect(Object.keys(plain)).toEqual(["ok", "pools", "snapshotAgeMs"]);
    for (const p of plain.pools) expect(Object.keys(p)).toEqual(TODAY);
    const t = await json(request, "/api/tiers?dir=AtoB&amountIn=1000000");
    for (const x of t.tiers) expect("source" in x).toBe(false);
  });

  test("every pool row keeps today's fields and gains source, routable, mints, addresses, fees and token facts", async ({ request }) => {
    const body = await json(request, "/api/pools?open=1");
    expect(Object.keys(body)).toEqual(["ok", "pools", "snapshotAgeMs"]);
    for (const p of body.pools) {
      expect(Object.keys(p).slice(0, TODAY.length)).toEqual(TODAY);
      expect(p.source).toBe("config");
      expect(p.listed).toBe(true);
      expect(p.routable).toBe(true);
      for (const k of ["mintA", "mintB", "vaultA", "vaultB", "poolMint", "authority"]) expect(typeof p[k], k).toBe("string");
      expect(p.tokenA).toMatchObject({ mint: p.mintA, verified: true, configured: true, lookalikeOf: null, tokenProgram: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" });
      expect(p.tokenB).toMatchObject({ mint: p.mintB, symbol: p.symbolB, configured: true });
    }
  });

  test("?all=1 adds the unlisted page (none in the stub); a page size other than 50 or 200 is 50; junk paging is ignored", async ({ request }) => {
    const plain = await json(request, "/api/pools");
    const all = await json(request, "/api/pools?all=1");
    expect(all.pools.length).toBe(plain.pools.length);
    expect(all.unlisted).toEqual({ total: 0, limit: 50, offset: 0, returned: 0 });
    expect((await json(request, "/api/pools?all=1&limit=99999")).unlisted.limit).toBe(50); // only 50 and 200 are page sizes (normalisePage); anything else is 50
    expect((await json(request, "/api/pools?all=1&limit=200")).unlisted.limit).toBe(200);
    expect((await json(request, "/api/pools?all=1&limit=abc&offset=-1")).unlisted).toMatchObject({ limit: 50, offset: 0 });
    expect("unlisted" in plain).toBe(false);
  });

  test("/api/tiers tiers say where they come from", async ({ request }) => {
    const t = await json(request, "/api/tiers?dir=AtoB&amountIn=1000000&open=1");
    expect(t.tiers.length).toBeGreaterThan(0);
    for (const x of t.tiers) expect(x.source).toBe("config");
    // The best pool is named by address (a label can be shared by two pools of a pair), and exactly one tier is marked best.
    expect(t.tiers.map((x: Record<string, unknown>) => x.swapState)).toContain(t.bestSwapState);
    expect(t.tiers.filter((x: Record<string, unknown>) => x.isBest).map((x: Record<string, unknown>) => x.swapState)).toEqual([t.bestSwapState]);
  });
  // Guards the limit check in app/api/pools/route.ts (OPEN_POOLS_LIMIT: 120 a minute per client, as /api/token). The test is its own client (X-Forwarded-For), so no other spec is counted.
  test("the open reads answer 429 over the per-client limit; a plain read and another client are not counted", async ({ request }) => {
    const me = { "x-forwarded-for": "198.51.100.77" };
    for (let i = 0; i < 120; i++) {
      const r = await request.get(i % 2 ? "/api/pools?open=1" : "/api/pools?all=1", { headers: me });
      expect(r.status(), `read ${i + 1}`).toBe(200);
    }
    const over = await request.get("/api/pools?open=1", { headers: me });
    expect(over.status()).toBe(429);
    expect((await over.json()).error).toBe("Too many requests");
    expect((await request.get("/api/pools?all=1", { headers: me })).status()).toBe(429);
    expect((await request.get("/api/pools", { headers: me })).status()).toBe(200); // no open flag: not counted, not stopped
    expect((await request.get("/api/pools?open=1", { headers: { "x-forwarded-for": "198.51.100.78" } })).status()).toBe(200); // another client
  });
});
