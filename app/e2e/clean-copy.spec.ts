/**
 * clean-copy.spec.ts — the app reads like a finished product.
 *
 * With the farm switch off (the mainnet default) no page mentions farms, staking
 * LP or RDX. On every page, no builder vocabulary (lane, on-chain, indexed,
 * provenance, scan) shows. /api/env is mocked; the other switches stay on.
 */
import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";

const PAGES = [
  { path: "/", name: "Swap", ready: (p: Page) => p.getByTestId("swap-card") },
  { path: "/pools", name: "Pools", ready: (p: Page) => p.getByTestId("pool-row").first() },
  { path: "/pools/30", name: "Pool detail", ready: (p: Page) => p.getByTestId("pool-chart") },
  { path: "/positions", name: "Positions", ready: (p: Page) => p.getByRole("heading", { name: "Your positions" }) },
  { path: "/analytics", name: "Analytics", ready: (p: Page) => p.getByRole("heading", { name: "Analytics" }) },
];

async function farmOff(page: Page) {
  await page.route("**/api/env", (r) =>
    r.fulfill({ json: { features: { swap: "on", liquidity: "on", "create-pool": "on", clmm: "on", orders: "on", farm: "off" } } }),
  );
}

async function visibleText(page: Page, path: string, ready: (p: Page) => ReturnType<Page["locator"]>) {
  await page.goto(path);
  await expect(ready(page)).toBeVisible({ timeout: 20_000 });
  await page.waitForLoadState("networkidle");
  return (await page.evaluate(() => document.body.innerText)).toLowerCase();
}

test.describe("clean copy", () => {
  for (const pg of PAGES) {
    test(`${pg.name}: farm off → no farm, staking or RDX text`, async ({ page }) => {
      await farmOff(page);
      const text = await visibleText(page, pg.path, pg.ready);
      expect(text).not.toMatch(/\brdx\b/);
      expect(text).not.toMatch(/\bfarm/);
      expect(text).not.toMatch(/\bstak(e|ing)\b/);
    });

    test(`${pg.name}: no lane, on-chain, indexed, provenance or scan wording`, async ({ page }) => {
      await farmOff(page);
      const text = await visibleText(page, pg.path, pg.ready);
      expect(text).not.toMatch(/\blanes?\b/);
      expect(text).not.toMatch(/on-?chain/);
      expect(text).not.toMatch(/\bindex(ed|er)\b/);
      expect(text).not.toMatch(/provenance/);
      expect(text).not.toMatch(/\bscan/);
    });
  }
});
