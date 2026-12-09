/**
 * icon.spec.ts — the Rome brand set, the same files the Rome app ships: the browser-tab icon, the
 * iPhone and install icons, the manifest, the self-hosted fonts, and the header logo.
 *
 * The files live in app/public and are served from /. The tab bar is light, so the SVG icon must be
 * the purple mark (#5E0A60): the white one is invisible there and browsers fall back to the globe.
 */
import { test, expect } from "./fixtures";

const ROME_PURPLE = "#5E0A60";

test.describe("favicon and install icons", () => {
  test("/icon.svg serves the purple Rome logomark", async ({ request }) => {
    const res = await request.get("/icon.svg");
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("image/svg+xml");
    const body = await res.text();
    expect(body).toContain(`fill="${ROME_PURPLE}"`);
    expect(body).not.toContain('fill="#FFFFFF"');
    expect(body).not.toContain('fill="white"');
  });

  test("pages link the SVG icon, the iPhone icon and the manifest in <head>", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator('link[rel="icon"][type="image/svg+xml"]')).toHaveAttribute("href", /icon\.svg/);
    await expect(page.locator('link[rel="icon"]')).toHaveCount(1); // one icon link, as in the Rome app; /favicon.ico is still served
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute("href", /apple-touch-icon\.png/);
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", /manifest\.webmanifest/);
  });

  test("every icon, the manifest and the brand fonts answer 200", async ({ request }) => {
    for (const url of [
      "/favicon.ico", "/apple-touch-icon.png", "/icon-192.png", "/icon-512.png", "/manifest.webmanifest",
      "/images/wordmark-purple.svg",
      "/fonts/UntitledSans-Regular.otf", "/fonts/UntitledSans-Medium.otf", "/fonts/UntitledSans-Bold.otf",
      "/fonts/UntitledSerif-Regular.otf",
      "/fonts/IBMPlexMono-Regular.ttf", "/fonts/IBMPlexMono-Medium.ttf", "/fonts/IBMPlexMono-SemiBold.ttf", "/fonts/IBMPlexMono-Bold.ttf",
      "/rome-card.jpg",
    ]) {
      const res = await request.get(url);
      expect(res.status(), url).toBe(200);
    }
  });

  test("the link card: absolute og:image and twitter card, and the card image answers 200", async ({ page, request }) => {
    await page.goto("/");
    const og = await page.locator('meta[property="og:image"]').getAttribute("content");
    expect(og).toMatch(/^https:\/\/[^/]+\/rome-card\.jpg$/);
    await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute("content", "summary_large_image");
    await expect(page.locator('meta[property="og:title"]')).toHaveAttribute("content", "Rome DEX");
    const res = await request.get("/rome-card.jpg");
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("image/jpeg");
  });

  test("the manifest names the app and lists both install icons", async ({ request }) => {
    const m = await (await request.get("/manifest.webmanifest")).json();
    expect(m.name).toBe("Rome DEX");
    expect(m.short_name).toBe("Rome DEX");
    expect(m.icons.map((i: { sizes: string }) => i.sizes).sort()).toEqual(["192x192", "512x512"]);
  });
});

test.describe("header logo", () => {
  test("the mark is 22 px tall and the wordmark 18 px, 12 px apart, linking home, with the product name after them", async ({ page }) => {
    await page.goto("/pools");
    const link = page.locator(".top a.mark");
    await expect(link).toHaveAttribute("href", "/");
    await expect(link).toHaveAttribute("aria-label", "Rome DEX home");
    const mark = await link.getByTestId("rome-mark").boundingBox();
    const word = await link.locator("img.rome-wordmark").boundingBox();
    expect(Math.round(mark!.height)).toBe(22);
    expect(Math.round(word!.height)).toBe(18);
    expect(Math.round(word!.x - (mark!.x + mark!.width))).toBe(12);
    await expect(link.locator(".mark-name")).toHaveText("DEX");
  });

  test("on a phone the header shows the bowtie and DEX, the ROME wordmark is hidden", async ({ page }) => {
    for (const width of [390, 400]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/");
      await expect(page.getByTestId("chain-switcher")).toBeVisible();
      await expect(page.locator(".top a.mark").getByTestId("rome-mark")).toBeVisible();
      await expect(page.locator(".top a.mark .mark-name")).toBeVisible();
      await expect(page.locator(".top a.mark .mark-name")).toHaveText("DEX");
      await expect(page.locator(".top a.mark img.rome-wordmark")).toBeHidden();
      await expect(page.locator(".top a.mark .mark-sep")).toBeHidden();
      await expect(page.locator(".top .connect-btn, .top .wpill").first()).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
  });

  test("the wordmark and the divider show at desktop width", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".top a.mark img.rome-wordmark")).toBeVisible();
    await expect(page.locator(".top a.mark .mark-sep")).toBeVisible();
    await expect(page.locator(".top a.mark .mark-name")).toBeVisible();
  });

  for (const width of [381, 390, 393]) {
    test(`without a wallet the header controls keep a 16 px right gutter at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/");
      await expect(page.getByTestId("chain-switcher")).toBeVisible(); // ChainSwitcher renders only after /api/chains answers
      const controls = page.locator(".top .rightnav").locator("> *");
      const n = await controls.count();
      expect(n).toBeGreaterThan(0);
      for (let i = 0; i < n; i++) {
        const b = await controls.nth(i).boundingBox();
        if (!b) continue;
        expect(b.x + b.width, `control ${i}`).toBeLessThanOrEqual(width - 16);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  }
});
