/**
 * picker-prefs.spec.ts — the token picker's favorites (a star on each row, starred tokens as chips at the top), the Recent list (what was
 * picked, newest first, five at most, with Clear) and the clear button of the search box. The picker is the one in the create-pool form,
 * on Esquiline (six tokens, so the cap of five shows). Everything is kept in the browser's storage under one key per chain.
 */
import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { pickChain } from "./helpers";
import { setup } from "./lookMocks";

const KEY = "rome-dex:picker:v1:121212";
const SIX = ["USDC", "SOL", "ETH", "mSOL", "tRDA", "tRDB"];

async function toPicker(page: Page) {
  await page.goto("/pools");
  await pickChain(page, "121212");
  await page.getByTestId("create-pool-toggle").click();
  await page.getByTestId("choose-simple").click();
  await expect(page.getByTestId("create-pool-panel")).toBeVisible();
  await open(page);
}
async function open(page: Page) {
  await page.getByTestId("pool-token-a").click();
  await expect(page.getByTestId("pool-token-a-picker")).toBeVisible();
  await expect(page.getByTestId("token-row-SOL")).toBeVisible();
}
const picker = (page: Page) => page.getByTestId("pool-token-a-picker");
const recentOrder = (page: Page) => picker(page).getByTestId("token-recent").locator('[data-testid^="token-recent-"]:not([data-testid="token-recent-clear"])')
  .evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")!.replace("token-recent-", "")));
async function pickAndReopen(page: Page, symbol: string) {
  await picker(page).getByTestId(`token-row-${symbol}`).click();
  await expect(picker(page)).toHaveCount(0);
  await open(page);
}

test.describe("Favorites", () => {
  test("a star puts the token in a chip row at the top; the chip picks it; the star does not pick the row", async ({ page }) => {
    await toPicker(page);
    const star = picker(page).getByTestId("token-star-SOL");
    await expect(star).toHaveAttribute("aria-label", "Add to favorites");
    await expect(star).toHaveAttribute("aria-pressed", "false");
    await expect(picker(page).getByTestId("token-favorites")).toHaveCount(0);
    await star.click();
    await expect(picker(page)).toBeVisible(); // the star only marks, it does not pick
    await expect(star).toHaveAttribute("aria-label", "Remove from favorites");
    await expect(star).toHaveAttribute("aria-pressed", "true");
    await expect(picker(page).getByTestId("token-fav-SOL")).toBeVisible();
    await expect(page.getByTestId("pool-token-a")).not.toContainText("SOL");
    await picker(page).getByTestId("token-fav-SOL").click();
    await expect(picker(page)).toHaveCount(0);
    await expect(page.getByTestId("pool-token-a")).toContainText("SOL");
  });

  test("the star again removes it", async ({ page }) => {
    await toPicker(page);
    await picker(page).getByTestId("token-star-ETH").click();
    await picker(page).getByTestId("token-star-mSOL").click();
    await expect(picker(page).getByTestId("token-favorites").locator("button")).toHaveCount(2);
    await picker(page).getByTestId("token-star-ETH").click();
    await expect(picker(page).getByTestId("token-fav-ETH")).toHaveCount(0);
    await expect(picker(page).getByTestId("token-fav-mSOL")).toBeVisible();
    await picker(page).getByTestId("token-star-mSOL").click();
    await expect(picker(page).getByTestId("token-favorites")).toHaveCount(0);
  });
});

test.describe("Recent", () => {
  test("a picked token is recent, newest first, deduped, at most five; Clear empties it", async ({ page }) => {
    await toPicker(page);
    await expect(picker(page).getByTestId("token-recent")).toHaveCount(0);
    for (const s of SIX) await pickAndReopen(page, s);
    // six picks, the newest first, the oldest (USDC) gone
    await expect.poll(() => recentOrder(page)).toEqual(["tRDB", "tRDA", "mSOL", "ETH", "SOL"]);
    await expect(picker(page).getByTestId("token-recent").getByText("Recent", { exact: true })).toBeVisible();
    await pickAndReopen(page, "SOL"); // picked again: moves to the front, no duplicate
    await expect.poll(() => recentOrder(page)).toEqual(["SOL", "tRDB", "tRDA", "mSOL", "ETH"]);
    // a chip of Recent picks too
    await picker(page).getByTestId("token-recent-ETH").click();
    await expect(picker(page)).toHaveCount(0);
    await open(page);
    await expect.poll(() => recentOrder(page)).toEqual(["ETH", "SOL", "tRDB", "tRDA", "mSOL"]);
    await picker(page).getByTestId("token-recent-clear").click();
    await expect(picker(page).getByTestId("token-recent")).toHaveCount(0);
    await expect(picker(page).getByTestId("token-search")).toBeFocused(); // the focused Clear button went away: focus moves to the search box
    expect(await page.evaluate((k) => JSON.parse(localStorage.getItem(k)!).recent, KEY)).toEqual([]);
  });

  test("Clear leaves the favorites", async ({ page }) => {
    await toPicker(page);
    await picker(page).getByTestId("token-star-ETH").click();
    await pickAndReopen(page, "SOL");
    await picker(page).getByTestId("token-recent-clear").click();
    await expect(picker(page).getByTestId("token-fav-ETH")).toBeVisible();
  });

  test("order on open: favorites, then Recent, then the full list", async ({ page }) => {
    await toPicker(page);
    await picker(page).getByTestId("token-star-ETH").click();
    await pickAndReopen(page, "SOL");
    const y = async (id: string) => (await picker(page).getByTestId(id).boundingBox())!.y;
    const fav = await y("token-favorites"), rec = await y("token-recent"), list = await y("token-list");
    expect(fav).toBeLessThan(rec);
    expect(rec).toBeLessThan(list);
    await expect(picker(page).getByTestId("token-row-USDC")).toBeVisible();
  });
});

test.describe("Search", () => {
  test("the x clears the search and puts focus back; while typing only matches show", async ({ page }) => {
    await toPicker(page);
    await picker(page).getByTestId("token-star-ETH").click();
    await pickAndReopen(page, "SOL");
    const box = picker(page).getByTestId("token-search");
    await expect(picker(page).getByTestId("token-search-clear")).toHaveCount(0);
    await box.fill("ms");
    await expect(picker(page).getByTestId("token-favorites")).toHaveCount(0);
    await expect(picker(page).getByTestId("token-recent")).toHaveCount(0);
    await expect(picker(page).getByTestId("token-row-mSOL")).toBeVisible();
    await expect(picker(page).getByTestId("token-row-ETH")).toHaveCount(0);
    const x = picker(page).getByTestId("token-search-clear");
    await expect(x).toHaveAttribute("aria-label", "Clear search");
    await x.click();
    await expect(box).toHaveValue("");
    await expect(box).toBeFocused();
    await expect(x).toHaveCount(0);
    await expect(picker(page).getByTestId("token-favorites")).toBeVisible();
    await expect(picker(page).getByTestId("token-recent")).toBeVisible();
    await expect(picker(page).getByTestId("token-row-ETH")).toBeVisible();
  });
});

test.describe("Storage", () => {
  test("favorites and Recent survive a reload, per chain, in this browser's storage only", async ({ page }) => {
    await toPicker(page);
    await picker(page).getByTestId("token-star-ETH").click();
    await pickAndReopen(page, "SOL");
    expect(await page.evaluate((k) => JSON.parse(localStorage.getItem(k)!), KEY)).toEqual({ favorites: [expect.any(String)], recent: [expect.any(String)] });
    await page.reload();
    await page.getByTestId("create-pool-toggle").click();
    await page.getByTestId("choose-simple").click();
    await open(page);
    await expect(picker(page).getByTestId("token-fav-ETH")).toBeVisible();
    await expect.poll(() => recentOrder(page)).toEqual(["SOL"]);
    // another chain starts empty
    await page.keyboard.press("Escape");
    await pickChain(page, "200010");
    await page.goto("/pools"); // the chain choice is kept; the form starts closed
    await page.getByTestId("create-pool-toggle").click();
    await page.getByTestId("choose-simple").click();
    await open(page);
    await expect(picker(page).getByTestId("token-favorites")).toHaveCount(0);
    await expect(picker(page).getByTestId("token-recent")).toHaveCount(0);
  });

  test("a picker with a shorter token list keeps what another picker saved (one key per chain)", async ({ page }) => {
    await toPicker(page);
    // mSOL is on a concentrated pool only: the create-pool picker has it, the swap picker does not
    await picker(page).getByTestId("token-star-mSOL").click();
    await pickAndReopen(page, "mSOL");
    await page.keyboard.press("Escape");
    await page.goto("/");
    await page.getByTestId("token-in").click();
    const swapPicker = page.getByTestId("token-picker");
    await expect(swapPicker).toBeVisible();
    await expect(swapPicker.getByTestId("token-row-mSOL")).toHaveCount(0);
    await swapPicker.getByTestId("token-row-USDC").click(); // a pick in the swap picker saves its own recent
    await expect(swapPicker).toHaveCount(0);
    await page.goto("/pools");
    await page.getByTestId("create-pool-toggle").click();
    await page.getByTestId("choose-simple").click();
    await open(page);
    await expect(picker(page).getByTestId("token-fav-mSOL")).toBeVisible();
    await expect.poll(() => recentOrder(page)).toEqual(["USDC", "mSOL"]);
  });

  test("a saved mint the token list does not know is dropped", async ({ page }) => {
    await page.addInitScript((k) => {
      try { if (!localStorage.getItem(k)) localStorage.setItem(k, JSON.stringify({ favorites: ["NoSuchMint1111111111111111111111111111111"], recent: ["NoSuchMint1111111111111111111111111111111"] })); } catch { /* none */ }
    }, KEY);
    await toPicker(page);
    await expect(picker(page).getByTestId("token-favorites")).toHaveCount(0);
    await expect(picker(page).getByTestId("token-recent")).toHaveCount(0);
  });

  test("with the picker's storage blocked, the picker works and nothing is kept", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => {
      const get = Storage.prototype.getItem, set = Storage.prototype.setItem;
      Storage.prototype.getItem = function (k: string) { if (String(k).startsWith("rome-dex:picker")) throw new DOMException("blocked", "SecurityError"); return get.call(this, k); };
      Storage.prototype.setItem = function (k: string, v: string) { if (String(k).startsWith("rome-dex:picker")) throw new DOMException("blocked", "QuotaExceededError"); return set.call(this, k, v); };
    });
    await toPicker(page);
    await picker(page).getByTestId("token-star-ETH").click();
    await expect(picker(page).getByTestId("token-fav-ETH")).toBeVisible(); // in memory while the window is open
    await picker(page).getByTestId("token-search").fill("so");
    await picker(page).getByTestId("token-search-clear").click();
    await picker(page).getByTestId("token-row-SOL").click();
    await expect(page.getByTestId("pool-token-a")).toContainText("SOL");
    await open(page);
    await expect(picker(page).getByTestId("token-favorites")).toHaveCount(0); // nothing was kept
    expect(errors).toEqual([]);
  });
});

for (const scheme of ["dark", "light"] as const) {
  test(`with the Rome look on (${scheme}): star, chip, Recent and x work and fit at 390 px`, async ({ page }) => {
    await setup(page, scheme);
    await page.setViewportSize({ width: 390, height: 844 });
    await toPicker(page);
    await expect.poll(() => page.evaluate(() => document.documentElement.getAttribute("data-rome-theme"))).toBe(scheme);
    for (const s of ["SOL", "ETH"]) await picker(page).getByTestId(`token-star-${s}`).click();
    await pickAndReopen(page, "USDC");
    await expect(picker(page).getByTestId("token-fav-SOL")).toBeVisible();
    await expect(picker(page).getByTestId("token-recent-USDC")).toBeVisible();
    await picker(page).getByTestId("token-search").fill("e");
    await expect(picker(page).getByTestId("token-search-clear")).toBeVisible();
    // nothing sticks out of the window
    const over = await picker(page).evaluate((dlg) => {
      const r = dlg.getBoundingClientRect();
      return Array.from(dlg.querySelectorAll("button, input")).filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && (b.right > r.right + 1 || b.left < r.left - 1); }).length;
    });
    expect(over).toBe(0);
    // the star keeps a visible focus ring
    await picker(page).getByTestId("token-search-clear").click();
    await picker(page).getByTestId("token-star-SOL").focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    const ring = await picker(page).getByTestId("token-star-SOL").evaluate((e) => { const s = getComputedStyle(e); return { w: parseFloat(s.outlineWidth), style: s.outlineStyle }; });
    expect(ring.style).not.toBe("none");
    expect(ring.w).toBeGreaterThanOrEqual(2);
  });
}
