/**
 * pools.spec.ts — Pools table.
 *
 * Stat tiles render, the table has ≥1 live row carrying a fee-tier badge,
 * and clicking a row navigates to /pools/<id>.
 */
import { test, expect } from "./fixtures";
import { pickChain } from "./helpers";

test.describe("Pools screen", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/pools");
    await expect(page.getByRole("heading", { name: "Pools" })).toBeVisible();
  });

  test("stat tiles render", async ({ page }) => {
    const tiles = page.locator(".stats .stat");
    await expect(tiles).toHaveCount(4);
    await expect(page.locator(".stats")).toContainText("TVL");
    await expect(page.locator(".stats")).toContainText("24h Vol");
    await expect(page.locator(".stats")).toContainText("Pools");
    // no explaining sub-line under a figure: a note goes in a tooltip
    await expect(page.locator(".stats .stat .sub")).toHaveCount(0);
  });

  test("table renders ≥1 live pool row with a tier badge and no access column", async ({ page }) => {
    // Rows hydrate after /api/pools resolves.
    const rows = page.getByTestId("pool-row");
    await expect(rows.first()).toBeVisible({ timeout: 15_000 });
    const count = await rows.count();
    expect(count).toBeGreaterThanOrEqual(1);

    const first = rows.first();
    await expect(first.locator(".badge.tier")).toBeVisible();
    await expect(page.locator("table.tbl thead")).not.toContainText("Access");
  });

  // Hadrian (the default chain) carries only USDC/SOL since the canonical fresh stack (the USDC-ETH pool was abandoned); Esquiline lists both.
  test("table shows BOTH pairs (USDC/SOL and USDC/ETH)", async ({ page }) => {
    await pickChain(page, "121212");
    const rows = page.getByTestId("pool-row");
    await expect(rows.first()).toBeVisible({ timeout: 15_000 });
    const table = page.locator("table.tbl");
    await expect(table).toContainText("SOL / USDC");
    await expect(table).toContainText("ETH / USDC");
  });

  test("clicking a row navigates to /pools/<poolId>", async ({ page }) => {
    const rows = page.getByTestId("pool-row");
    await expect(rows.first()).toBeVisible({ timeout: 15_000 });
    await rows.first().click();
    await expect(page).toHaveURL(/\/pools\/\d+$/);
    // Landed on a detail page with a liquidity panel.
    await expect(page.getByTestId("liquidity-panel")).toBeVisible({ timeout: 15_000 });
  });
});
