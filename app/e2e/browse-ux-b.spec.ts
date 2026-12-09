/**
 * browse-ux-b.spec.ts — the browse screens, look items and bugs: the Pools table on a phone, the row actions, "Pools you
 * created", Find a pool and the create forms, Positions. /api/pools, /api/price and the wallet are mocked. SCREEN_SHOTS names a folder for
 * screenshots of each screen in the three looks, at 1280 and 390 px.
 */
import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { pickToken, lookShot } from "./helpers";

interface Tier { pairId: string; pairName: string; poolId: number; tier: string; bps: number; program: string; swapState: string }

async function mockPools(page: Page) {
  const chains = (await (await page.request.get("/api/chains", { maxRetries: 3 })).json()) as { chainId: string; dex: { tiers: Tier[] } }[];
  const ts = chains.find((x) => x.chainId === "200010")!.dex.tiers;
  await page.route((url) => url.pathname === "/api/pools", (route) => route.fulfill({
    json: {
      ok: true, snapshotAgeMs: 100,
      pools: ts.map((t) => ({
        pairId: t.pairId, pairName: t.pairName, poolId: t.poolId, tier: t.tier, bps: t.bps, program: t.program, swapState: t.swapState,
        reserveA: "200000000", reserveB: "1000000000", lpSupply: "400000000", feesAccruedA: "0", feesAccruedB: "0",
        decimalsA: 6, decimalsB: 9, symbolA: "USDC", symbolB: "SOL",
      })),
    },
  }));
}

const MY_POOL = {
  kind: "simple", pool: "HGRCDDbxWKuT4h1We4tLxULh6d1o7cSHkYXKq6dVMuLm", program: "6uGAEN6UJgJUcDoUNHtGQoGwcSRSx4nEBtsYtfkhyaey",
  mintA: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU", mintB: "So11111111111111111111111111111111111111112",
  symbolA: "tRDA", symbolB: "tRDB", decimalsA: 6, decimalsB: 9, vaultA: "", vaultB: "", feeBps: 30, tier: "0.30%", createdSig: "5abc", createdAt: Date.UTC(2026, 10, 3),
};

const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test.describe("Pools table and rows", () => {
  test("on a phone the table fits: Pool, TVL and the actions show, the rest sits under the pool name", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockPools(page);
    await page.goto("/pools");
    const row = page.getByTestId("pool-row").first();
    await expect(row).toBeVisible({ timeout: 20_000 });
    const sc = await page.getByTestId("pools-scroll").evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
    expect(sc.sw).toBeLessThanOrEqual(sc.cw + 1);
    await expect(page.getByTestId("pools-scroll-cue")).toHaveCount(0);
    await expect(row.getByTestId("pool-row-tvl")).toBeVisible();
    await expect(row.getByTestId("pool-row-swap")).toBeVisible();
    await expect(row.getByTestId("pool-row-add")).toBeHidden(); // the row itself opens the pool page
    await expect(row.locator(".pool-meta")).toContainText("0.05%");
    expect(await noOverflow(page)).toBe(true);
    await lookShot(page, "browse-pools-b");
  });

  test("every row ends in the same two actions: Swap, and Add", async ({ page }) => {
    await mockPools(page);
    await page.goto("/pools");
    const row = page.getByTestId("pool-row").first();
    await expect(row).toBeVisible({ timeout: 20_000 });
    await expect(row.getByTestId("pool-row-add")).toHaveAttribute("href", /^\/pools\/\d+$/);
    await expect(row.getByTestId("pool-row-swap")).toHaveText("Swap");
    const clmm = page.getByTestId("clmm-pool-row").first();
    if (await clmm.count()) {
      await expect(clmm.getByTestId("clmm-row-add")).toHaveAttribute("href", /^\/clmm\?pool=/);
      await expect(clmm).not.toContainText("provide");
    }
  });

  test("with Create pool on it is the filled button, Find a pool the quiet one", async ({ page }) => {
    await mockPools(page);
    await page.goto("/pools");
    await expect(page.getByTestId("create-pool-toggle")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("create-pool-toggle")).not.toHaveClass(/ghost/);
    await expect(page.getByTestId("find-pool-toggle")).toHaveClass(/ghost/);
  });
});

test.describe("Pools you created", () => {
  const seed = async (page: Page) => page.addInitScript((e) => window.localStorage.setItem("rome-dex:my-pools", JSON.stringify([e])), MY_POOL);

  test("reserves name their token, actions are labelled buttons, Created is a date", async ({ page }) => {
    await seed(page);
    await page.goto("/pools");
    const row = page.getByTestId("my-pool-row");
    await expect(row).toHaveCount(1);
    await expect(page.getByTestId("my-pool-reserves")).toContainText("tRDA");
    await expect(page.getByTestId("my-pool-reserves")).toContainText("tRDB");
    await expect(page.getByTestId("my-pool-created")).toHaveText("Nov 3");
    await expect(page.getByTestId("my-pool-trade")).toHaveText("Trade");
    await expect(page.getByTestId("my-pool-forget")).toHaveText("Forget");
    await lookShot(page, "browse-mypools");
  });

  test("on a phone the row actions are on screen with no sideways scroll", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await seed(page);
    await page.goto("/pools");
    const row = page.getByTestId("my-pool-row");
    await expect(row).toHaveCount(1);
    for (const id of ["my-pool-trade", "my-pool-forget"]) {
      const b = (await page.getByTestId(id).boundingBox())!;
      expect(b.x + b.width).toBeLessThanOrEqual(391);
    }
    const sc = await page.getByTestId("my-pools").locator(".my-pools-card").evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
    expect(sc.sw).toBeLessThanOrEqual(sc.cw + 1);
    await expect(row).toContainText("Simple · 0.30%");
    await lookShot(page, "browse-mypools-phone");
  });
});

test.describe("Find a pool and the create form", () => {
  test("the Find panel is as wide as the Create panel and its heading is spaced", async ({ page }) => {
    await mockPools(page);
    await page.goto("/pools");
    await page.getByTestId("find-pool-toggle").click();
    const find = page.getByTestId("find-pool-panel");
    await expect(find).toBeVisible();
    const fw = (await find.boundingBox())!.width;
    const heads = find.locator(".rowhead .side");
    const a = (await heads.nth(0).boundingBox())!, b = (await heads.nth(1).boundingBox())!;
    expect(b.x - (a.x + a.width)).toBeGreaterThanOrEqual(8);
    await page.getByTestId("create-pool-toggle").click();
    await page.getByTestId("choose-simple").click();
    const cw = (await page.getByTestId("create-pool-panel").boundingBox())!.width;
    expect(Math.abs(fw - cw)).toBeLessThanOrEqual(1);
    await lookShot(page, "browse-create-simple");
  });

  test("the Find panel heading keeps its words apart on a phone", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockPools(page);
    await page.goto("/pools");
    await page.getByTestId("find-pool-toggle").click();
    await expect(page.getByTestId("find-pool-panel")).toContainText(/Find a pool\s*by tokens/i);
    const heads = page.getByTestId("find-pool-panel").locator(".rowhead .side");
    const a = (await heads.nth(0).boundingBox())!, b = (await heads.nth(1).boundingBox())!;
    // Side by side with a gap, or one under the other: never touching.
    expect(b.y >= a.y + a.height - 1 || b.x - (a.x + a.width) >= 8).toBe(true);
    await lookShot(page, "browse-find");
  });

  test("a picked token shows no 'decimals' label", async ({ page }) => {
    await mockPools(page);
    await page.goto("/pools");
    await page.getByTestId("find-pool-toggle").click();
    await pickToken(page, "find-token-a", "USDC");
    await expect(page.getByTestId("find-token-a-name")).toContainText("USDC");
    await expect(page.getByTestId("find-pool-panel")).not.toContainText(/decimals/i);
  });

  test("the 'Connect a wallet' note has room above the first token", async ({ page }) => {
    await mockPools(page);
    await page.goto("/pools");
    await page.getByTestId("create-pool-toggle").click();
    await page.getByTestId("choose-simple").click();
    const note = (await page.getByTestId("create-pool-connect").boundingBox())!;
    const label = (await page.getByTestId("create-pool-panel").getByText("First token", { exact: true }).boundingBox())!;
    expect(label.y - (note.y + note.height)).toBeGreaterThanOrEqual(14);
  });

  test("the type chooser titles are drawn in the text colour", async ({ page }) => {
    await mockPools(page);
    await page.goto("/pools");
    await page.getByTestId("create-pool-toggle").click();
    const t = page.getByTestId("choose-simple").locator("b").first();
    const [title, ink] = await Promise.all([t.evaluate((e) => getComputedStyle(e).color), page.evaluate(() => { const s = document.createElement("span"); s.style.color = "var(--ink)"; document.body.appendChild(s); const c = getComputedStyle(s).color; s.remove(); return c; })]);
    expect(title).toBe(ink);
    await lookShot(page, "browse-create-chooser");
  });
});


test.describe("Positions", () => {
  test("no wallet: both tiles read a dash and one card asks to connect, never zeros", async ({ page }) => {
    await mockPools(page);
    await page.goto("/positions");
    await expect(page.getByTestId("positions-total")).toHaveText("—", { timeout: 20_000 });
    const tiles = page.locator(".stats .stat");
    await expect(tiles).toHaveCount(2);
    await expect(tiles.first()).not.toContainText("across");
    await expect(page.getByTestId("positions-count")).toHaveText("—");
    await expect(page.locator(".stats")).not.toContainText("No wallet"); // the address belongs to the top bar
    await expect(page.locator(".card", { hasText: "Connect a wallet to see your positions." })).toHaveCount(1);
    await expect(page.locator("main, body").first()).not.toContainText("No LP positions");
    await expect(page.getByTestId("open-orders-connect")).toHaveText("Connect a wallet to see your open orders.");
    await expect(page.getByTestId("open-orders-empty")).toHaveCount(0);
    expect(await noOverflow(page)).toBe(true);
    await lookShot(page, "browse-positions");
  });
});
