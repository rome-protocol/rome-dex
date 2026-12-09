/**
 * chain-chip.spec.ts — the network in the phone header is readable: at 360, 390 and 430 px the chip ("Hadrian" with a small "testnet"
 * under it) is not cut off, sits clear of the Connect wallet and menu buttons, and nothing scrolls sideways. The default look and
 * the Rome theme, light and dark. /api/chains and /api/env are mocked, so this runs against any server of playwright.config.ts.
 * SHOTS=<dir> also saves a screenshot of the header per case.
 */
import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";

const chain = (chainId: string, name: string) => ({
  chainId, name, evmRpc: "https://e1/", solanaRpc: "https://s1/", solanaCluster: "devnet", explorerBase: `https://x${chainId}/tx`,
  romeEvmProgramId: "R1", oracle: { feeds: {} }, dex: { dexProgram: "D1", tiers: [] },
});

const LOOKS = [
  { name: "default", theme: "off", scheme: "dark" },
  { name: "rome-light", theme: "on", scheme: "light" },
  { name: "rome-dark", theme: "on", scheme: "dark" },
] as const;

async function open(page: Page, look: (typeof LOOKS)[number], chains: ReturnType<typeof chain>[]) {
  await page.emulateMedia({ colorScheme: look.scheme });
  await page.route("**/api/chains", (r) => r.fulfill({ status: 200, json: chains }));
  await page.route("**/api/env", (r) => r.fulfill({ json: { features: { swap: "on", theme: look.theme } } }));
  await page.goto("/");
  await expect(page.getByTestId("connect-wallet")).toBeVisible();
}

// Parts of the chip whose text is wider than their box (cut off or ellipsised).
const clippedParts = (page: Page) =>
  page.getByTestId("network-chip").evaluate((el) => [el, ...el.querySelectorAll("*")].filter((n) => n.scrollWidth > n.clientWidth + 0.5).length);

const pageScroll = (page: Page) => page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }));

for (const look of LOOKS) {
  for (const width of [360, 390, 430]) {
    test.describe(`${look.name}, ${width} px`, () => {
      test.use({ viewport: { width, height: 800 } });

      test("the network chip is fully visible and clear of the buttons", async ({ page }) => {
        await open(page, look, [chain("200010", "Hadrian")]);
        const chip = page.getByTestId("network-chip");
        await expect(chip).toBeVisible();
        await expect(chip).toHaveText("Hadrian testnet");
        expect(await clippedParts(page)).toBe(0);
        const [c, b, m] = await Promise.all(["network-chip", "connect-wallet", "menu-button"].map((id) => page.getByTestId(id).boundingBox()));
        expect(c!.x + c!.width).toBeLessThanOrEqual(b!.x);
        expect(b!.x + b!.width).toBeLessThanOrEqual(m!.x);
        expect(m!.x + m!.width).toBeLessThanOrEqual(width - 16 + 0.5);
        const w = await pageScroll(page);
        expect(w.scroll).toBeLessThanOrEqual(w.inner);
        if (process.env.SHOTS) await page.locator(".top").screenshot({ path: `${process.env.SHOTS}/chip-${look.name}-${width}.png` });
      });

      test("a longer chain name keeps its testnet tag and the page stays still", async ({ page }) => {
        await open(page, look, [chain("121212", "Esquiline")]);
        await expect(page.getByTestId("network-chip")).toBeVisible();
        expect(await clippedParts(page)).toBe(0);
        const w = await pageScroll(page);
        expect(w.scroll).toBeLessThanOrEqual(w.inner);
      });
    });
  }
}
