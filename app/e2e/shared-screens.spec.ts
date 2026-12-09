import { hydrated, pickToken } from "./helpers";
/**
 * shared-screens.spec.ts — the shared screens: page titles, the Pools header totals, sorting, the phone cue, the
 * error state and its recovery, Escape on the wallet chooser, the Solana wallet logos, the chart hover, and the
 * analytics retry. Runs against the live Hadrian data (as pools.spec does) with the failures simulated by routes.
 */
import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";

const PHANTOM_PK = "9wJGNGWdFaotGrqBEuAkujhnRi94vyadDS4vz8YeiAds";
const SOLFLARE_PK = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
// 1x1 data-URI images, one per wallet, so a row's logo can be told apart.
const ICON = {
  phantom: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  solflare: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyIiBoZWlnaHQ9IjIiLz4=",
  backpack: "data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==",
};

test.describe("Page titles", () => {
  for (const [path, title] of [
    ["/", "Rome DEX"],
    ["/pools", "Pools · Rome DEX"],
    ["/pools/30", "Pool · Rome DEX"],
    ["/positions", "Positions · Rome DEX"],
    ["/analytics", "Analytics · Rome DEX"],
    ["/clmm", "Concentrated liquidity · Rome DEX"],
    ["/farms", "Farms · Rome DEX"],
  ] as const) {
    test(`${path} is titled "${title}"`, async ({ page }) => {
      await page.goto(path);
      await expect(page).toHaveTitle(title);
    });
  }
});

// "$1.23M" / "$12K" / "$1,366" / "$22.87" / "—" → a number, or null.
function money(text: string): number | null {
  const m = text.replace(/,/g, "").match(/\$([\d.]+)([KM]?)/);
  if (!m) return null;
  return Number(m[1]) * (m[2] === "M" ? 1e6 : m[2] === "K" ? 1e3 : 1);
}

/** Half the last displayed digit of a figure such as "$1.91M": the most its rounding can be off. */
function halfStep(text: string): number {
  const m = text.replace(/,/g, "").match(/\$(\d+)(?:\.(\d+))?([KM]?)/);
  if (!m) return 0;
  return (10 ** -(m[2]?.length ?? 0) * (m[3] === "M" ? 1e6 : m[3] === "K" ? 1e3 : 1)) / 2;
}

async function rowTexts(page: Page, col: number): Promise<string[]> {
  return page.locator("table.tbl tbody tr:is([data-testid=pool-row],[data-testid=clmm-pool-row])").evaluateAll(
    (trs, c) => trs.map((tr) => tr.querySelectorAll("td")[c]?.textContent ?? ""), col);
}

test.describe("Pools header and sort", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/pools");
    await expect(page.getByTestId("pool-row").first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("clmm-pool-row").first()).toBeVisible({ timeout: 20_000 });
  });

  test("the pool count counts every row, concentrated rows included", async ({ page }) => {
    const rows = await page.locator("table.tbl tbody tr:is([data-testid=pool-row],[data-testid=clmm-pool-row])").count();
    await expect(page.getByTestId("pool-count")).toHaveText(String(rows));
  });

  test("the total value locked adds the concentrated rows", async ({ page }) => {
    // Wait until the priced concentrated pool shows its TVL (a vault read; pools with an unpriced token stay "—"), then compare with the header.
    await expect.poll(async () => (await page.getByTestId("clmm-row-tvl").allTextContents()).some((t) => t !== "—"), { timeout: 20_000 }).toBe(true);
    const sum = (texts: string[]) => texts.reduce((s, t) => s + (money(t) ?? 0), 0);
    const simpleTexts = await page.locator("table.tbl tbody tr[data-testid=pool-row] td:nth-child(3)").allTextContents();
    const clmmTexts = await page.getByTestId("clmm-row-tvl").allTextContents();
    const simple = sum(simpleTexts);
    const clmm = sum(clmmTexts);
    expect(clmm).toBeGreaterThan(0);
    const headerText = (await page.locator(".stats .stat").first().locator(".v").textContent()) ?? "";
    const header = money(headerText) ?? 0;
    // Every figure is rounded to its last digit ($1.91M): allow half a step for each cell and for the header.
    const rounding = [...simpleTexts, ...clmmTexts, headerText].reduce((s, t) => s + halfStep(t), 0);
    expect(header).toBeGreaterThan(simple + clmm * 0.95 - 1 - rounding);
    expect(Math.abs(header - (simple + clmm))).toBeLessThanOrEqual(Math.max(0.05 * (simple + clmm), 1) + rounding);
  });

  test("the table opens on TVL, biggest first; a click reverses it, and missing values stay last", async ({ page }) => {
    await expect(page.locator("th[aria-sort=descending]")).toContainText("TVL");
    const desc = (await rowTexts(page, 2)).map(money);
    const known = desc.filter((v): v is number => v != null);
    expect(known).toEqual([...known].sort((a, b) => b - a));
    expect(desc.slice(known.length).every((v) => v == null)).toBe(true);
    await page.getByTestId("sort-tvl").click();
    await expect(page.locator("th[aria-sort=ascending]")).toContainText("TVL");
    const asc = (await rowTexts(page, 2)).map(money).filter((v): v is number => v != null);
    expect(asc).toEqual([...asc].sort((a, b) => a - b));
  });

  test("clicking Pool sorts by name, A to Z", async ({ page }) => {
    await page.getByTestId("sort-name").click();
    const names = await page.locator("table.tbl tbody .pair b").allTextContents();
    expect(names.length).toBeGreaterThan(3);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
  });
});

test.describe("Find a pool", () => {
  test("the panel stays open after a find, so its message can be read", async ({ page }) => {
    await page.goto("/pools");
    await page.getByTestId("find-pool-toggle").click();
    await pickToken(page, "find-token-a", "USDC");
    await pickToken(page, "find-token-b", "SOL");
    await page.getByTestId("find-tier-0.30%").click();
    await page.getByTestId("find-pool-btn").click();
    // The USDC/SOL 0.30% pool is one the app already lists: Find says so and opens it from the Pools list,
    // it is not filed under "Pools you created".
    await expect(page.getByTestId("find-pool-status")).toContainText("Found. This pool is already in the Pools list.", { timeout: 30_000 });
    await expect(page.getByTestId("find-open-link")).toHaveAttribute("href", "/pools/30");
    await expect(page.getByTestId("my-pool-row")).toHaveCount(0);
    await expect(page.getByTestId("find-pool-panel")).toBeVisible();
  });
});

test.describe("Pools table on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  // At 390 px the table now fits (Pool, TVL, actions; browse-ux-b.spec.ts), so the cue is tested on a 300 px screen, where it still scrolls.
  test("says there are more columns to the right, and stops once the end is in view", async ({ page }) => {
    await page.setViewportSize({ width: 300, height: 700 });
    await page.goto("/pools");
    await expect(page.getByTestId("pool-row").first()).toBeVisible({ timeout: 20_000 });
    const cue = page.getByTestId("pools-scroll-cue");
    await expect(cue).toBeVisible();
    await page.getByTestId("pools-scroll").evaluate((el) => { el.scrollLeft = el.scrollWidth; });
    await expect(cue).toHaveCount(0);
  });

  test("the sort headings and the page buttons are at least 44 px tall", async ({ page }) => {
    await page.goto("/pools");
    for (const id of ["sort-tvl", "find-pool-toggle"]) {
      const box = await page.getByTestId(id).boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(43.5);
    }
  });
});

test.describe("Pools when the data does not come", () => {
  test("a failing pools answer shows a message and Try again, and Try again recovers", async ({ page }) => {
    await page.route("**/api/pools*", (r) => r.fulfill({ status: 500, json: { ok: false, error: "boom" } }));
    await page.goto("/pools");
    const err = page.getByTestId("pools-error");
    await expect(err).toBeVisible({ timeout: 20_000 });
    await expect(err).toContainText("Pool data is not available right now");
    await expect(page.getByText("Loading pools…")).toHaveCount(0);
    // The error says it once, and the header shows no total while the pools are not loaded (never the concentrated rows alone).
    await expect(err).not.toContainText("boom");
    await expect(page.locator(".stats .stat").first().locator(".v")).toHaveText("—");
    await page.unroute("**/api/pools*");
    await page.getByTestId("pools-retry").click();
    await expect(page.getByTestId("pool-row").first()).toBeVisible({ timeout: 20_000 });
    await expect(err).toHaveCount(0);
  });

  test("every /api call failing: a message, not Loading forever; the page recovers when the network is back", async ({ page }) => {
    await page.route("**/api/**", (r) => r.abort());
    await page.goto("/pools");
    await expect(page.getByTestId("pools-error")).toContainText("Could not reach the network", { timeout: 20_000 });
    await expect(page.getByText("Loading pools…")).toHaveCount(0);
    await page.unroute("**/api/**");
    // Try again asks for the chain list at once, so the page does not wait for the next timer.
    await page.getByTestId("pools-retry").click();
    await expect(page.getByTestId("pool-row").first()).toBeVisible({ timeout: 4_000 });
    await expect(page.getByTestId("pools-error")).toHaveCount(0);
  });

  test("the network drops after the page loaded: plain words, never the browser's own text", async ({ page }) => {
    await page.goto("/pools");
    await expect(page.getByTestId("pool-row").first()).toBeVisible({ timeout: 20_000 });
    await page.route("**/api/pools*", (r) => r.abort());
    await page.evaluate(() => window.dispatchEvent(new Event("online"))); // makes the page ask again now
    const err = page.getByTestId("pools-error");
    await expect(err).toContainText("Pools may be out of date. Could not reach the network");
    await expect(err).not.toContainText("Failed to fetch");
  });
});

async function stubSolWallets(page: Page, opts: { registry: boolean; phantomIcon?: string }) {
  await page.addInitScript(({ phantomPk, solflarePk, icons, registry }) => {
    const w = window as unknown as Record<string, unknown>;
    const provider = (pk: string, flag: string) => ({
      [flag]: true, publicKey: null as { toString(): string } | null,
      connect: async () => ({ publicKey: { toString: () => pk } }), disconnect: async () => {}, signTransaction: async (tx: unknown) => tx,
    });
    w.phantom = { solana: provider(phantomPk, "isPhantom") };
    w.solflare = { ...provider(solflarePk, "isSolflare"), publicKey: { toString: () => solflarePk } };
    w.backpack = provider(phantomPk, "isBackpack");
    if (!registry) return;
    // Wallet Standard: each wallet answers the app's "app-ready" call by registering itself (a wallet's own name and logo).
    const wallets = [
      { name: "Phantom", icon: icons.phantom, chains: ["solana:mainnet", "solana:devnet"], accounts: [], features: {} },
      { name: "Solflare", icon: icons.solflare, chains: ["solana:mainnet"], accounts: [], features: {} },
      { name: "Backpack", icon: icons.backpack, chains: ["solana:mainnet"], accounts: [], features: {} },
    ];
    window.addEventListener("wallet-standard:app-ready", ((e: CustomEvent<{ register: (...ws: unknown[]) => void }>) => { e.detail.register(...wallets); }) as EventListener);
  }, { phantomPk: PHANTOM_PK, solflarePk: SOLFLARE_PK, icons: { ...ICON, phantom: opts.phantomIcon ?? ICON.phantom }, registry: opts.registry });
}

test.describe("Wallet chooser", () => {
  test("Escape closes it, and so does the close button", async ({ page }) => {
    await stubSolWallets(page, { registry: true });
    await page.goto("/");
    await hydrated(page, "connect-wallet"); // a click or key press before React hydrates the control does nothing
    await page.getByTestId("connect-wallet").click();
    await expect(page.getByTestId("wallet-chooser")).toBeVisible();
    await expect(page.locator('[data-testid="wallet-chooser"]:focus-within')).toHaveCount(1); // the dialog's effect has run: focus is in, and the Escape listener is on
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("wallet-chooser")).toHaveCount(0);
    await page.getByTestId("connect-wallet").click();
    await expect(page.getByTestId("wallet-chooser")).toBeVisible();
    await page.getByTestId("wallet-chooser-close").click();
    await expect(page.getByTestId("wallet-chooser")).toHaveCount(0);
  });

  test("Solana wallets show their own logos from the Wallet Standard registry", async ({ page }) => {
    await stubSolWallets(page, { registry: true });
    await page.goto("/");
    await hydrated(page, "connect-wallet"); // a click or key press before React hydrates the control does nothing
    await page.getByTestId("connect-wallet").click();
    for (const id of ["phantom", "solflare", "backpack"] as const) {
      const img = page.getByTestId(`wallet-option-solana-${id}`).locator("img");
      await expect(img).toHaveAttribute("src", ICON[id]);
    }
    await expect(page.locator('.chooser-item [data-fallback="yes"]')).toHaveCount(0);
  });

  test("a wallet the registry does not list gets the wallet icon in place of a logo", async ({ page }) => {
    await stubSolWallets(page, { registry: false });
    await page.goto("/");
    await hydrated(page, "connect-wallet"); // a click or key press before React hydrates the control does nothing
    await page.getByTestId("connect-wallet").click();
    await expect(page.getByTestId("wallet-option-solana-phantom").locator("img")).toHaveCount(0);
    await expect(page.getByTestId("wallet-option-solana-phantom").locator('[data-fallback="yes"]')).toBeVisible();
  });

  test("an icon that is not a data-URI image is ignored", async ({ page }) => {
    await stubSolWallets(page, { registry: true, phantomIcon: "https://evil.example/logo.png" });
    await page.goto("/");
    await hydrated(page, "connect-wallet"); // a click or key press before React hydrates the control does nothing
    await page.getByTestId("connect-wallet").click();
    await expect(page.getByTestId("wallet-option-solana-phantom").locator('[data-fallback="yes"]')).toBeVisible();
    await expect(page.locator("img[src*='evil.example']")).toHaveCount(0);
    await expect(page.getByTestId("wallet-option-solana-solflare").locator("img")).toHaveAttribute("src", ICON.solflare);
  });
});

const NOW = Math.floor(Date.now() / 1000);
const days = (f: (i: number) => number | null) => Array.from({ length: 30 }, (_, i) => f(i));
const DATA = {
  ok: true, pools: [],
  totals: { tvlUsd: 52_340, volumeUsd24h: 1200, volumeUsd7d: 8400, volumeUsd30d: 31_000, volumeUsdAll: 31_000, feesUsd24h: 3.6, feesUsd7d: 25.2, feesUsd30d: 93, feesUsdAll: 93, swapCount: 120 },
  dailyVolumeUsd: days((i) => 1000 + i * 100), dailyFeesUsd: days(() => 1), dailyTvlUsd: days((i) => 50_000 + i * 80),
  laneSplit: null,
  recent: [{ time: NOW - 180, poolId: 30, pair: "USDC / SOL", tier: "0.30%", kind: "swap", lane: "solana", status: "success", amountA: 10, symbolA: "USDC", amountB: 0.054, symbolB: "SOL", usdValue: 10, trader: "HKQM…Zmw7", signature: "sig1", evmTxHash: null }],
  indexedThrough: null, indexedSinceBlockTime: NOW - 30 * 86_400, truncated: false, generatedAt: NOW,
};

test.describe("Charts and Analytics", () => {
  test("hovering a bar names its day and volume; leaving hides it", async ({ page }) => {
    await page.route("**/api/analytics*", (r) => r.fulfill({ status: 200, json: DATA }));
    await page.goto("/analytics");
    const bars = page.getByTestId("bars-chart");
    await expect(bars).toBeVisible({ timeout: 20_000 });
    await bars.scrollIntoViewIfNeeded();
    const box = (await bars.boundingBox())!;
    await page.mouse.move(box.x + box.width - 3, box.y + box.height / 2); // the last bar: today
    const tip = bars.getByTestId("chart-tip");
    await expect(tip).toBeVisible();
    const today = new Date(Math.floor(NOW / 86_400) * 86_400 * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
    await expect(tip).toContainText(today);
    await expect(tip).toContainText("$3.9K"); // 1000 + 29 * 100
    await page.mouse.move(box.x + 2, box.y + box.height / 2); // the first bar of the window
    await expect(tip).not.toContainText("$3.9K");
    await page.mouse.move(5, 5);
    await expect(page.getByTestId("chart-tip")).toHaveCount(0);
  });

  test("hovering the TVL chart names the day and the value", async ({ page }) => {
    await page.route("**/api/analytics*", (r) => r.fulfill({ status: 200, json: DATA }));
    await page.goto("/analytics");
    const area = page.getByTestId("area-chart");
    await expect(area).toBeVisible({ timeout: 20_000 });
    await area.scrollIntoViewIfNeeded();
    const box = (await area.boundingBox())!;
    await page.mouse.move(box.x + 1, box.y + box.height / 2);
    await expect(area.getByTestId("chart-tip")).toContainText("$50.0K"); // the first day: 50,000
  });

  test("hovering the pool page's volume chart shows dollars and the day", async ({ page }) => {
    const pools = await (await page.request.get("/api/pools")).json().catch(() => null);
    const id = pools?.pools?.[0]?.poolId ?? 30;
    const body = { ...DATA, pools: [{ poolId: id, volumeUsd30d: 31_000, volumeUsd24h: 1200, feesUsd24h: 3.6, aprPct: 5, dailyVolumeUsd: days((i) => 1000 + i * 100) }] };
    await page.route("**/api/analytics*", (r) => r.fulfill({ status: 200, json: body }));
    await page.goto(`/pools/${id}`);
    const area = page.getByTestId("area-chart");
    await expect(area).toBeVisible({ timeout: 20_000 });
    await area.scrollIntoViewIfNeeded();
    const box = (await area.boundingBox())!;
    await page.mouse.move(box.x + box.width - 3, box.y + box.height / 2);
    const tip = area.getByTestId("chart-tip");
    const today = new Date(Math.floor(NOW / 86_400) * 86_400 * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
    await expect(tip).toContainText("$3.9K");
    await expect(tip).toContainText(today);
    await page.screenshot({ path: process.env.SHARED_SHOTS ? `${process.env.SHARED_SHOTS}/pool-detail-hover.png` : undefined });
  });

  test("a failed read shows Try again, and Try again loads the page", async ({ page }) => {
    await page.route("**/api/analytics*", (r) => r.fulfill({ status: 500, json: { ok: false, error: "boom" } }));
    await page.goto("/analytics");
    await expect(page.getByTestId("analytics-error")).toBeVisible({ timeout: 20_000 });
    await page.unroute("**/api/analytics*");
    await page.route("**/api/analytics*", (r) => r.fulfill({ status: 200, json: DATA }));
    await page.getByTestId("analytics-retry").click();
    await expect(page.getByTestId("tvl-now")).toHaveText("$52.3K", { timeout: 20_000 });
    await expect(page.getByTestId("analytics-error")).toHaveCount(0);
  });

  test("with every /api call failing the page says so, and recovers when the network is back", async ({ page }) => {
    await page.route("**/api/**", (r) => r.abort());
    await page.goto("/analytics");
    await expect(page.getByTestId("analytics-error")).toBeVisible({ timeout: 20_000 });
    await page.unroute("**/api/**");
    await page.route("**/api/analytics*", (r) => r.fulfill({ status: 200, json: DATA }));
    await expect(page.getByTestId("tvl-now")).toHaveText("$52.3K", { timeout: 30_000 });
  });
});
