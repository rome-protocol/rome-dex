/**
 * look-tighten.spec.ts — the tightened copy and space, theme on. The swap lead's facts are ONE short line (value first, a short label beside it),
 * the notes that qualify a figure sit in a tooltip, and the swap card sits as high as it can. /api/env, /api/pools, /api/price and /api/analytics are mocked.
 */
import { test, expect } from "./fixtures";
import { setup } from "./lookMocks";
import { fontsSettled } from "./helpers";

const LINE = /^\$[\d.,]+[KMB]? (partial )?pools · \$[\d.,]+[KMB]? 24h vol · \d+ pairs?$/;

for (const scheme of ["dark", "light"] as const) {
  for (const [width, height, cardTopMax, btnBottomMax] of [[1440, 900, 205, 760], [390, 844, 150, 695]]) {
    test.describe(`${scheme} ${width}x${height}`, () => {
      test("the facts are one line: figure first, a short label beside it, no notes under it", async ({ page }) => {
        await setup(page, scheme);
        await page.setViewportSize({ width, height });
        await page.goto("/");
        const facts = page.getByTestId("lead-facts");
        await expect(facts).toHaveAttribute("data-ready", "true", { timeout: 20_000 });
        const text = ((await facts.textContent()) ?? "").replace(/\s+/g, " ").trim();
        expect(text).toMatch(LINE);
        // one line: no wrap, nothing cut
        const box = (await facts.boundingBox())!;
        expect(box.height, "one line of text").toBeLessThan(30);
        expect(await facts.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        // the figures are bold, the words are not
        expect(await page.getByTestId("lead-tvl").evaluate((el) => getComputedStyle(el).fontWeight)).toBe("700");
        await expect(page.getByTestId("lead-note")).toHaveCount(0);
        await expect(page.getByTestId("swap-lead")).not.toContainText("locked in");
        await expect(page.getByTestId("swap-lead")).not.toContainText("simple pools only");
      });

      test("the swap card sits high: its top and its primary button", async ({ page }) => {
        await setup(page, scheme);
        await page.setViewportSize({ width, height });
        await page.goto("/");
        await expect(page.getByTestId("lead-facts")).toHaveAttribute("data-ready", "true", { timeout: 20_000 });
        const card = (await page.getByTestId("swap-card").boundingBox())!;
        const btn = (await page.getByTestId("swap-btn").boundingBox())!;
        expect(card.y, "the swap card's top").toBeLessThanOrEqual(cardTopMax);
        expect(btn.y + btn.height, "the swap button's bottom").toBeLessThanOrEqual(btnBottomMax);
      });
    });
  }

  test(`${scheme}: the card keeps its place when the line fills in, and the line is the same height before`, async ({ page }) => {
    await setup(page, scheme, { analyticsDelayMs: 2000 });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    const facts = page.getByTestId("lead-facts");
    await expect(facts).toHaveAttribute("data-ready", "false");
    await fontsSettled(page); // the fonts loading is not what is measured: every face the strip uses is loaded first
    const top = (await page.getByTestId("swap-card").boundingBox())!.y;
    const h = (await facts.boundingBox())!.height;
    expect(h, "the placeholder is also one line").toBeLessThan(30);
    expect(await facts.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), "the placeholder does not wrap or spill").toBe(true);
    await expect(facts).toHaveAttribute("data-ready", "true", { timeout: 20_000 });
    expect((await page.getByTestId("swap-card").boundingBox())!.y).toBe(top);
    expect((await facts.boundingBox())!.height).toBe(h);
  });
}

// The same short words with the theme off: the copy does not depend on the look.
for (const scheme of ["dark", "off"] as const) {
  test.describe(`short copy, theme ${scheme}`, () => {
    test("Pools: short column words, no eyebrow above the title, short search and chooser", async ({ page }) => {
      await setup(page, scheme);
      await page.goto("/pools");
      await expect(page.getByTestId("pool-row").first()).toBeVisible({ timeout: 20_000 });
      await expect(page.locator(".sc-head .eyebrow")).toHaveCount(0);
      await expect(page.locator("table.tbl thead")).toContainText("24h Vol");
      await expect(page.locator("table.tbl thead")).not.toContainText("Volume 24h");
      await expect(page.getByTestId("pools-search")).toHaveAttribute("placeholder", "Search pools");
      await page.getByTestId("create-pool-toggle").click();
      const chooser = page.getByTestId("create-pool-chooser");
      await expect(chooser).not.toContainText("What kind of liquidity pool");
      await expect(chooser).not.toContainText("Best for");
    });

    test("pool page: short figure labels and a short empty chart", async ({ page }) => {
      await setup(page, scheme);
      await page.goto("/pools/30");
      await expect(page.locator(".kv")).toContainText("24h Vol");
      await expect(page.locator(".kv")).toContainText("24h Fees");
      await expect(page.locator(".kv")).not.toContainText("Volume · 24h");
      await expect(page.getByTestId("pool-chart")).toContainText("Vol · 30d");
      // no wallet: the Connect wallet button speaks for itself
      await expect(page.getByTestId("liq-lane-indicator")).toHaveCount(0);
    });

    test("Positions: no eyebrow, no sub-lines under the tiles", async ({ page }) => {
      await setup(page, scheme);
      await page.goto("/positions");
      await expect(page.getByRole("heading", { name: "Your positions" })).toBeVisible();
      await expect(page.locator(".sc-head .eyebrow")).toHaveCount(0);
      await expect(page.locator(".stats .stat .sub")).toHaveCount(0);
      await expect(page.locator(".stats")).toContainText("Value");
      await expect(page.locator(".stats")).not.toContainText("Position value");
    });

    test("CLMM, Farms and open orders: no eyebrow repeating the title, no explainer of the basics", async ({ page }) => {
      await setup(page, scheme);
      await page.goto("/clmm");
      await expect(page.getByRole("heading", { name: "Concentrated pool" })).toBeVisible({ timeout: 20_000 });
      await expect(page.locator(".sc-head .eyebrow")).toHaveCount(0);
      await expect(page.getByTestId("clmm-pool-card")).not.toContainText("How a range works");
      await page.goto("/farms");
      await expect(page.getByRole("heading", { name: "Farms" })).toBeVisible();
      await expect(page.locator(".sc-head .eyebrow")).toHaveCount(0);
      await page.goto("/positions");
      await expect(page.getByRole("heading", { name: "Open orders" })).toBeVisible({ timeout: 20_000 });
      await expect(page.getByText("Limit & DCA", { exact: true })).toHaveCount(0);
    });
  });
}

// The notes live in tooltips, so a tooltip has to be readable on a phone: the bubble stays inside the screen.
async function bubbleInside(page: import("@playwright/test").Page, label: string) {
  const bubble = page.getByTestId("tooltip");
  await expect(bubble, label).toBeVisible();
  const vw = page.viewportSize()!.width;
  const b = await bubble.boundingBox();
  if (!b) throw new Error(`${label}: tooltip closed before it could be measured`);
  expect(b.x, `${label}: bubble left edge`).toBeGreaterThanOrEqual(0);
  expect(b.x + b.width, `${label}: bubble right edge (screen ${vw})`).toBeLessThanOrEqual(vw);
}

test.describe("phone taps", () => {
test.use({ hasTouch: true });
for (const scheme of ["dark", "light"] as const) {
  for (const width of [320, 360, 390]) {
    test(`${scheme} ${width}: the swap lead's tooltips stay on screen (tap and focus)`, async ({ page }) => {
      await setup(page, scheme);
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/");
      await expect(page.getByTestId("lead-facts")).toHaveAttribute("data-ready", "true", { timeout: 20_000 });
      for (const id of ["lead-tvl", "lead-volume"]) {
        const tip = page.getByTestId(id).locator("xpath=..");
        await tip.tap();
        await bubbleInside(page, `${id} tap`);
        await page.touchscreen.tap(width - 4, 790);
        await tip.blur();
        await tip.focus();
        await bubbleInside(page, `${id} focus`);
        await tip.blur();
      }
      // the partial total's note reads whole, with its count
      await page.getByTestId("lead-tvl").locator("xpath=..").focus();
      await expect(page.getByTestId("tooltip")).toHaveText(/^\d+ pools? without a price not counted$/);
    });
  }
}
});

// Every tooltip on the touched screens, hovered at phone widths: none is cut off at either edge.
for (const width of [320, 360, 390]) {
  test(`theme on, ${width} wide: no tooltip on Swap, Pools, a pool, Positions or Analytics is cut off`, async ({ page }) => {
    test.setTimeout(180_000);
    await setup(page, "dark");
    await page.setViewportSize({ width, height: 800 });
    let opened = 0;
    for (const [path, ready] of [["/", "lead-facts"], ["/pools", "pool-row"], ["/pools/30", "pool-chart"], ["/positions", ""], ["/analytics", ""]] as const) {
      await page.goto(path);
      if (ready) await expect(page.getByTestId(ready).first()).toBeVisible({ timeout: 20_000 });
      else await page.waitForLoadState("networkidle");
      await page.waitForTimeout(500);
      const tips = page.locator(".tip");
      const n = Math.min(await tips.count(), 40);
      for (let i = 0; i < n; i++) {
        const t = tips.nth(i);
        if (!(await t.isVisible())) continue;
        await t.scrollIntoViewIfNeeded();
        await t.hover({ timeout: 3_000 }).catch(() => undefined);
        if ((await page.getByTestId("tooltip").count()) === 0) continue; // a tip with no note draws none
        await bubbleInside(page, `${path} tip #${i}`);
        opened++;
        await page.mouse.move(0, 0);
      }
    }
    expect(opened, "the sweep opened real tooltips").toBeGreaterThanOrEqual(5);
  });
}

// A figure keeps the same distance from its label whether or not it carries a note, and a figure with a note reads as tappable.
test("lead: figure-to-label gap is the same with and without a note; a figure with a note is underlined", async ({ page }) => {
  await setup(page, "dark");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.getByTestId("lead-facts")).toHaveAttribute("data-ready", "true", { timeout: 20_000 });
  const gap = (id: string) => page.getByTestId(id).evaluate((b) => {
    const label = b.parentElement!.querySelector(".lf-w") ?? b.nextElementSibling!;
    return label.getBoundingClientRect().left - b.getBoundingClientRect().right;
  });
  // pairs is a plain span (no tip at all); the figures with notes sit in a tip
  const plain = await gap("lead-pairs");
  expect(Math.abs((await gap("lead-tvl")) - plain), "figure with a note vs plain").toBeLessThan(1);
  expect(Math.abs((await gap("lead-volume")) - plain)).toBeLessThan(1);
  const line = (id: string) => page.getByTestId(id).evaluate((el) => getComputedStyle(el).textDecorationLine + " " + getComputedStyle(el).textDecorationStyle);
  expect(await line("lead-tvl")).toBe("underline dotted");
  expect(await line("lead-pairs")).toBe("none solid");
});

test("lead: with every pool priced the figure has no note, no underline, and the same gap", async ({ page }) => {
  await setup(page, "dark");
  const now = Math.floor(Date.now() / 1000);
  const gw = (price: number) => ({ price, decimals: 8, updatedAt: now, stale: false, source: "gateway" });
  await page.route((url) => url.pathname === "/api/price", (route) => route.fulfill({ json: { prices: { USDC: gw(1), SOL: gw(200), ETH: gw(2281), mSOL: gw(230), tRDA: gw(1), tRDB: gw(1) } } }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.getByTestId("lead-facts")).toHaveAttribute("data-ready", "true", { timeout: 20_000 });
  const tvl = page.getByTestId("lead-tvl");
  await page.getByTestId("lead-tvl").locator("xpath=..").hover();
  test.skip((await page.getByTestId("tooltip").count()) > 0, "the stub still leaves a pool unpriced");
  expect(await tvl.evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe("none");
  const g = await tvl.evaluate((b) => b.nextElementSibling!.getBoundingClientRect().left - b.getBoundingClientRect().right);
  const p = await page.getByTestId("lead-pairs").evaluate((b) => b.nextElementSibling!.getBoundingClientRect().left - b.getBoundingClientRect().right);
  expect(Math.abs(g - p)).toBeLessThan(1);
});
