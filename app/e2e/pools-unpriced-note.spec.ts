/**
 * pools-unpriced-note.spec.ts — a locked-in-pools total that leaves pools out says so. The stub's two concentrated pools
 * (mSOL/SOL and tRDA/tRDB) have no oracle price, so the total is partial and the Pools tile (theme on or off) and the swap lead
 * (theme on) name how many are not counted.
 */
import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";

const NOTE = "2 pools without a price not counted";
const themeOn = process.env.E2E_THEME === "on";

// The stub has no indexer database, so the swap lead (which waits for the 24 h figures) gets a small analytics answer; pools and prices are the stub's own.
async function withAnalytics(page: Page) {
  const zero = { tvlUsd: 0, volumeUsd24h: 1200, volumeUsd7d: 0, volumeUsd30d: 0, volumeUsdAll: 0, feesUsd24h: 3, feesUsd7d: 0, feesUsd30d: 0, feesUsdAll: 0, swapCount: 0 };
  await page.route("**/api/analytics*", (r) => r.fulfill({ json: { ok: true, generatedAt: Date.now(), pools: [], totals: zero, dailyVolumeUsd: [], dailyFeesUsd: [], dailyTvlUsd: [], laneSplit: { evmSwaps: 0, solSwaps: 0, evmVolumeUsd: 0, solVolumeUsd: 0 }, recent: [] } }));
}

test("Pools: the locked tile says how many pools are not counted", async ({ page }) => {
  await page.goto("/pools");
  await expect(page.getByTestId("clmm-pool-row").first()).toBeVisible({ timeout: 20_000 });
  // the note is a tooltip on the figure (hover, and focus for the keyboard), not a line under it
  await expect(page.locator(".pools-stats .sub")).toHaveCount(0);
  const tile = page.getByTestId("pools-tvl").locator("xpath=ancestor::*[contains(@class,'tip')][1]");
  await expect(async () => {
    await page.mouse.move(0, 0); // enter the tile afresh: the note may have arrived while the pointer was already over it
    await tile.hover();
    await expect(page.getByTestId("tooltip")).toHaveText(NOTE, { timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
  await page.mouse.move(0, 0);
  await expect(page.getByTestId("tooltip")).toHaveCount(0);
  await tile.focus();
  await expect(page.getByTestId("tooltip")).toHaveText(NOTE);
  // the pools it leaves out are the ones whose own row shows a dash
  const dashes = (await page.getByTestId("clmm-row-tvl").allTextContents()).filter((t) => t === "—").length;
  expect(dashes).toBe(2);
});

test.describe("swap lead", () => {
  test.skip(!themeOn, "the swap lead shows only with the theme on (E2E_THEME=on)");

  test("the same note is a tooltip on the locked figure, and agrees with the Pools tile; the traded figure says simple pools only", async ({ page }) => {
    await withAnalytics(page);
    await page.goto("/");
    await expect(page.getByTestId("lead-facts")).toHaveAttribute("data-ready", "true", { timeout: 20_000 });
    await expect(page.getByTestId("lead-note")).toHaveCount(0);
    expect(await page.getByTestId("lead-tvl").textContent()).toMatch(/^≈? ?\$/);
    const tvl = page.getByTestId("lead-tvl").locator("xpath=..");
    await tvl.hover();
    await expect(page.getByTestId("tooltip")).toHaveText(NOTE);
    await page.mouse.move(0, 0);
    await tvl.focus();
    await expect(page.getByTestId("tooltip")).toHaveText(NOTE);
    const vol = page.getByTestId("lead-volume").locator("xpath=..");
    await vol.focus();
    await expect(page.getByTestId("tooltip")).toHaveText("Simple pools only");
    await page.goto("/pools");
    await expect(page.getByTestId("pools-tvl")).not.toHaveText("—", { timeout: 20_000 });
    await expect(page.getByTestId("pools-tvl").locator("xpath=ancestor::*[contains(@class,'tip')][1]")).toBeVisible();
  });

  for (const [width, height] of [[1440, 900], [390, 844]]) {
    test(`a partial total keeps the facts on one line and the card in place (${width}x${height})`, async ({ page }) => {
      await withAnalytics(page);
      await page.setViewportSize({ width, height });
      await page.goto("/");
      const facts = page.getByTestId("lead-facts");
      const card = page.getByTestId("swap-card");
      await expect(card).toBeVisible({ timeout: 20_000 });
      const before = (await card.boundingBox())!.y;
      const room = (await facts.boundingBox())!.height;
      await expect(facts).toHaveAttribute("data-ready", "true", { timeout: 20_000 });
      expect((await card.boundingBox())!.y, "the card's top, before vs after the figures").toBe(before);
      expect((await facts.boundingBox())!.height, "the line keeps its height").toBe(room);
      expect(room).toBeLessThan(30);
      expect(await facts.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      const btn = (await page.getByTestId("swap-btn").boundingBox())!;
      if (width < 500) expect(btn.y + btn.height).toBeLessThanOrEqual(height);
    });
  }
});
