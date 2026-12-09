/**
 * theme.spec.ts — the "theme" feature switch: the Rome app's light and dark look and the Light / System / Dark choice.
 * /api/env is mocked, so this runs against any server of playwright.config.ts.
 *   off: today's dark look, no choice shown, nothing applied (even if an earlier visit remembered the switch on).
 *   on : the choice switches light and dark, System follows the computer, the choice survives a reload, and the theme is on the page
 *        before the switch has even been fetched (no flash of the wrong theme).
 */
import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { connectWallet } from "./helpers";

const DARK_TODAY = "rgb(19, 1, 23)"; // --ground of globals.css
const LIGHT_CANVAS = "rgb(240, 238, 233)"; // --ground, light (Cream): #F0EEE9 (theme.css)
const DARK_CANVAS = "rgb(10, 4, 33)"; // --ground, dark (Aurora): #0A0421 (theme.css)

const MOCK_EOA = "0x1111222233334444555566667777888899990000";
const ETH_SCRIPT = `
  window.ethereum = {
    isMetaMask: true,
    request: async ({ method }) => {
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return ['${MOCK_EOA}'];
      if (method === 'eth_chainId') return '0x30D4A';
      if (method === 'net_version') return '200010';
      return null;
    },
    on: () => {}, removeListener: () => {},
  };
`;

async function serve(page: Page, theme: "on" | "off" | "missing") {
  const features: Record<string, string> = { swap: "on" };
  if (theme !== "missing") features.theme = theme;
  await page.route("**/api/env", (r) => r.fulfill({ json: { features } }));
}

const bg = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const attr = (page: Page) => page.evaluate(() => document.documentElement.getAttribute("data-rome-theme"));
const stored = (page: Page) => page.evaluate(() => localStorage.getItem("rome-dex-theme"));

test.describe("theme switch off (today's look)", () => {
  for (const theme of ["off", "missing"] as const) {
    test(`switch ${theme}: no choice shown, nothing applied, today's colours`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: "light" }); // a light computer must not change anything
      await serve(page, theme);
      await page.goto("/");
      await expect(page.getByTestId("swap-card")).toBeVisible();
      await expect(page.getByTestId("theme-button")).toHaveCount(0);
      await expect(page.getByTestId("theme-row")).toHaveCount(0);
      expect(await attr(page)).toBeNull();
      expect(await page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(false);
      expect(await bg(page)).toBe(DARK_TODAY);
      expect(await page.evaluate(() => getComputedStyle(document.querySelector("h2, h3, .swap-stage-title") ?? document.body).fontFamily)).not.toMatch(/Serif/);
    });
  }

  test("an earlier visit that saw the switch on is undone once the switch is off", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("rome-dex-theme-on", "1");
      localStorage.setItem("rome-dex-theme", JSON.stringify({ state: { preference: "light" }, version: 0 }));
    });
    await serve(page, "off");
    await page.goto("/");
    await expect(page.getByTestId("swap-card")).toBeVisible();
    await expect.poll(() => attr(page)).toBeNull();
    expect(await bg(page)).toBe(DARK_TODAY);
    expect(await page.evaluate(() => localStorage.getItem("rome-dex-theme-on"))).toBeNull();
  });

  test("the account menu has no theme row", async ({ page }) => {
    await page.addInitScript(ETH_SCRIPT);
    await serve(page, "off");
    await page.goto("/");
    await connectWallet(page, "evm");
    await page.getByTestId("wallet-account").click();
    await expect(page.getByTestId("account-menu")).toBeVisible();
    await expect(page.getByTestId("theme-choice")).toHaveCount(0);
  });
});

test.describe("theme switch on", () => {
  test("the toggle switches light and dark, with the Rome app's colours", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await serve(page, "on");
    await page.goto("/");
    await expect(page.getByTestId("swap-card")).toBeVisible();
    await expect.poll(() => attr(page)).toBe("light");
    expect(await bg(page)).toBe(LIGHT_CANVAS);
    // the one loud primary (the plum gradient on light), Rome serif on titles
    expect(await page.getByTestId("connect-wallet").evaluate((el) => getComputedStyle(el).backgroundImage)).toContain("linear-gradient");
    await page.goto("/pools");
    expect(await page.locator("h2").first().evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/Untitled Serif/);

    await page.getByTestId("theme-button").click();
    await expect(page.getByTestId("theme-choice")).toBeVisible();
    await page.getByTestId("theme-dark").click();
    await expect.poll(() => attr(page)).toBe("dark");
    expect(await bg(page)).toBe(DARK_CANVAS);
    expect(await page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(true);
    await page.getByTestId("theme-light").click();
    await expect.poll(() => attr(page)).toBe("light");
    expect(await page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(false);
  });

  test("System follows the computer, live", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await serve(page, "on");
    await page.goto("/");
    await expect.poll(() => attr(page)).toBe("dark");
    await expect(page.getByTestId("theme-button")).toBeVisible();
    await page.emulateMedia({ colorScheme: "light" });
    await expect.poll(() => attr(page)).toBe("light");
    // an explicit choice stops following it
    await page.getByTestId("theme-button").click();
    await page.getByTestId("theme-dark").click();
    await page.emulateMedia({ colorScheme: "light" });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.emulateMedia({ colorScheme: "light" });
    expect(await attr(page)).toBe("dark");
  });

  test("the choice is remembered over a reload", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await serve(page, "on");
    await page.goto("/");
    await page.getByTestId("theme-button").click();
    await page.getByTestId("theme-dark").click();
    await expect.poll(() => stored(page)).toContain('"dark"');
    await page.reload();
    await expect.poll(() => attr(page)).toBe("dark");
    await page.getByTestId("theme-button").click();
    await expect(page.getByTestId("theme-dark")).toHaveAttribute("aria-pressed", "true");
    // back to System
    await page.getByTestId("theme-system").click();
    await expect.poll(() => attr(page)).toBe("light");
  });

  test("no flash: the theme is on the page before the switch is fetched and before the page hydrates", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("rome-dex-theme-on", "1");
      localStorage.setItem("rome-dex-theme", JSON.stringify({ state: { preference: "dark" }, version: 0 }));
    });
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => { release = r; });
    await page.route("**/api/env", async (r) => { await held; await r.fulfill({ json: { features: { swap: "on", theme: "on" } } }); });
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    // /api/env has not answered, so nothing React runs could have set this: it is the head script
    expect(await attr(page)).toBe("dark");
    expect(await bg(page)).toBe(DARK_CANVAS);
    release();
    await expect.poll(() => attr(page)).toBe("dark");
  });

  test("the header holds: the theme button fits at 1231 px, the menu takes over below it, nothing scrolls sideways", async ({ page }) => {
    await serve(page, "on");
    for (const width of [1231, 1360]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/");
      await expect(page.getByTestId("theme-button")).toBeVisible();
      await expect(page.getByTestId("menu-button")).toBeHidden();
      const b = await page.getByTestId("connect-wallet").boundingBox();
      expect(b!.x + b!.width, `connect wallet at ${width}`).toBeLessThanOrEqual(width - 16);
      const tops = await page.locator(".tabs a").evaluateAll((els) => new Set(els.map((e) => Math.round(e.getBoundingClientRect().top))).size);
      expect(tops, `tabs on one line at ${width}`).toBe(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    for (const width of [1230, 1161]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/");
      await expect(page.getByTestId("menu-button")).toBeVisible();
      await expect(page.getByTestId("theme-button")).toBeHidden();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.getByTestId("menu-button").click();
      await expect(page.locator("#site-menu").getByTestId("theme-choice")).toBeVisible();
    }
  });

  test("the account menu carries the choice (connected), the header menu carries it on a phone", async ({ page }) => {
    await page.addInitScript(ETH_SCRIPT);
    await serve(page, "on");
    await page.goto("/");
    await connectWallet(page, "evm");
    await expect(page.getByTestId("theme-button")).toHaveCount(0); // the account menu has it now
    await page.getByTestId("wallet-account").click();
    await expect(page.getByTestId("account-menu").getByTestId("theme-choice")).toBeVisible();
    await page.getByTestId("account-menu").getByTestId("theme-dark").click();
    await expect.poll(() => attr(page)).toBe("dark");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId("menu-button").click();
    await expect(page.locator("#site-menu").getByTestId("theme-choice")).toBeVisible();
  });
});
