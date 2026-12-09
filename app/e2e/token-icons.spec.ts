/**
 * token-icons.spec.ts — one token mark on every screen.
 *   - every screen that shows a token draws it with the one mark (data-testid=token-icon); the old typed glyphs are gone
 *   - a token the chain's list gives a logo to shows the logo (served from this app's own origin); one without shows its letter
 *   - a logo that fails to load falls back to the letter, never a broken-image box
 *   - the page never loads an image from another origin
 *   - the token routes: a bad address is a 404, a logo route for a non-token is a 404
 * /api/tokens and the logo route are answered by this file in the fallback tests, so nothing depends on the registry.
 */
import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { deflateSync } from "node:zlib";
import { collectErrors } from "./helpers";

const PNG_1PX = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
const USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const WSOL = "So11111111111111111111111111111111111111112";

async function mockTokens(page: Page, logoFor: string[]) {
  await page.route((url) => url.pathname === "/api/tokens", (route) =>
    route.fulfill({
      json: {
        tokens: [
          { mint: USDC, symbol: "USDC", name: "USD Coin", logo: logoFor.includes("USDC") },
          { mint: WSOL, symbol: "SOL", name: "Solana", logo: logoFor.includes("SOL") },
        ],
      },
    }),
  );
}

const SCREENS = [
  { path: "/", name: "swap" },
  { path: "/pools", name: "pools" },
  { path: "/pools/30", name: "pool page" },
  { path: "/clmm", name: "concentrated pool" },
];

for (const s of SCREENS) {
  test(`${s.name}: tokens are drawn with the one mark, and no typed glyph is left`, async ({ page }) => {
    const errors = collectErrors(page);
    // Chrome's "503 (Service Unavailable)" line carries no address in its text, so the analytics calls (503 without an indexer database) are told apart by URL.
    const analyticsFailures: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error" && new URL(msg.location()?.url || "http://x/").pathname.startsWith("/api/analytics")) analyticsFailures.push(msg.text());
    });
    await page.goto(s.path);
    await expect(page.getByTestId("token-icon").first()).toBeVisible({ timeout: 30_000 });
    expect(await page.locator(".tglyph, .token-glyph, .pairglyphs").count()).toBe(0);
    expect(errors().filter((e) => !/analytics|indexer|database/i.test(e) && !analyticsFailures.includes(e))).toEqual([]);
  });
}

test("a token with a logo shows the logo from this app's own origin; one without shows its letter", async ({ page }) => {
  await mockTokens(page, ["USDC"]);
  await page.route((url) => url.pathname === "/api/token/logo", (route) => route.fulfill({ body: PNG_1PX, contentType: "image/png" }));
  const foreign: string[] = [];
  page.on("request", (r) => { if (r.resourceType() === "image" && new URL(r.url()).origin !== new URL(page.url()).origin) foreign.push(r.url()); });
  await page.goto("/pools");
  const usdc = page.locator('[data-testid="token-icon"][data-symbol="USDC"]').first();
  const sol = page.locator('[data-testid="token-icon"][data-symbol="SOL"]').first();
  await expect(usdc).toHaveAttribute("data-logo", "yes", { timeout: 30_000 });
  await expect(usdc.locator("img")).toHaveAttribute("src", /^\/api\/token\/logo\?chain=\d+&mint=/);
  await expect(sol).toHaveAttribute("data-logo", "no");
  await expect(sol).toHaveAttribute("data-letter", "S");
  await expect(sol).toHaveText("");
  expect(foreign).toEqual([]);
});

test("a logo that fails to load falls back to the letter", async ({ page }) => {
  await mockTokens(page, ["USDC", "SOL"]);
  await page.route((url) => url.pathname === "/api/token/logo", (route) => route.fulfill({ status: 404, body: "" }));
  await page.goto("/pools");
  const usdc = page.locator('[data-testid="token-icon"][data-symbol="USDC"]').first();
  await expect(usdc).toBeVisible({ timeout: 30_000 });
  await expect(usdc).toHaveAttribute("data-logo", "no");
  await expect(usdc).toHaveAttribute("data-letter", "U");
  await expect(usdc).toHaveText("");
  await expect(usdc.locator("img")).toHaveCount(0);
});

/** A solid RGBA PNG of the given size (so the page gets an image of exactly that shape). */
function png(width: number, height: number): Buffer {
  const crc = (buf: Buffer) => {
    let c, crcv = 0xffffffff;
    for (let n = 0; n < buf.length; n++) { c = (crcv ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcv = (crcv >>> 8) ^ c; }
    return (crcv ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 4, 0xc0)]);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

test("a logo is never cropped: a square image fills the circle; any other shape is drawn whole, contained and centred with padding", async ({ page }) => {
  await mockTokens(page, ["USDC", "SOL"]);
  // USDC gets a square 512x512 token icon, SOL the bare 101x88 mark.
  await page.route((url) => url.pathname === "/api/token/logo", (route) =>
    route.fulfill({ body: new URL(route.request().url()).searchParams.get("mint") === USDC ? png(512, 512) : png(101, 88), contentType: "image/png" }));
  await page.goto("/pools");
  const usdc = page.locator('[data-testid="token-icon"][data-symbol="USDC"]').first();
  const sol = page.locator('[data-testid="token-icon"][data-symbol="SOL"]').first();
  await expect(usdc).toHaveAttribute("data-logo", "yes", { timeout: 30_000 });
  await expect(sol).toHaveAttribute("data-logo", "yes", { timeout: 30_000 });

  await expect(usdc).toHaveAttribute("data-fit", "fill");
  await expect(usdc.locator("img")).toHaveCSS("object-fit", "cover");
  // (a mark can be replaced once when the identity read lands, so the sizes are read until they settle)
  await expect(async () => {
    const box = (await usdc.boundingBox())!, img = (await usdc.locator("img").boundingBox())!;
    expect(Math.abs(img.width - box.width)).toBeLessThan(1);
  }).toPass({ timeout: 5000 });

  await expect(sol).toHaveAttribute("data-fit", "whole");
  await expect(sol.locator("img")).toHaveCSS("object-fit", "contain");
  await expect(async () => {
    const box = (await sol.boundingBox())!, img = (await sol.locator("img").boundingBox())!;
    expect(img.width).toBeLessThan(box.width * 0.85); // even padding all round
    expect(Math.abs(img.x + img.width / 2 - (box.x + box.width / 2))).toBeLessThan(1); // centred
    expect(Math.abs(img.y + img.height / 2 - (box.y + box.height / 2))).toBeLessThan(1);
  }).toPass({ timeout: 5000 });
});

test("the token routes: a bad address and a non-token are a 404", async ({ request }) => {
  expect((await request.get("/api/token?chain=200010&mint=abc")).status()).toBe(404);
  expect((await request.get("/api/token/logo?chain=200010&mint=abc")).status()).toBe(404);
  const list = await request.get("/api/tokens?chain=200010");
  expect(list.status()).toBe(200);
  const body = (await list.json()) as { tokens: { mint: string; symbol: string; logo: boolean }[] };
  expect(body.tokens.map((t) => t.symbol)).toEqual(expect.arrayContaining(["USDC", "SOL"]));
});

test("analytics: recent activity has a token mark beside the pair and each amount, and column headers", async ({ page }) => {
  const now = Math.floor(Date.now() / 1000);
  const days = Array.from({ length: 30 }, (_, i) => (i < 5 ? null : 50_000 + i * 80));
  await page.route("**/api/analytics*", (r) => r.fulfill({
    json: {
      ok: true, pools: [],
      totals: { tvlUsd: 52_340, volumeUsd24h: 1200, volumeUsd7d: 8400, volumeUsd30d: 31_000, volumeUsdAll: 31_000, feesUsd24h: 3.6, feesUsd7d: 25.2, feesUsd30d: 93, feesUsdAll: 93, swapCount: 120 },
      dailyVolumeUsd: days.map(() => 800), dailyFeesUsd: days.map(() => 1), dailyTvlUsd: days, laneSplit: null,
      recent: [{ time: now - 180, poolId: 30, pair: "USDC / SOL", tier: "0.30%", kind: "swap", lane: "solana", status: "success", amountA: 10, symbolA: "USDC", amountB: 0.054, symbolB: "SOL", usdValue: 10, trader: "HKQM…Zmw7", signature: "sig", evmTxHash: null }],
      indexedThrough: null, indexedSinceBlockTime: now - 30 * 86_400, truncated: false, generatedAt: now,
    },
  }));
  await page.goto("/analytics");
  const row = page.getByTestId("activity-row").first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  // the pair icon (two marks) and one mark per amount
  await expect(row.getByTestId("pair-icon").getByTestId("token-icon")).toHaveCount(2);
  await expect(row.locator(".act-leg").getByTestId("token-icon")).toHaveCount(2);
  await expect(row.locator(".act-what")).toContainText("10 USDC");
  await expect(row.locator(".act-what")).toContainText("0.054 SOL");
  await expect(page.getByTestId("activity-head")).toContainText("Wallet");
});
