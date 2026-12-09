/**
 * Concentrated-pool screen UX: the range form starts usable, says which rule a bad band broke, resets per pool, shows
 * dollars, and the Positions rows link to their pool. Reads the live Hadrian pools; mock wallets; nothing is signed or sent.
 */
import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { connectWallet } from "./helpers";
import fs from "node:fs";
import path from "node:path";
import { tickToPrice } from "../lib/clmm-quote";

const REAL = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "scripts", "stub-data", "clmm-real.json"), "utf8"));
const priceOf = (tick: number) => String(tickToPrice(tick, REAL.decimals0, REAL.decimals1));

const DEPLOYER_SOL = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "scripts", "stub-data", "deployer.json"), "utf8"),
).upgradeAuthority as string;

async function solWallet(page: Page, pk: string) {
  await page.addInitScript((pubkey) => {
    const provider = { isPhantom: true, publicKey: null, connect: async () => ({ publicKey: { toString: () => pubkey } }), disconnect: async () => {}, signTransaction: async (tx: unknown) => tx };
    const w = window as unknown as Record<string, unknown>;
    w.phantom = { solana: provider };
    w.solana = provider;
  }, pk);
}

const AFTER = process.env.LAYOUT_SHOTS ?? "";
async function shot(page: Page, name: string) { if (AFTER) await page.screenshot({ path: `${AFTER}/${name}.png`, fullPage: true }); }

test.describe("Concentrated pool UX", () => {
  test("no wallet: the card has its own Connect wallet button; the page says 'Concentrated pool'", async ({ page }) => {
    await page.goto("/clmm");
    await expect(page.getByRole("heading", { name: "Concentrated pool" })).toBeVisible();
    await expect(page.getByTestId("clmm-connect-btn")).toBeVisible({ timeout: 15_000 });
    await page.getByTestId("clmm-connect-btn").click();
    await expect(page.getByTestId("wallet-chooser")).toBeVisible();
    await shot(page, "no-wallet");
  });

  test("the band starts at +-10%, the chip is marked, the whole range is one chip, and pool card says 'Liquidity at this price'", async ({ page }) => {
    await solWallet(page, DEPLOYER_SOL);
    await page.goto("/clmm");
    await connectWallet(page, "solana");
    await expect(page.getByTestId("clmm-lower")).not.toHaveValue("", { timeout: 20_000 });
    await expect(page.getByTestId("clmm-preset-±10%")).toHaveAttribute("aria-pressed", "true");
    const lo = parseFloat(await page.getByTestId("clmm-lower").inputValue()), hi = parseFloat(await page.getByTestId("clmm-upper").inputValue());
    expect(lo).toBeLessThan(hi);
    await page.getByTestId("clmm-amount").fill("0.1");
    await expect(page.getByTestId("clmm-preview")).toBeVisible();
    await expect(page.getByTestId("clmm-open-btn")).not.toHaveText("Set a price band");
    await page.getByTestId("clmm-preset-all").click();
    await expect(page.getByTestId("clmm-preset-all")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("clmm-preset-±10%")).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByTestId("clmm-band-invalid")).toHaveCount(0); // the whole range is a valid band
    await expect(page.getByTestId("clmm-pool-card")).toContainText("Liquidity at this price");
    await shot(page, "default-band");
  });

  test("each bad band says which rule it broke, in the error colour", async ({ page }) => {
    await solWallet(page, DEPLOYER_SOL);
    await page.goto("/clmm");
    await connectWallet(page, "solana");
    await expect(page.getByTestId("clmm-lower")).not.toHaveValue("", { timeout: 20_000 });
    await page.getByTestId("clmm-lower").fill("90");
    await page.getByTestId("clmm-upper").fill("80");
    await expect(page.getByTestId("clmm-band-invalid")).toHaveText("Min must be below max.");
    await expect(page.getByTestId("clmm-band-invalid")).toHaveClass(/err/);
    await page.getByTestId("clmm-lower").fill("0.000001");
    await page.getByTestId("clmm-upper").fill("100000000");
    await expect(page.getByTestId("clmm-band-invalid")).toContainText("Min is below the lowest price this pool supports");
    await shot(page, "bad-band");
  });

  test("picking another pool clears the typed band and amount, then starts that pool's default band", async ({ page }) => {
    await solWallet(page, DEPLOYER_SOL);
    await page.goto("/clmm");
    await connectWallet(page, "solana");
    await expect(page.getByTestId("clmm-lower")).not.toHaveValue("", { timeout: 20_000 });
    await page.getByTestId("clmm-lower").fill("90");
    await page.getByTestId("clmm-amount").fill("7");
    await page.getByTestId("clmm-pool-picker").click();
    await page.locator('[data-testid^="clmm-pool-option-"]').nth(1).click();
    await expect(page.getByTestId("clmm-amount")).toHaveValue("");
    await expect(page.getByTestId("clmm-lower")).not.toHaveValue("90");
  });

  // The starting band is centred on THE PICKED pool's own price: the same on a deep link and after a pick.
  // The band's inputs are in the band's own units ("{S1} per {S0}", the pool's price), so the price to compare with is the one the band's own line gives
  // ("pool trades near X"). The price card may lead with the other token (a pair like SOL/mSOL reads "1 mSOL = 1.0008 SOL", the inverse).
  const poolPrice = async (page: Page) => {
    const sub = page.locator(".sub", { hasText: "pool trades near" }).first();
    await expect(sub).toContainText(/pool trades near [\d]/, { timeout: 25_000 });
    const line = await sub.innerText();
    const [, s1, s0] = line.match(/^\s*(\S+) per (\S+) /) ?? [];
    return { price: parseFloat((line.match(/pool trades near ([\d,.]+)/)?.[1] ?? "").replace(/,/g, "")), s0, s1 };
  };
  // The page's own price card ("1 A = M B", read apart from the panel) agrees with the panel's price: M is the price when A is the pool's first
  // token, and 1/M when the card leads with the other token (the pair is shown flipped).
  const expectCardAgrees = async (page: Page, p: { price: number; s0: string; s1: string }) => {
    const card = (await page.getByTestId("clmm-price").innerText()).match(/^1 (\S+) = ([\d,.]+) (\S+)$/);
    expect(card, "the price card reads '1 A = M B'").not.toBeNull();
    const [, a, m, b] = card!;
    const shown = parseFloat(m.replace(/,/g, ""));
    expect([a, b].sort()).toEqual([p.s0, p.s1].sort());
    const expected = a === p.s0 ? p.price : 1 / p.price;
    expect(Math.abs(shown / expected - 1), `card ${a} = ${shown} ${b} vs panel price ${p.price} (${p.s1} per ${p.s0})`).toBeLessThan(0.01);
  };
  const expectBandAroundPrice = async (page: Page, price: number) => {
    const lo = parseFloat(await page.getByTestId("clmm-lower").inputValue()), hi = parseFloat(await page.getByTestId("clmm-upper").inputValue());
    expect(lo / price).toBeGreaterThan(0.87); expect(lo / price).toBeLessThan(0.93);
    expect(hi / price).toBeGreaterThan(1.07); expect(hi / price).toBeLessThan(1.13);
    await expect(page.getByTestId("clmm-preset-±10%")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("clmm-open-btn")).not.toHaveText("Set a price band");
  };
  const poolKeys = async (page: Page) => {
    await page.getByTestId("clmm-pool-picker").click();
    const ids = await page.locator('[data-testid^="clmm-pool-option-"]').evaluateAll((els) => els.map((e) => (e.getAttribute("data-testid") ?? "").replace("clmm-pool-option-", "")));
    await page.keyboard.press("Escape");
    return ids;
  };

  test("a link to ANY pool starts that pool's own +-10% band (not blank, not another pool's)", async ({ page }) => {
    await solWallet(page, DEPLOYER_SOL);
    await page.goto("/clmm");
    await connectWallet(page, "solana");
    await expect(page.getByTestId("clmm-lower")).not.toHaveValue("", { timeout: 20_000 });
    const keys = await poolKeys(page);
    expect(keys.length).toBeGreaterThan(1);
    for (const key of keys) {
      await page.goto(`/clmm?pool=${key}`);
      await expect(page.getByTestId("clmm-lower")).not.toHaveValue("", { timeout: 25_000 });
      await expect(page.getByTestId("clmm-price")).toContainText(" = ", { timeout: 25_000 });
      const pp = await poolPrice(page);
      await expectBandAroundPrice(page, pp.price);
      await expectCardAgrees(page, pp);
    }
  });

  test("picking each pool in turn starts that pool's own +-10% band, with no leftover from the last pool", async ({ page }) => {
    await solWallet(page, DEPLOYER_SOL);
    await page.goto("/clmm");
    await connectWallet(page, "solana");
    await expect(page.getByTestId("clmm-lower")).not.toHaveValue("", { timeout: 20_000 });
    const keys = await poolKeys(page);
    for (const key of [...keys.slice(1), ...keys.slice(0, 1)]) {
      await page.getByTestId("clmm-pool-picker").click();
      await page.getByTestId(`clmm-pool-option-${key}`).click();
      await expect(page.getByTestId("clmm-amount")).toHaveValue("");
      await expect(page.getByTestId("clmm-lower")).not.toHaveValue("", { timeout: 25_000 });
      await expect(page.getByTestId("clmm-price")).toContainText(" = ", { timeout: 25_000 });
      // The price on the card and in the panel are both the new pool's: wait for the card, then compare the band to it.
      const pp = await poolPrice(page);
      await expectBandAroundPrice(page, pp.price);
      await expectCardAgrees(page, pp);
    }
  });

  test("two deposit boxes (each with a balance and Max); either fills the other; a one-sided band shuts the token it does not take", async ({ page }) => {
    await solWallet(page, DEPLOYER_SOL);
    await page.goto("/clmm");
    await connectWallet(page, "solana");
    await expect(page.getByTestId("clmm-lower")).not.toHaveValue("", { timeout: 20_000 });
    await expect(page.getByTestId("clmm-price")).toContainText(" = ", { timeout: 25_000 });
    const price = (await poolPrice(page)).price;
    const band = async (lo: number, hi: number) => {
      await page.getByTestId("clmm-lower").fill(String(lo)); await page.getByTestId("clmm-upper").fill(String(hi));
      await page.getByTestId("clmm-upper").blur();
    };
    // in range: typing in the second box fills the first, and typing in the first fills the second
    await expect(page.getByTestId("clmm-one-sided")).toHaveCount(0);
    await expect(page.getByTestId("clmm-bal0")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("clmm-max1")).toBeVisible();
    await page.getByTestId("clmm-amount1").fill("1");
    await expect(page.getByTestId("clmm-amount")).not.toHaveValue("", { timeout: 10_000 });
    await expect(page.getByTestId("clmm-preview")).toBeVisible();
    await page.getByTestId("clmm-amount").fill("0.5");
    await expect(page.getByTestId("clmm-amount1")).not.toHaveValue("1");
    await shot(page, "two-boxes");
    // wholly below the price: only the second token is taken; the first box is shut, and a number in the second counts
    await page.getByTestId("clmm-amount").fill("");
    await page.getByTestId("clmm-amount1").fill("");
    await band(price * 0.8, price * 0.9);
    await expect(page.getByTestId("clmm-one-sided")).toContainText("deposits only");
    await expect(page.getByTestId("clmm-amount")).toBeDisabled();
    await page.getByTestId("clmm-amount1").fill("1");
    await expect(page.getByTestId("clmm-preview")).toBeVisible();
    await expect(page.getByTestId("clmm-preview")).toContainText("0 ");
    // wholly above: only the first token
    await page.getByTestId("clmm-amount1").fill("");
    await band(price * 1.1, price * 1.2);
    await expect(page.getByTestId("clmm-one-sided")).toContainText("deposits only");
    await expect(page.getByTestId("clmm-amount1")).toBeDisabled();
    await page.getByTestId("clmm-amount").fill("1");
    await expect(page.getByTestId("clmm-preview")).toBeVisible();
    await shot(page, "one-sided-band");
  });

  test("a browser that never opened the position still lists it, because the chain's list (server read) feeds the screen; a failed read leaves the screen working", async ({ page }) => {
    let asked = "";
    await page.route((url) => url.pathname === "/api/clmm-positions", async (route) => {
      asked = route.request().url();
      await route.fulfill({ json: { bands: [{ pool: REAL.pool, lower: REAL.positionLower, upper: REAL.positionUpper }] } });
    });
    await solWallet(page, DEPLOYER_SOL);
    await page.goto("/clmm?pool=" + REAL.pool);
    await connectWallet(page, "solana");
    // nothing typed, nothing saved in this browser: the position comes from the chain's list
    await expect(page.getByTestId(`clmm-pos-${REAL.positionLower}-${REAL.positionUpper}`)).toBeVisible({ timeout: 25_000 });
    expect(asked).toContain(`owner=${DEPLOYER_SOL}`);
    await page.goto("/positions");
    await expect(page.getByTestId("clmm-portfolio-manage").first()).toHaveAttribute("href", /\/clmm\?pool=/, { timeout: 25_000 });
    await shot(page, "server-positions");
  });

  test("when the server cannot list positions, the form still works and says no positions yet", async ({ page }) => {
    await page.route((url) => url.pathname === "/api/clmm-positions", (route) => route.fulfill({ status: 502, json: { error: "down" } }));
    await solWallet(page, "11111111111111111111111111111112");
    await page.goto("/clmm");
    await connectWallet(page, "solana");
    await expect(page.getByTestId("clmm-lower")).not.toHaveValue("", { timeout: 20_000 });
    await expect(page.getByTestId("clmm-no-positions")).toBeVisible();
  });

  test("phone: the over-balance note is not cut off", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await solWallet(page, DEPLOYER_SOL);
    await page.goto("/clmm");
    await connectWallet(page, "solana");
    await expect(page.getByTestId("clmm-lower")).not.toHaveValue("", { timeout: 20_000 });
    await page.getByTestId("clmm-amount").fill("99999999");
    const note = page.getByTestId("clmm-balance-note");
    await expect(note).toBeVisible({ timeout: 20_000 });
    expect(await note.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
    await expect(note).toContainText(","); // figures have thousands separators
    await shot(page, "over-balance-phone");
  });

  test("a position you hold: it shows what it holds, the Withdraw & close review, part-withdraw chips, a Manage link; the same band says 'Add to your position'", async ({ page }) => {
    await solWallet(page, DEPLOYER_SOL);
    await page.goto("/clmm");
    await connectWallet(page, "solana");
    await expect(page.getByTestId("clmm-price")).not.toHaveText("—", { timeout: 20_000 });
    await page.getByTestId("clmm-track-toggle").click();
    await page.getByTestId("clmm-track-lower").fill(priceOf(REAL.positionLower));
    await page.getByTestId("clmm-track-upper").fill(priceOf(REAL.positionUpper));
    await page.getByTestId("clmm-track-btn").click();
    const card = page.getByTestId(`clmm-pos-${REAL.positionLower}-${REAL.positionUpper}`);
    await expect(card).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("clmm-pos-holds")).toContainText("≈");
    await expect(page.getByTestId("clmm-close-review")).toContainText("pays you about");
    await expect(page.getByTestId(`clmm-part-50-${REAL.positionLower}-${REAL.positionUpper}`)).toBeVisible();
    // The same band typed in the form adds to the position instead of opening a second one.
    await page.getByTestId("clmm-lower").fill(priceOf(REAL.positionLower));
    await page.getByTestId("clmm-upper").fill(priceOf(REAL.positionUpper));
    await page.getByTestId("clmm-amount").fill("0.0001");
    await expect(page.getByTestId("clmm-open-btn")).toHaveText(/Add to your position|Not enough|Insufficient/, { timeout: 20_000 });
    // Positions page: the row links to its pool and counts toward the total.
    await page.goto("/positions"); // the wallet stays connected across the reload
    await expect(page.getByTestId("clmm-portfolio-manage").first()).toHaveAttribute("href", /\/clmm\?pool=/, { timeout: 25_000 });
    await expect(page.getByTestId("clmm-portfolio-holds").first()).toContainText("≈");
    await shot(page, "held-position");
  });
});

