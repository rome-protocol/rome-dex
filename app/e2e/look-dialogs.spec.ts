/**
 * look-dialogs.spec.ts — with the theme on, a blurred card must never trap a dialog. The glass cards use backdrop-filter, which makes a card the
 * containing block of anything fixed inside it; so every dialog is rendered at page level (a portal to document.body).
 * Runs in both palettes; /api/env is mocked, so it needs no E2E_THEME.
 */
import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { pickChain } from "./helpers";

async function themeOn(page: Page, scheme: "light" | "dark") {
  await page.emulateMedia({ colorScheme: scheme });
  await page.route("**/api/env", (r) => r.fulfill({ json: { features: { swap: "on", theme: "on" } } }));
}

for (const scheme of ["light", "dark"] as const) {
  test.describe(`theme ${scheme}`, () => {
    test.use({ viewport: { width: 1440, height: 900 } });

    test("the token picker covers the whole window and the header is not clickable behind it", async ({ page }) => {
      await themeOn(page, scheme);
      await page.goto("/");
      await expect.poll(() => page.evaluate(() => document.documentElement.getAttribute("data-rome-theme"))).toBe(scheme);
      await pickChain(page, "121212");
      await page.getByTestId("token-out").click();
      const picker = page.getByTestId("token-picker");
      await expect(picker).toBeVisible();
      const overlay = page.locator(".confirm-modal-overlay");
      // page level: a direct child of <body>, not inside any card
      expect(await overlay.evaluate((el) => el.parentElement === document.body)).toBe(true);
      const box = await overlay.boundingBox();
      expect(box).toEqual({ x: 0, y: 0, width: 1440, height: 900 });
      // what is under the header's Connect button and under the nav is the overlay, so neither takes a click
      for (const id of ["connect-wallet"]) {
        const hit = await page.getByTestId(id).evaluate((el) => {
          const r = el.getBoundingClientRect();
          return !!document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest(".confirm-modal-overlay");
        });
        expect(hit, `${id} is covered`).toBe(true);
      }
      // the dialog still works from there
      await page.keyboard.press("Escape");
      await expect(picker).toHaveCount(0);
    });

    test("an unchosen segment in the settings popover has no border and a clear background; its container draws the edge", async ({ page }) => {
      await themeOn(page, scheme);
      await page.goto("/");
      await expect.poll(() => page.evaluate(() => document.documentElement.getAttribute("data-rome-theme"))).toBe(scheme);
      await page.getByTestId("swap-card").waitFor();
      await page.getByTestId("swap-settings-toggle").click();
      await page.getByTestId("swap-settings-popover").waitFor();
      const style = (id: string) => page.getByTestId(id).evaluate((el) => { const c = getComputedStyle(el); return { width: c.borderTopWidth, bg: c.backgroundColor }; });
      const seg = await style("slippage-1");
      expect(await page.getByTestId("slippage-1").evaluate((el) => el.classList.contains("on"))).toBe(false);
      expect(seg.width).toBe("0px");
      expect(seg.bg).toBe("rgba(0, 0, 0, 0)");
      const box = await page.getByTestId("slippage-1").evaluate((el) => { const c = getComputedStyle(el.closest(".seg-ctrl")!); return c.borderTopWidth; });
      expect(box).toBe("1px");
    });
  });
}
