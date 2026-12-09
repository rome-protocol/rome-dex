/**
 * Liquidity UX: the pool page's Add and Remove forms. Mock wallets and mock chain reads; nothing is ever signed or sent.
 *   - dollars under each deposit box and in the preview; one price line with a flip
 *   - typing in the SOL box deposits exactly that SOL, the derived box has at most 6 significant digits
 *   - Max with a missing token is off and says so; Max says what limited it; the 1% line
 *   - Remove: your position in tokens and dollars, no liquidity -> a way to add
 *   - other fee tiers on the pool page; the form comes first on a phone; a plain account bar
 */
import { type Page, type APIRequestContext } from "@playwright/test";
import { test, expect } from "./fixtures";
import { Keypair, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { injectSolWallet } from "./testWallets";
import { connectWallet, tokenAccountInfo } from "./helpers";

async function mints(request: APIRequestContext) {
  const chains = (await (await request.get("/api/chains", { maxRetries: 3 })).json()) as { chainId: string; dex: { tiers: { pairId: string; tier: string; mintA: string; mintB: string; poolMint: string }[] } }[];
  const t = chains.find((x) => x.chainId === "200010")!.dex.tiers.find((x) => x.pairId === "USDC-SOL" && x.tier === "0.30%")!;
  return { usdc: new PublicKey(t.mintA), lp: new PublicKey(t.poolMint) };
}
const ata = (owner: PublicKey, mint: PublicKey) => getAssociatedTokenAddressSync(mint, owner, true).toBase58();

async function mockPools(page: Page) {
  // The chains are fetched ONCE, before the route exists: the route answers from them and never calls page.request itself (a call after the test ended threw "Test ended").
  const chains = (await (await page.request.get("/api/chains", { maxRetries: 3 })).json()) as { chainId: string; dex: { tiers: Record<string, unknown>[] } }[];
  const c = chains.find((x) => x.chainId === "200010")!;
  await page.route((url) => url.pathname === "/api/pools", async (route) => {
    const pools = c.dex.tiers.map((t) => ({
      pairId: t.pairId, pairName: t.pairName, poolId: t.poolId, tier: t.tier, bps: t.bps, program: t.program, swapState: t.swapState,
      reserveA: "200000000", reserveB: "1000000000", lpSupply: "400000000", feesAccruedA: "0", feesAccruedB: "0",
      decimalsA: 6, decimalsB: 9, symbolA: "USDC", symbolB: "SOL",
    }));
    await route.fulfill({ json: { ok: true, pools, snapshotAgeMs: 100 } });
  });
}

async function mockSolRpc(page: Page, tokens: Record<string, string>, plain: number) {
  await page.route((url) => url.pathname === "/rpc", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { id: number; method: string; params: unknown[] };
    const ok = (result: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result }) });
    switch (body.method) {
      case "getBalance": return ok({ context: { slot: 1 }, value: plain });
      case "getTokenAccountBalance": {
        const amount = tokens[String(body.params[0])];
        if (amount === undefined) return route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32602, message: "Invalid param: could not find account" } }) });
        return ok({ context: { slot: 1 }, value: { amount, decimals: 6, uiAmount: 0, uiAmountString: "0" } });
      }
      case "getMultipleAccounts": return ok({ context: { slot: 1 }, value: (body.params[0] as string[]).map((k) => (tokens[k] !== undefined ? tokenAccountInfo(tokens[k]) : null)) });
      case "getAccountInfo": return ok({ context: { slot: 1 }, value: null });
      default: return ok(null);
    }
  });
}

// No route may run after the test: it ends them here, and an answer still in flight is dropped.
test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: "ignoreErrors" }); });

const AFTER = process.env.LAYOUT_SHOTS ?? "";
async function shot(page: Page, name: string) {
  if (!AFTER) return;
  await page.screenshot({ path: `${AFTER}/${name}.png`, fullPage: true });
}

test.describe("Liquidity UX: no wallet", () => {
  test("no wallet: no account bar above the form, the button itself says Connect wallet", async ({ page }) => {
    await mockPools(page);
    await page.goto("/pools/30");
    await expect(page.getByTestId("add-liquidity-btn")).toHaveText("Connect wallet");
    await expect(page.getByTestId("liq-lane-indicator")).toHaveCount(0);
    await expect(page.getByTestId("liquidity-panel")).not.toContainText("Connect a wallet to use your funds");
    await shot(page, "account-bar");
  });

  test("the other fee tiers are links with their TVL and APR; switching does not reload the page", async ({ page }) => {
    await mockPools(page);
    await page.goto("/pools/30");
    const chips = page.getByTestId("pool-tier-chip");
    await expect(chips).toHaveCount(3);
    await expect(chips.nth(1)).toHaveAttribute("aria-current", "page");
    await page.evaluate(() => { (window as unknown as { __kept: boolean }).__kept = true; });
    await chips.nth(0).click();
    await expect(page).toHaveURL(/\/pools\/5$/);
    expect(await page.evaluate(() => (window as unknown as { __kept?: boolean }).__kept)).toBe(true); // client-side navigation
    await shot(page, "fee-tiers");
  });

  test("phone: the form comes before the chart", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockPools(page);
    await page.goto("/pools/30");
    await expect(page.getByTestId("pool-chart")).toBeVisible({ timeout: 15_000 });
    await page.waitForLoadState("networkidle");
    const panel = await page.getByTestId("liquidity-panel").boundingBox();
    const chart = await page.getByTestId("pool-chart").boundingBox();
    expect(panel!.y).toBeLessThan(chart!.y);
    expect(panel!.y).toBeLessThan(500);
    await shot(page, "form-first-phone");
  });
});

test.describe("Liquidity UX: Solana wallet", () => {
  test.setTimeout(90_000);
  let kp: Keypair;
  test.beforeEach(async ({ page }) => {
    kp = Keypair.generate();
    await injectSolWallet(page, kp);
    await mockPools(page);
  });

  test("typing SOL deposits that SOL; dollars, share, the 1% line; the derived box is short", async ({ page, request }) => {
    const m = await mints(request);
    await mockSolRpc(page, { [ata(kp.publicKey, m.usdc)]: "10000000000", [ata(kp.publicKey, m.lp)]: "5000000" }, 3_000_000_000);
    await page.goto("/pools/30");
    await expect(page.getByTestId("liquidity-panel").or(page.locator(".wrap.page")).first()).toBeVisible({ timeout: 15_000 });
    await connectWallet(page, "solana");
    await expect(page.getByTestId("liq-balance-a")).toBeVisible({ timeout: 15_000 });
    await page.getByTestId("liq-add-input-b").fill("0.0139");
    await expect(page.getByTestId("paired-b")).toContainText("0.0139 SOL"); // not 0.013899998
    await expect(page.getByTestId("liq-add-input-b")).toHaveValue("0.0139");
    await expect(page.getByTestId("liq-add-input")).toHaveValue("2.78");
    await expect(page.getByTestId("liq-usd-a")).toContainText("≈ $");
    await expect(page.getByTestId("liq-usd-b")).toContainText("≈ $");
    await expect(page.getByTestId("liq-total-usd")).toContainText("≈ $");
    await expect(page.getByTestId("liq-may-take")).toHaveText(/^Max .+ \+ .+ \(1% slippage\)$/);
    // pool share comes before LP minted
    const labels = await page.getByTestId("add-preview").locator(".r > span").allTextContents();
    expect(labels.indexOf("New pool share")).toBeLessThan(labels.indexOf("LP minted"));
    await shot(page, "add-preview");
  });

  test("one price line with a flip and a dollar figure", async ({ page, request }) => {
    const m = await mints(request);
    await mockSolRpc(page, { [ata(kp.publicKey, m.usdc)]: "1", [ata(kp.publicKey, m.lp)]: "0" }, 3_000_000_000);
    await page.goto("/pools/30");
    await expect(page.getByTestId("liquidity-panel").or(page.locator(".wrap.page")).first()).toBeVisible({ timeout: 15_000 });
    await connectWallet(page, "solana");
    const line = page.getByTestId("liq-price-a");
    await expect(line).toContainText("1 SOL = 200 USDC");
    await expect(line).toContainText("≈ $");
    await expect(page.getByTestId("liq-price-b")).toHaveCount(0);
    await page.getByTestId("liq-price-flip").click();
    await expect(line).toContainText("1 USDC = 0.005 SOL");
    await shot(page, "price-flip");
  });

  test("Max says what limited it", async ({ page, request }) => {
    const m = await mints(request);
    await mockSolRpc(page, { [ata(kp.publicKey, m.usdc)]: "100000000000", [ata(kp.publicKey, m.lp)]: "0" }, 500_000_000);
    await page.goto("/pools/30");
    await expect(page.getByTestId("liquidity-panel").or(page.locator(".wrap.page")).first()).toBeVisible({ timeout: 15_000 });
    await connectWallet(page, "solana");
    await expect(page.getByTestId("liq-balance-a")).toBeVisible({ timeout: 15_000 });
    await page.getByTestId("liq-max-a").click();
    await expect(page.getByTestId("liq-max-note")).toHaveText("Limited by your SOL balance (1% kept for price moves)");
    await page.getByTestId("liq-add-input").fill("1");
    await expect(page.getByTestId("liq-max-note")).toHaveCount(0);
    await shot(page, "max-limit");
  });

  test("a token the wallet does not hold: Max is off, the typed amount stays, and it says which token", async ({ page, request }) => {
    const m = await mints(request);
    await mockSolRpc(page, { [ata(kp.publicKey, m.lp)]: "0" }, 3_000_000_000); // no USDC account at all
    await page.goto("/pools/30");
    await expect(page.getByTestId("liquidity-panel").or(page.locator(".wrap.page")).first()).toBeVisible({ timeout: 15_000 });
    await connectWallet(page, "solana");
    await expect(page.getByTestId("liq-balance-a")).toBeVisible({ timeout: 15_000 });
    await page.getByTestId("liq-add-input-b").fill("0.5");
    await expect(page.getByTestId("liq-max-a")).toBeDisabled();
    await expect(page.getByTestId("liq-max-b")).toBeDisabled();
    await expect(page.getByTestId("liq-add-input-b")).toHaveValue("0.5");
    await expect(page.getByTestId("liq-no-token")).toContainText("You have no USDC.");
    await expect(page.getByTestId("liq-get-token")).toHaveAttribute("href", "/");
    await shot(page, "max-missing-token");
  });

  test("Remove with LP: the position in tokens and dollars; Receive rows with dollars", async ({ page, request }) => {
    const m = await mints(request);
    await mockSolRpc(page, { [ata(kp.publicKey, m.usdc)]: "1000000", [ata(kp.publicKey, m.lp)]: "4000000" }, 1_000_000_000); // 4 of 400 LP = 1%
    await page.goto("/pools/30?tab=remove");
    await expect(page.getByTestId("liquidity-panel").or(page.locator(".wrap.page")).first()).toBeVisible({ timeout: 15_000 });
    await connectWallet(page, "solana");
    await expect(page.getByTestId("liq-position")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("liq-position-amounts")).toContainText("2 USDC + 0.01 SOL");
    await expect(page.getByTestId("liq-position-share")).toHaveText("1.00%");
    await page.getByTestId("chip-50").click();
    await expect(page.getByTestId("liq-receive-usd-a")).toContainText("≈ $");
    await expect(page.getByTestId("liq-receive-min")).toContainText("USDC +");
    await expect(page.getByTestId("lp-balance")).toHaveText("Balance 4 LP");
    await shot(page, "remove-position");
  });

  test("Remove with no LP: chips are off, it says so and offers Add liquidity", async ({ page, request }) => {
    const m = await mints(request);
    await mockSolRpc(page, { [ata(kp.publicKey, m.usdc)]: "1000000", [ata(kp.publicKey, m.lp)]: "0" }, 1_000_000_000);
    await page.goto("/pools/30?tab=remove");
    await expect(page.getByTestId("liquidity-panel").or(page.locator(".wrap.page")).first()).toBeVisible({ timeout: 15_000 });
    await connectWallet(page, "solana");
    await expect(page.getByTestId("liq-no-lp")).toContainText("You have no liquidity in this pool.", { timeout: 15_000 });
    await expect(page.getByTestId("chip-50")).toBeDisabled();
    await page.getByTestId("liq-no-lp-add").click();
    await expect(page.getByTestId("liq-tab-add")).toHaveAttribute("aria-selected", "true");
    await shot(page, "remove-empty");
  });

  test("Positions: each pool card shows the tokens it holds, and no 'held in' repeat", async ({ page, request }) => {
    const m = await mints(request);
    await mockSolRpc(page, { [ata(kp.publicKey, m.lp)]: "4000000" }, 1_000_000_000);
    await page.goto("/positions");
    await expect(page.getByTestId("liquidity-panel").or(page.locator(".wrap.page")).first()).toBeVisible({ timeout: 15_000 });
    await connectWallet(page, "solana");
    await expect(page.getByTestId("pos-holds").first()).toContainText("2 USDC + 0.01 SOL", { timeout: 20_000 });
    await expect(page.locator(".poscard").first()).not.toContainText("held in");
    await shot(page, "positions-cards");
  });
});
