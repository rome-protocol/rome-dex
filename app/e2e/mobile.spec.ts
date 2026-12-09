/**
 * mobile.spec.ts — phone and tablet width. No page scrolls sideways at 360, 400, 402, 430, 768, 900, 1000 and 1024 px (the real chains
 * config, so the chain switcher is in the header; every feature on), and the header's menu button opens the page links.
 */
import { type Locator, type Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { ROUTES, evmRpcHandler, hydrated } from "./helpers";

const chain = (chainId: string, name: string) => ({
  chainId, name, evmRpc: "https://e1/", solanaRpc: "https://s1/", solanaCluster: "devnet", explorerBase: `https://x${chainId}/tx`,
  romeEvmProgramId: "R1", oracle: { feeds: {} }, dex: { dexProgram: "D1", tiers: [] },
});

// Two chains, for the connected-wallet test: the longest chain name the header has to hold, next to the wallet pill.
async function twoChains(page: Page) {
  await page.route("**/api/chains", (r) => r.fulfill({ status: 200, json: [chain("200010", "Hadrian"), chain("121212", "Esquiline")] }));
  await page.route((u) => u.hostname === "e1", evmRpcHandler({ unknown: "error" })); // the made-up chains' EVM RPC (the page reads the priority fee from it): fixed answers, nothing leaves the machine
}

// What each page shows once its own content has loaded in, so the width is measured on the real page.
const READY: Record<string, (page: Page) => Locator> = {
  "/": (p) => p.getByTestId("swap-card"),
  "/pools": (p) => p.getByTestId("pool-row").first(),
  "/pools/30": (p) => p.getByTestId("pool-chart"),
  "/clmm": (p) => p.getByTestId("clmm-pool-card"),
  "/positions": (p) => p.getByRole("heading", { name: "Your positions" }),
  "/farms": (p) => p.getByRole("heading", { name: "Farms" }),
  "/analytics": (p) => p.getByRole("heading", { name: "Analytics" }),
};

for (const width of [360, 400, 402, 430, 768, 900, 1000, 1024]) {
  test.describe(`${width} px wide`, () => {
    test.use({ viewport: { width, height: 860 } });
    for (const r of ROUTES) {
      test(`${r.name} does not scroll sideways`, async ({ page }) => {
        await page.goto(r.path);
        await expect(page.getByTestId("menu-button")).toBeVisible();
        await expect(page.getByTestId("connect-wallet")).toBeVisible();
        await expect(READY[r.path](page).first()).toBeVisible({ timeout: 20_000 });
        await page.waitForLoadState("networkidle");
        const m = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }));
        expect(m.scroll).toBeLessThanOrEqual(m.inner);
        // the page keeps its top and bottom padding (a `.wrap` padding shorthand once zeroed it at phone width)
        expect(await page.locator(".page").first().evaluate((e) => getComputedStyle(e).paddingTop)).toBe("28px");
        // "Connect wallet" stays on one line inside its pill
        expect(await page.getByTestId("connect-wallet").evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getClientRects().length; })).toBe(1);
        // the header controls stay inside the screen
        for (const id of ["connect-wallet", "menu-button", "chain-switcher"]) {
          const b = await page.getByTestId(id).boundingBox();
          expect(b, id).not.toBeNull();
          expect(b!.x + b!.width, id).toBeLessThanOrEqual(width);
        }
      });
    }
  });
}

test.describe("the menu on a phone", () => {
  test.use({ viewport: { width: 400, height: 860 } });

  test("the tabs are hidden, the button opens the same links and a link navigates and closes it", async ({ page }) => {
    await page.goto("/");
    await hydrated(page, "menu-button");
    await expect(page.getByRole("tab")).toHaveCount(0);
    const btn = page.getByTestId("menu-button");
    await expect(btn).toHaveAttribute("aria-expanded", "false");
    await btn.click();
    await expect(btn).toHaveAttribute("aria-expanded", "true");
    const menu = page.getByRole("navigation", { name: "Pages" });
    await expect(menu).toBeVisible();
    for (const label of ["Swap", "Pools", "CLMM", "Positions", "Farms", "Analytics"]) await expect(menu.getByRole("link", { name: label, exact: true })).toBeVisible();
    await expect(menu.getByRole("link", { name: "Swap", exact: true })).toHaveAttribute("aria-current", "page");
    await menu.getByRole("link", { name: "Pools", exact: true }).click();
    await expect(page).toHaveURL(/\/pools$/);
    await expect(menu).toHaveCount(0);
    await expect(btn).toHaveAttribute("aria-expanded", "false");
  });

  test("on a phone held sideways every link of the open menu can be reached", async ({ page }) => {
    await page.setViewportSize({ width: 667, height: 375 });
    await page.goto("/");
    await hydrated(page, "menu-button");
    await page.getByTestId("menu-button").click();
    const menu = page.getByRole("navigation", { name: "Pages" });
    await expect(menu).toBeVisible();
    // the panel scrolls inside the screen instead of running below it
    const box = await menu.boundingBox();
    expect(box!.y + box!.height).toBeLessThanOrEqual(375);
    await menu.getByRole("link", { name: "Analytics", exact: true }).scrollIntoViewIfNeeded();
    await expect(menu.getByRole("link", { name: "Analytics", exact: true })).toBeInViewport();
  });

  test("Escape closes the menu and puts focus back on the button", async ({ page }) => {
    await page.goto("/");
    await hydrated(page, "menu-button");
    const btn = page.getByTestId("menu-button");
    await btn.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("navigation", { name: "Pages" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("navigation", { name: "Pages" })).toHaveCount(0);
    await expect(btn).toBeFocused();
  });

  test("a click outside the menu closes it", async ({ page }) => {
    await page.goto("/");
    await hydrated(page, "menu-button");
    await page.getByTestId("menu-button").click();
    await expect(page.getByRole("navigation", { name: "Pages" })).toBeVisible();
    await page.mouse.click(200, 800);
    await expect(page.getByRole("navigation", { name: "Pages" })).toHaveCount(0);
  });
});

for (const width of [360, 381, 384, 390, 393, 400, 431, 440, 445]) {
  test(`a connected wallet still fits the header at ${width} px with a 16 px right gutter`, async ({ page }) => {
    await page.setViewportSize({ width, height: 860 });
    await twoChains(page);
    await page.addInitScript(() => {
      const eoa = "0x1111222233334444555566667777888899990000";
      const provider = {
        request: async ({ method }: { method: string }) => (method === "eth_requestAccounts" || method === "eth_accounts" ? [eoa] : method === "eth_chainId" ? "0x30D4A" : method.startsWith("eth_") && method.includes("Fee") ? "0x0" : null),
        on: () => {}, removeListener: () => {},
      };
      (window as unknown as Record<string, unknown>).ethereum = provider;
    });
    await page.goto("/");
    await hydrated(page, "menu-button");
    await page.getByTestId("connect-wallet").click();
    await expect(page.getByTestId("wallet-account")).toBeVisible();
    await expect(page.getByTestId("chain-switcher")).toBeVisible(); // measure only after the chain switcher exists
    for (const id of ["wallet-account", "menu-button", "chain-switcher"]) {
      const b = await page.getByTestId(id).boundingBox();
      expect(b!.x + b!.width, id).toBeLessThanOrEqual(width - 16);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test("just above the menu width the tabs fit on one line", async ({ page }) => {
  // The menu starts under 1161 px: the Rome logo and the product name make the header wider than the old ROME text.
  await page.setViewportSize({ width: 1161, height: 800 });
  // With the "theme" switch on the header carries one more control and the menu starts at 1231 px (theme.spec.ts checks that); this is the width without it.
  await page.route("**/api/env", (r) => r.fulfill({ json: { features: { swap: "on", liquidity: "on", "create-pool": "on", clmm: "on", farm: "on", orders: "on", theme: "off" } } }));
  await page.goto("/");
  await hydrated(page, "menu-button");
  await expect(page.getByRole("tab")).toHaveCount(6);
  await expect(page.getByTestId("menu-button")).toBeHidden();
  const m = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }));
  expect(m.scroll).toBeLessThanOrEqual(m.inner);
  const lines = (sel: string) => page.locator(sel).evaluateAll((els) => els.map((e) => { const tops = new Set<number>(); for (const n of e.childNodes) { if (n.nodeType !== 3) continue; const r = document.createRange(); r.selectNodeContents(n); for (const c of r.getClientRects()) tops.add(Math.round(c.top)); } return tops.size; })); // the words only: an icon beside a word sits at its own height
  for (const n of await lines(".tabs a")) expect(n).toBe(1);
  for (const n of await lines('[data-testid="connect-wallet"]')) expect(n).toBe(1);
  const b = await page.getByTestId("connect-wallet").boundingBox();
  expect(b!.x + b!.width).toBeLessThanOrEqual(1161 - 28);
});

test("on a desktop the tabs show and there is no menu button", async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.goto("/");
  await hydrated(page, "menu-button");
  await expect(page.getByRole("tab")).toHaveCount(6);
  await expect(page.getByTestId("menu-button")).toBeHidden();
});
