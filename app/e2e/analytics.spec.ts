import { pickChain } from "./helpers";
/**
 * analytics.spec.ts — the Analytics page, with /api/analytics mocked.
 *
 * Data: the TVL now, a 30-day TVL chart, volume and fees for 24 hours / 7 days / 30 days, the daily volume bars and the
 * recent activity (what moved, short wallet, explorer link per wallet kind). No data (no rows, or 503): "No trades yet",
 * never empty charts. There is no pool table.
 */
import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";

const NOW = Math.floor(Date.now() / 1000);
const EVM_HASH = "0x9a995ac6ab859a6cff70be1c154e7e1074f311b9bf79c3c3852bfc2a18c4f819";
const SOL_SIG = "5VERYrealLookingBase58SignatureXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX";

const action = (over: Record<string, unknown>) => ({
  time: NOW - 180, poolId: 30, pair: "USDC / SOL", tier: "0.30%", kind: "swap", lane: "solana", status: "success",
  amountA: 10, symbolA: "USDC", amountB: 0.054, symbolB: "SOL", usdValue: 10, trader: "HKQM…Zmw7", signature: SOL_SIG, evmTxHash: null,
  ...over,
});

const days = (f: (i: number) => number | null) => Array.from({ length: 30 }, (_, i) => f(i));

const DATA = {
  ok: true,
  pools: [],
  totals: { tvlUsd: 52_340, volumeUsd24h: 1200, volumeUsd7d: 8400, volumeUsd30d: 31_000, volumeUsdAll: 31_000, feesUsd24h: 3.6, feesUsd7d: 25.2, feesUsd30d: 93, feesUsdAll: 93, swapCount: 120 },
  dailyVolumeUsd: days((i) => (i % 3 === 0 ? 0 : 800 + i * 20)),
  dailyFeesUsd: days(() => 1),
  dailyTvlUsd: days((i) => (i < 5 ? null : 50_000 + i * 80)),
  laneSplit: null,
  recent: [
    action({}),
    action({ kind: "add_liquidity", amountA: 10, amountB: 0.05, time: NOW - 7200, lane: "evm", signature: "evmSolSig111", evmTxHash: EVM_HASH, trader: "0x2446…8764" }),
    action({ kind: "remove_liquidity", amountA: 5, amountB: 0.025, time: NOW - 90_000 }),
    action({ status: "failed", amountA: null, amountB: null, symbolA: null, symbolB: null }),
  ],
  indexedThrough: null,
  indexedSinceBlockTime: NOW - 30 * 86_400,
  truncated: false,
  generatedAt: NOW,
};

async function mock(page: Page, status: number, body: unknown) {
  await page.route("**/api/analytics*", (r) => r.fulfill({ status, json: body }));
}

test.describe("Analytics page with data", () => {
  test.beforeEach(async ({ page }) => {
    await mock(page, 200, DATA);
    await page.goto("/analytics");
    await expect(page.getByRole("heading", { name: "Analytics" })).toBeVisible();
    await expect(page.getByTestId("tvl-now")).toBeVisible({ timeout: 20_000 });
  });

  test("TVL now, then a TVL chart and the daily volume bars", async ({ page }) => {
    await expect(page.getByTestId("tvl-now")).toHaveText("$52.3K");
    await expect(page.getByText("TVL", { exact: true })).toBeVisible();
    await expect(page.locator("canvas")).toHaveCount(2);
    await expect(page.getByText("Daily volume", { exact: true })).toBeVisible();
    await expect(page.getByText("Today", { exact: true })).toHaveCount(2); // both charts end on today
  });

  test("the volume bars start on the same day as the TVL chart", async ({ page }) => {
    const day5 = new Date((Math.floor(NOW / 86_400) - 24) * 86_400 * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
    const axes = page.locator(".ch-axis");
    await expect(axes).toHaveCount(2);
    await expect(axes.nth(0).locator("span").first()).toHaveText(day5);
    await expect(axes.nth(1).locator("span").first()).toHaveText(day5);
  });

  test("volume and fees for 24 hours, 7 days and 30 days", async ({ page }) => {
    for (const label of ["24 hours", "7 days", "30 days"]) await expect(page.getByText(label, { exact: true })).toBeVisible();
    await expect(page.getByText("$1.2K", { exact: true })).toBeVisible();
    await expect(page.getByText("$8.4K", { exact: true })).toBeVisible();
    await expect(page.getByText("$31.0K", { exact: true })).toBeVisible();
  });

  test("recent activity lists swaps, adds and removes with what moved", async ({ page }) => {
    const rows = page.getByTestId("activity-row");
    await expect(rows).toHaveCount(3); // the failed one is not listed
    await expect(rows.nth(0)).toContainText("3 min ago");
    await expect(rows.nth(0)).toContainText("SOL / USDC");
    await expect(rows.nth(0)).toContainText("10 USDC → 0.054 SOL");
    await expect(rows.nth(0)).toContainText("HKQM…Zmw7");
    await expect(rows.nth(1)).toContainText("2 h ago");
    await expect(rows.nth(1)).toContainText("added 10 USDC + 0.05 SOL");
    await expect(rows.nth(2)).toContainText("1 d ago");
    await expect(rows.nth(2)).toContainText("removed 5 USDC + 0.025 SOL");
    await rows.nth(0).locator("time").hover();
    await expect(page.getByRole("tooltip")).toHaveText(/\d/);
  });

  test("each action links its transaction: Solana signature or EVM hash", async ({ page }) => {
    const rows = page.getByTestId("activity-row");
    expect(await rows.nth(0).getByRole("link", { name: "View transaction" }).getAttribute("href")).toContain(`explorer.solana.com/tx/${SOL_SIG}`);
    const evm = await rows.nth(1).getByRole("link", { name: "View transaction" }).getAttribute("href");
    expect(evm).toContain(EVM_HASH);
    expect(evm).not.toContain("explorer.solana.com");
  });

  test("no builder wording on the page", async ({ page }) => {
    await expect(page.getByTestId("activity-row").first()).toBeVisible();
    const text = (await page.locator(".page").innerText()).toLowerCase();
    expect(text).not.toMatch(/\blanes?\b|on-?chain|\bindex(ed|er)\b|provenance|\bscan|\bprogram\b|\brpc\b/);
  });

  test("no pool table", async ({ page }) => {
    await expect(page.locator(".tbl")).toHaveCount(0);
    await expect(page.getByText(/Top pools/i)).toHaveCount(0);
  });

  test("the page content fits a phone width", async ({ page }) => {
    await page.setViewportSize({ width: 400, height: 860 });
    await expect(page.getByTestId("activity-row").first()).toBeVisible();
    const widest = await page.evaluate(() => Math.max(...[...document.querySelectorAll(".page *")].map((e) => e.getBoundingClientRect().right)));
    expect(widest).toBeLessThanOrEqual(400);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(400);
  });
});

test.describe("recent activity shows 20, then the rest on Show more", () => {
  const many = Array.from({ length: 50 }, (_, i) => action({ time: NOW - 60 * (i + 1), signature: `sig${i}` }));
  const load = async (page: Page, recent: unknown[]) => {
    await mock(page, 200, { ...DATA, recent });
    await page.goto("/analytics");
    await expect(page.getByTestId("activity-row").first()).toBeVisible({ timeout: 20_000 });
  };

  test("20 rows, then Show more reveals all 50 and hides itself", async ({ page }) => {
    await load(page, many);
    await expect(page.getByTestId("activity-row")).toHaveCount(20);
    await page.getByRole("button", { name: "Show more" }).click();
    await expect(page.getByTestId("activity-row")).toHaveCount(50);
    // the button is gone: keyboard focus lands on the first newly shown row (the 21st "View transaction" link)
    await expect(page.getByTestId("activity-row").nth(20).getByRole("link", { name: "View transaction" })).toBeFocused();
    await expect(page.getByRole("button", { name: "Show more" })).toHaveCount(0);
  });

  test("exactly 20 actions: no Show more", async ({ page }) => {
    await load(page, many.slice(0, 20));
    await expect(page.getByTestId("activity-row")).toHaveCount(20);
    await expect(page.getByRole("button", { name: "Show more" })).toHaveCount(0);
  });

  test("21 actions: Show more reveals the one more", async ({ page }) => {
    await load(page, many.slice(0, 21));
    await expect(page.getByTestId("activity-row")).toHaveCount(20);
    await page.getByRole("button", { name: "Show more" }).click();
    await expect(page.getByTestId("activity-row")).toHaveCount(21);
  });
});

test("data on screen stays when a later poll answers 503", async ({ page }) => {
  let n = 0;
  await page.clock.install();
  await page.route("**/api/analytics*", (r) =>
    ++n === 1 ? r.fulfill({ status: 200, json: DATA }) : r.fulfill({ status: 503, json: { ok: false, error: "Analytics needs a database.", noDatabase: true } }));
  await page.goto("/analytics");
  await expect(page.getByTestId("tvl-now")).toBeVisible({ timeout: 20_000 });
  await page.clock.runFor(46_000);
  await expect.poll(() => n).toBeGreaterThan(1);
  await expect(page.getByTestId("tvl-now")).toBeVisible();
  await expect(page.getByTestId("no-trades")).toHaveCount(0);
});

test("a single day of TVL history draws no chart, just the headline", async ({ page }) => {
  await mock(page, 200, { ...DATA, dailyTvlUsd: days((i) => (i === 29 ? 1306 : null)) });
  await page.goto("/analytics");
  await expect(page.getByTestId("tvl-now")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("canvas")).toHaveCount(1); // only the daily volume bars
  await expect(page.locator(".ch-axis")).toHaveCount(1); // only the daily volume axis
});

test("a two-day-old DEX: the volume bars cover the same two days as the TVL chart", async ({ page }) => {
  await mock(page, 200, { ...DATA, dailyTvlUsd: days((i) => (i < 28 ? null : 1306)) });
  await page.goto("/analytics");
  await expect(page.getByTestId("tvl-now")).toBeVisible({ timeout: 20_000 });
  const day28 = new Date((Math.floor(NOW / 86_400) - 1) * 86_400 * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const axes = page.locator(".ch-axis");
  await expect(axes).toHaveCount(2);
  await expect(axes.nth(0).locator("span").first()).toHaveText(day28);
  await expect(axes.nth(1).locator("span").first()).toHaveText(day28);
});

test("a pool whose TVL cannot be read shows a dash, not $0.00, and the chart does not drop to zero", async ({ page }) => {
  await mock(page, 200, { ...DATA, pools: [{ poolId: 30, tvlUsd: null }], totals: { ...DATA.totals, tvlUsd: 0 } });
  await page.goto("/analytics");
  await expect(page.getByTestId("tvl-now")).toHaveText("—", { timeout: 20_000 });
  await expect(page.locator("canvas")).toHaveCount(2);
});

test("trades without USD prices show dashes, not $0.00 or No trades in the last 30 days", async ({ page }) => {
  const zero = { ...DATA.totals, volumeUsd24h: 0, volumeUsd7d: 0, volumeUsd30d: 0, volumeUsdAll: 0, feesUsd24h: 0, feesUsd7d: 0, feesUsd30d: 0, feesUsdAll: 0, swapCount: 40 };
  await mock(page, 200, { ...DATA, totals: zero, dailyVolumeUsd: days(() => 0), recent: [action({}), action({ time: NOW - 600 })] });
  await page.goto("/analytics");
  await expect(page.getByTestId("activity-row")).toHaveCount(2, { timeout: 20_000 });
  await expect(page.getByText("$0.00")).toHaveCount(0);
  await expect(page.locator(".win-stat .big")).toHaveText(["—", "—", "—"]);
  await expect(page.locator(".win-fees")).toHaveText(["—", "—", "—"]);
});

test("switching the chain drops the old chain's numbers when the new chain's answer fails", async ({ page }) => {
  const chain = (chainId: string, name: string) => ({
    chainId, name, evmRpc: "https://e1/", solanaRpc: "https://s1/", solanaCluster: "devnet", explorerBase: `https://x${chainId}/tx`,
    romeEvmProgramId: "R1", oracle: { feeds: {} }, dex: { dexProgram: "D1", tiers: [] },
  });
  await page.route("**/api/chains", (r) => r.fulfill({ status: 200, json: [chain("200010", "Hadrian"), chain("121212", "Esquiline")] }));
  await page.route("**/api/analytics*", (r) =>
    r.request().url().includes("chain=121212") ? r.fulfill({ status: 500, json: { ok: false, error: "boom" } }) : r.fulfill({ status: 200, json: DATA }));
  await page.goto("/analytics");
  await expect(page.getByTestId("activity-row").first()).toBeVisible({ timeout: 20_000 });
  await pickChain(page, "121212");
  await expect(page.getByText("Analytics could not be loaded right now.")).toBeVisible();
  await expect(page.getByTestId("activity-row")).toHaveCount(0);
});

test.describe("Analytics page without data", () => {
  const cases: [string, number, unknown][] = [
    ["no rows yet", 200, { ...DATA, totals: { ...DATA.totals, tvlUsd: 0, volumeUsd24h: 0, volumeUsd7d: 0, volumeUsd30d: 0, swapCount: 0 }, recent: [], dailyVolumeUsd: days(() => 0), dailyTvlUsd: days(() => null) }],
  ];
  for (const [name, status, body] of cases) {
    test(`${name}: a plain "No trades yet", no charts and no zeros`, async ({ page }) => {
      await mock(page, status, body);
      await page.goto("/analytics");
      await expect(page.getByTestId("no-trades")).toContainText("No trades yet");
      await expect(page.locator("canvas")).toHaveCount(0);
      await expect(page.getByText("$0.00")).toHaveCount(0);
    });
  }

  test("the instance has no database (503): says analytics is not available on this network yet, no charts", async ({ page }) => {
    await mock(page, 503, { ok: false, error: "Analytics needs a database.", noDatabase: true });
    await page.goto("/analytics");
    await expect(page.getByTestId("analytics-unavailable")).toContainText("Analytics is not available on this network yet.");
    await expect(page.getByTestId("no-trades")).toHaveCount(0);
    await expect(page.locator("canvas")).toHaveCount(0);
  });

  test("a 503 because the database cannot be read says it could not load, not No trades yet", async ({ page }) => {
    await mock(page, 503, { ok: false, error: "Analytics cannot be read right now.", noDatabase: false });
    await page.goto("/analytics");
    await expect(page.getByText("Analytics could not be loaded right now.")).toBeVisible();
    await expect(page.getByTestId("no-trades")).toHaveCount(0);
  });

  test("a server error says it could not load, with no raw error text", async ({ page }) => {
    await mock(page, 500, { ok: false, error: "boom internal detail" });
    await page.goto("/analytics");
    await expect(page.getByText("Analytics could not be loaded right now.")).toBeVisible();
    await expect(page.getByText(/boom/)).toHaveCount(0);
  });
});

test.describe("Analytics counts every pool: the wallet type on each activity row and the pages of concentrated and open pools", () => {
  const ALL = {
    ...DATA,
    allPools: true,
    pools: [{ poolId: 30, kind: "simple", tvlUsd: 40_000 }, { poolId: -7, kind: "clmm", tvlUsd: 12_000 }, { poolId: -9, kind: "clmm", tvlUsd: null, tvlPartial: true }],
    totals: { ...DATA.totals, tvlUsd: 40_000, concentratedTvlUsd: 12_000, tvlPartial: true },
    dailyTvlUsd: days((i) => (i < 5 ? null : 50_000 + i * 80)),
    recent: [
      action({ lane: "solana", signature: SOL_SIG }),
      action({ lane: "evm", signature: "evmSolSig111", evmTxHash: EVM_HASH, trader: "0x2446…8764", time: NOW - 600 }),
      action({ poolId: -7, href: "/clmm?pool=CLMMPoolAddr1111111111111111111111111111111", pair: "SOL / USDC", tier: "0.05%", lane: "evm", evmTxHash: EVM_HASH, signature: "evmSolSig222", trader: "0x9999…0001", time: NOW - 900 }),
    ],
  };

  test.beforeEach(async ({ page }) => {
    await mock(page, 200, ALL);
    await page.goto("/analytics");
    await expect(page.getByTestId("activity-row").first()).toBeVisible({ timeout: 20_000 });
  });

  test("each row names its wallet type, EVM or Solana, and keeps the address", async ({ page }) => {
    const rows = page.getByTestId("activity-row");
    await expect(rows.nth(0).getByTestId("activity-lane")).toHaveText("Solana");
    await expect(rows.nth(0)).toContainText("HKQM…Zmw7");
    await expect(rows.nth(1).getByTestId("activity-lane")).toHaveText("EVM");
    await expect(rows.nth(1)).toContainText("0x2446…8764");
    await expect(rows.nth(0).getByTestId("activity-lane")).toHaveClass(/\bbadge\b.*\bsol\b/);
    await expect(rows.nth(1).getByTestId("activity-lane")).toHaveClass(/\bbadge\b.*\bevm\b/);
  });

  test("the mark uses the lane colours of the palette (--evm and --sol)", async ({ page }) => {
    const colour = (n: number) => page.getByTestId("activity-row").nth(n).getByTestId("activity-lane").evaluate((el) => getComputedStyle(el).color);
    const token = (name: string) => page.evaluate((v) => { const p = document.createElement("span"); p.style.color = `var(${v})`; document.body.appendChild(p); const c = getComputedStyle(p).color; p.remove(); return c; }, name);
    expect(await colour(0)).toBe(await token("--sol"));
    expect(await colour(1)).toBe(await token("--evm"));
  });

  test("a concentrated pool's row links its own range screen", async ({ page }) => {
    const href = await page.getByTestId("activity-row").nth(2).getByTestId("activity-pool").getAttribute("href");
    expect(href).toBe("/clmm?pool=CLMMPoolAddr1111111111111111111111111111111");
  });

  test("the TVL tile adds the concentrated pools (a pool with an unpriced token adds nothing) and is marked partial", async ({ page }) => {
    await expect(page.getByTestId("tvl-now")).toHaveText("$52.0K");
    await expect(page.getByTestId("tvl-partial")).toBeVisible();
    await expect(page.getByTestId("tvl-partial").locator("..")).toContainText("a concentrated pool with one counts nothing"); // the note says what each kind does
    await expect(page.getByTestId("tvl-chart-note")).toHaveCount(0); // the chart counts every pool now
  });

  test("the row still fits a phone width with the mark", async ({ page }) => {
    await page.setViewportSize({ width: 400, height: 860 });
    await expect(page.getByTestId("activity-row").first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(400);
  });
});

test("without allPools (the switch is off) a row shows no wallet type, as before", async ({ page }) => {
  await mock(page, 200, DATA);
  await page.goto("/analytics");
  await expect(page.getByTestId("activity-row").first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("activity-lane")).toHaveCount(0);
});
