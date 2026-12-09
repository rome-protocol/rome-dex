/**
 * look-layout.spec.ts — layout and copy, with the theme on (Aurora dark, Cream light). /api/env, /api/pools, /api/price and
 * /api/analytics are mocked, so the figures are exact and nothing reaches a chain. Needs no E2E_THEME.
 */
import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { APRS, setup } from "./lookMocks";
import { fontsSettled } from "./helpers";

const themed = (page: Page, scheme: string) => expect.poll(() => page.evaluate(() => document.documentElement.getAttribute("data-rome-theme"))).toBe(scheme);
const px = (v: string) => parseFloat(v);
const style = (page: Page, sel: string, prop: string) => page.locator(sel).first().evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), prop);

for (const scheme of ["dark", "light"] as const) {
  test.describe(`theme ${scheme}`, () => {
    test("swap lead: 'One market. Any wallet.' and facts that agree with the Pools tiles", async ({ page }) => {
      await setup(page, scheme);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/");
      await themed(page, scheme);
      await expect(page.locator("h1.lead-title")).toHaveText("One market. Any wallet.");
      await expect(page.getByTestId("lead-facts")).toBeVisible({ timeout: 20_000 });
      const tvl = (await page.getByTestId("lead-tvl").textContent())!;
      const pairs = (await page.getByTestId("lead-pairs").textContent())!;
      const unit = (await page.getByTestId("lead-pairs").locator("xpath=following-sibling::span").textContent())!;
      await page.goto("/pools");
      await expect(page.getByTestId("pools-tvl")).not.toHaveText("—", { timeout: 20_000 });
      await expect(page.getByTestId("pools-tvl")).toHaveText(tvl, { timeout: 20_000 });
      await expect(page.getByTestId("pool-count").locator("xpath=following-sibling::span")).toHaveText(`${pairs} ${unit}`);
    });

    test("the swap facts stay hidden until their data has loaded", async ({ page }) => {
      await setup(page, scheme, { analyticsDelayMs: 2500 });
      await page.goto("/");
      await themed(page, scheme);
      await expect(page.getByTestId("swap-lead")).toBeVisible();
      await expect(page.getByTestId("lead-facts")).toBeHidden();
      await expect(page.getByTestId("lead-facts")).toBeVisible({ timeout: 20_000 });
    });

    for (const [width, height] of [[1440, 900], [390, 844]]) {
      test(`the swap card does not move when the facts arrive (${width}x${height})`, async ({ page }) => {
        await setup(page, scheme, { analyticsDelayMs: 2500 });
        await page.setViewportSize({ width, height });
        await page.goto("/");
        await themed(page, scheme);
        const top = async () => (await page.getByTestId("swap-card").boundingBox())!.y;
        const facts = page.getByTestId("lead-facts");
        await expect(facts).toHaveAttribute("data-ready", "false");
        await fontsSettled(page); // the strip's own faces load once it is laid out; the card is measured on them, not on the fallback
        const before = await top();
        const hiddenH = (await facts.boundingBox())!.height;
        await expect(facts).toHaveAttribute("data-ready", "true", { timeout: 20_000 });
        expect(await top(), "the card's top, placeholder vs loaded").toBe(before);
        expect((await facts.boundingBox())!.height, "the strip's height, placeholder vs loaded").toBe(hiddenH);
      });
    }

    test("phone swap: the primary button is on the first screen (390x844)", async ({ page }) => {
      await setup(page, scheme);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto("/");
      await themed(page, scheme);
      await expect(page.getByTestId("lead-facts")).toBeVisible({ timeout: 20_000 });
      const btn = page.getByTestId("swap-btn");
      await expect(btn).toBeVisible();
      const box = (await btn.boundingBox())!;
      expect(box.y + box.height, "swap button bottom").toBeLessThanOrEqual(844);
    });

    test("pools on a phone: the stat tiles are a compact strip and the first row is on the first screen", async ({ page }) => {
      await setup(page, scheme);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto("/pools");
      await themed(page, scheme);
      const row = page.getByTestId("pool-row").first();
      await expect(row).toBeVisible({ timeout: 20_000 });
      const box = (await row.boundingBox())!;
      expect(box.y + box.height, "first row bottom").toBeLessThanOrEqual(844);
      const stats = (await page.locator(".pools-stats").boundingBox())!;
      // two short lines of tiles; the locked tile may add one more line (how many pools are left out of its total)
      expect(stats.height, "the strip is two short lines of tiles").toBeLessThan(206);
      // no repeated wording, and no explaining line under a figure
      await expect(page.locator(".pools-stats")).not.toContainText("earned by liquidity providers");
      await expect(page.locator(".pools-stats .sub")).toHaveCount(0);
    });

    test("headline numerals: Untitled Sans Bold, about 40 px on desktop and 30 to 32 on a phone; amounts stay mono", async ({ page }) => {
      await setup(page, scheme);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/pools");
      await themed(page, scheme);
      await expect(page.getByTestId("pools-tvl")).not.toHaveText("—", { timeout: 20_000 });
      expect(await style(page, ".stat .v", "font-family")).toMatch(/Untitled Sans/);
      expect(await style(page, ".stat .v", "font-weight")).toBe("700");
      expect(px(await style(page, ".stat .v", "font-size"))).toBeGreaterThanOrEqual(38);
      expect(await style(page, ".stat .v", "text-shadow")).toBe("none"); // no glow behind money
      expect(await style(page, "td.num", "font-family")).toMatch(/Plex Mono/);
      await page.setViewportSize({ width: 390, height: 844 });
      const size = px(await style(page, ".stat .v", "font-size"));
      expect(size).toBeGreaterThanOrEqual(26);
      expect(size).toBeLessThanOrEqual(32);
    });

    for (const width of [390, 1440]) {
      test(`the Positions tiles size their figures like the Pools tiles, so a long total fits at ${width} px`, async ({ page }) => {
        await setup(page, scheme);
        await page.setViewportSize({ width, height: 900 });
        await page.goto("/positions");
        await themed(page, scheme);
        const tiles = page.locator(".stats .stat");
        await expect(tiles).toHaveCount(2);
        for (const tile of await tiles.all()) {
          // the figure carries its own length (--n), as the Pools tiles do
          const own = await tile.locator(".v").evaluate((v) => ({ n: (v as HTMLElement).style.getPropertyValue("--n"), len: (v.textContent ?? "").length }));
          expect(own.n, "the figure's --n is its text length").toBe(String(own.len));
          const fits = await tile.evaluate((t) => {
            const v = t.querySelector<HTMLElement>(".v")!;
            const text = "≈ $1234.56M";
            v.textContent = text;
            v.style.setProperty("--n", String(text.length));
            return { scroll: v.scrollWidth, client: v.clientWidth, tile: t.scrollWidth, tileClient: t.clientWidth };
          });
          expect(fits.scroll).toBeLessThanOrEqual(fits.client);
          expect(fits.tile).toBeLessThanOrEqual(fits.tileClient);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      });
    }

    for (const width of [390, 1440]) {
      test(`a long total fits its tile at ${width} px`, async ({ page }) => {
        await setup(page, scheme);
        await page.setViewportSize({ width, height: 900 });
        await page.goto("/pools");
        await expect(page.getByTestId("pools-tvl")).not.toHaveText("—", { timeout: 20_000 });
        const fits = await page.locator(".pools-stats .stat").first().evaluate((tile) => {
          const v = tile.querySelector<HTMLElement>(".v")!;
          const text = "≈ $123,456,789.12";
          v.textContent = text;
          v.style.setProperty("--n", String(text.length));
          return { scroll: v.scrollWidth, client: v.clientWidth, tile: tile.scrollWidth, tileClient: tile.clientWidth };
        });
        expect(fits.scroll).toBeLessThanOrEqual(fits.client);
        expect(fits.tile).toBeLessThanOrEqual(fits.tileClient);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      });
    }

    test("APR: a straight-scale bar (100% or more fills it), a figure in a blue-green ink, and a bold APR in a phone row's second line", async ({ page }) => {
      await setup(page, scheme);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/pools");
      await expect(page.getByTestId("pool-row").first()).toBeVisible({ timeout: 20_000 });
      const cells = page.locator(".apr-cell");
      await expect(cells).toHaveCount(APRS.length);
      for (let i = 0; i < APRS.length; i++) {
        const fill = await cells.nth(i).evaluate((el) => el.style.getPropertyValue("--fill"));
        expect(Number(fill)).toBeCloseTo(Math.min(1, APRS[i] / 100), 5);
        // the filled part of the bar is as wide as the fill says
        const w = await cells.nth(i).locator(".apr-bar").evaluate((el) => { const cs = getComputedStyle(el); return { bg: cs.backgroundSize, width: el.getBoundingClientRect().width }; });
        expect(parseFloat(w.bg)).toBeCloseTo(Math.min(1, APRS[i] / 100) * 100, 1);
        expect(w.width).toBe(84);
      }
      const [r, g, b] = (await cells.first().locator("span").evaluate((el) => getComputedStyle(el).color)).match(/\d+/g)!.map(Number);
      expect(b, "APR is never red or pink").toBeGreaterThanOrEqual(r);
      expect(g).toBeGreaterThan(0);
      await page.setViewportSize({ width: 390, height: 844 });
      const chip = page.locator(".pool-meta .apr-chip").first();
      await expect(chip).toBeVisible();
      expect(await chip.evaluate((el) => getComputedStyle(el).fontWeight)).toBe("700");
    });

    test("the gradient is on one title per page: the swap headline on /, the page title on /pools", async ({ page }) => {
      await setup(page, scheme);
      const gradients = () => page.evaluate(() => [...document.querySelectorAll("*")].filter((el) => { const c = getComputedStyle(el); return (c.backgroundClip || c.webkitBackgroundClip) === "text"; }).map((el) => `${el.tagName.toLowerCase()}.${el.className}`));
      await page.goto("/");
      await themed(page, scheme);
      expect(await gradients()).toEqual(["h1.lead-title"]);
      await page.goto("/pools");
      await expect(page.locator(".sc-head h2")).toBeVisible();
      expect(await gradients()).toEqual(["h2."]);
      await page.goto("/analytics");
      await expect(page.locator(".sc-head h2")).toBeVisible();
      expect((await gradients()).length).toBe(1);
    });

    test("pool page: the title row, the price-gap note right under it, big sans figures, the Swap chip in the sans font, APR in the figures grid", async ({ page }) => {
      const ts = await setup(page, scheme, { solPrice: 100 }); // the pool is at 200, the market at 100: a price-gap note
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`/pools/${ts[0].poolId}`);
      await themed(page, scheme);
      await expect(page.getByTestId("pool-swap")).toBeVisible({ timeout: 20_000 });
      expect(await style(page, "[data-testid=pool-swap]", "font-family")).toMatch(/Untitled Sans/);
      // the price-gap note stays directly under the title; the APR is in the figures grid, not a line above the note
      await expect(page.getByTestId("market-gap")).toBeVisible();
      expect(await page.locator(".sc-head h2").evaluate((h) => h.nextElementSibling?.getAttribute("data-testid"))).toBe("market-gap");
      const kv = page.locator(".kv");
      await expect(kv.locator(".c.apr .v")).toContainText("%");
      expect(await style(page, ".kv .c.fig .v", "font-family")).toMatch(/Untitled Sans/);
      expect(await style(page, ".kv .c:not(.fig) .v", "font-family")).toMatch(/Plex Mono/);
      expect(await style(page, ".chartcard .big", "font-family")).toMatch(/Untitled Sans/);
    });
  });
}

test.describe("theme off", () => {
  test("nothing of the layout shows: no swap lead, no APR bar, the tiles keep the mono figures (same short labels as the theme on)", async ({ page }) => {
    await setup(page, "off");
    await page.goto("/");
    await expect(page.getByTestId("swap-card")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("swap-lead")).toHaveCount(0);
    await page.goto("/pools");
    await expect(page.getByTestId("pool-row").first()).toBeVisible({ timeout: 20_000 });
    await expect(page.locator(".apr-bar")).toHaveCount(0);
    await expect(page.locator(".pools-stats")).toContainText("TVL");
    expect(await style(page, ".stat .v", "font-family")).toMatch(/Plex Mono/);
  });
});
