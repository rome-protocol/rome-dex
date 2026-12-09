/**
 * liqpositions.spec.ts — the liquidity panel's reasons and the Positions screen.
 *   - a button that cannot be pressed says why: "Enter an amount", "Amount too small", "Insufficient X"
 *   - with no wallet "Connect wallet" is enabled and opens the wallet chooser (Add and Remove)
 *   - Add shows the pool price the deposit uses
 *   - the preview shows every decimal (a tiny add never reads "0 USDC + 0 SOL")
 *   - /pools/<id>?tab=remove opens the Remove tab
 *   - Positions: no "Fees earned" (it printed the LP balance); the card says "LP tokens"; Withdraw opens Remove
 * /api/pools and the Solana RPC are answered by this file; nothing reaches a chain. Screenshots go to $LIQPOS_SHOTS when set.
 * The pool: 200 USDC and 1 SOL, 400 LP (1 USDC = 0.005 SOL, 1 SOL = 200 USDC).
 */
import { type Page, type APIRequestContext } from "@playwright/test";
import { test, expect } from "./fixtures";
import { Keypair, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { connectWallet, tokenAccountInfo } from "./helpers";
import { injectSolWallet } from "./testWallets";

const SHOTS = process.env.LIQPOS_SHOTS;
const MOCK_EOA = "0x1111222233334444555566667777888899990000";
const MOCK_PHANTOM = "9nMkHfQ3Zq3nJvN2rGpWm4tYxD9sVqZbRcAeFuHnPkLm";
const ETH_SCRIPT = `window.ethereum = { isMetaMask: true, request: async ({ method }) => { if (method === 'eth_requestAccounts' || method === 'eth_accounts') return ['${MOCK_EOA}']; if (method === 'eth_chainId') return '0x30D4A'; if (method === 'net_version') return '200010'; return null; }, on: () => {}, removeListener: () => {} };`;
const SOL_SCRIPT = `window.solana = { isPhantom: true, isConnected: false, connect: async () => { window.solana.isConnected = true; return { publicKey: { toString: () => '${MOCK_PHANTOM}' } }; }, disconnect: async () => { window.solana.isConnected = false; } };`;

async function mints(request: APIRequestContext) {
  const chains = (await (await request.get("/api/chains", { maxRetries: 3 })).json()) as { chainId: string; dex: { tiers: { pairId: string; tier: string; mintA: string; mintB: string; poolMint: string }[] } }[];
  const t = chains.find((x) => x.chainId === "200010")!.dex.tiers.find((x) => x.pairId === "USDC-SOL" && x.tier === "0.30%")!;
  return { usdc: new PublicKey(t.mintA), lp: new PublicKey(t.poolMint) };
}
const ata = (owner: PublicKey, mint: PublicKey) => getAssociatedTokenAddressSync(mint, owner, true).toBase58();

async function mockPools(page: Page) {
  await page.route((url) => url.pathname === "/api/pools", async (route) => {
    const chains = (await (await page.request.get("/api/chains", { maxRetries: 3 })).json()) as { chainId: string; dex: { tiers: Record<string, unknown>[] } }[];
    const c = chains.find((x) => x.chainId === "200010")!;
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

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.setViewportSize({ width: 520, height: 1700 });
  await page.addStyleTag({ content: ".top { position: static !important; }" });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByTestId("liquidity-panel").screenshot({ path: `${SHOTS}/${name}.png` });
}

const addBtn = (page: Page) => page.getByTestId("add-liquidity-btn");
const removeBtn = (page: Page) => page.getByTestId("remove-liquidity-btn");

test.describe("Liquidity panel: no wallet", () => {
  test("Connect wallet is enabled on Add and Remove and opens the one wallet chooser", async ({ page }) => {
    await page.addInitScript(ETH_SCRIPT);
    await page.addInitScript(SOL_SCRIPT);
    await mockPools(page);
    await page.goto("/pools/30");
    await expect(page.getByTestId("liquidity-panel")).toBeVisible({ timeout: 15_000 });
    await expect(addBtn(page)).toHaveText("Connect wallet");
    await expect(addBtn(page)).toBeEnabled();
    await shot(page, "nowallet-add");
    await addBtn(page).click();
    await expect(page.getByTestId("wallet-chooser")).toBeVisible();
    await expect(page.getByTestId("wallet-option-evm-injected")).toBeVisible();
    await expect(page.getByTestId("wallet-option-solana-phantom")).toBeVisible();
    await page.keyboard.press("Escape");
    // Remove: the same control.
    await page.goto("/pools/30?tab=remove");
    await expect(page.getByTestId("liq-tab-remove")).toHaveAttribute("aria-selected", "true");
    await expect(removeBtn(page)).toHaveText("Connect wallet");
    await expect(removeBtn(page)).toBeEnabled();
    await shot(page, "nowallet-remove");
    await removeBtn(page).click();
    await expect(page.getByTestId("wallet-chooser")).toBeVisible();
  });
});

test.describe("Liquidity panel and Positions (Solana wallet)", () => {
  test.setTimeout(90_000);
  let kp: Keypair;
  test.beforeEach(async ({ page }) => {
    kp = Keypair.generate();
    await injectSolWallet(page, kp);
    await mockPools(page);
  });

  test("the buttons say why; the price line and the full-decimal preview", async ({ page, request }) => {
    const m = await mints(request);
    await mockSolRpc(page, { [ata(kp.publicKey, m.usdc)]: "10000000000", [ata(kp.publicKey, m.lp)]: "5000000" }, 3_000_000_000);
    await page.goto("/pools/30");
    await expect(page.getByTestId("liquidity-panel")).toBeVisible({ timeout: 15_000 });
    await connectWallet(page, "solana");
    await expect(page.getByTestId("liq-balance-a")).toBeVisible({ timeout: 15_000 });

    // The pool price the deposit uses, with nothing typed.
    // The line opens as the pair is named (SOL / USDC: the quote token last); the flip swaps the two tokens.
    await expect(page.getByTestId("liq-price-a")).toContainText("1 SOL = 200 USDC");
    await page.getByTestId("liq-price-flip").click();
    await expect(page.getByTestId("liq-price-a")).toContainText("1 USDC = 0.005 SOL");
    await page.getByTestId("liq-price-flip").click();
    await expect(page.getByTestId("liq-price-a")).toContainText("1 SOL = 200 USDC");

    // Nothing entered, zero and a lone dot: "Enter an amount", disabled.
    for (const v of ["", "0", "0.00", "."]) {
      await page.getByTestId("liq-add-input").fill(v);
      await expect(addBtn(page)).toHaveText("Enter an amount");
      await expect(addBtn(page)).toBeDisabled();
    }
    await shot(page, "add-enter-an-amount");

    // One lamport of SOL is less than any LP unit: "Amount too small".
    await page.getByTestId("liq-add-input-b").fill("0.000000001");
    await expect(addBtn(page)).toHaveText("Amount too small");
    await expect(addBtn(page)).toBeDisabled();
    await shot(page, "add-amount-too-small");

    // The smallest deposit reads in full, never "0 USDC + 0 SOL".
    await page.getByTestId("liq-add-input").fill("0.000001");
    await expect(addBtn(page)).toHaveText("Add liquidity");
    await expect(page.getByTestId("paired-b")).toHaveText("0.000001 USDC + 0.000000005 SOL");
    await expect(page.getByTestId("lp-minted")).toHaveText("0.000002");
    await expect(page.getByTestId("pool-share")).toHaveText("<0.0001%");
    await shot(page, "add-full-decimals");

    // A deposit above the USDC balance is Insufficient USDC.
    await page.getByTestId("liq-add-input").fill("20000");
    await expect(addBtn(page)).toHaveText("Insufficient USDC");
    await expect(addBtn(page)).toBeDisabled();

    // Remove: nothing entered, then more than held.
    await page.getByTestId("liq-tab-remove").click();
    await expect(removeBtn(page)).toHaveText("Enter an amount");
    await expect(removeBtn(page)).toBeDisabled();
    await shot(page, "remove-enter-an-amount");
    await page.getByTestId("liquidity-panel").locator("input.amt").fill("0.000004");
    await expect(removeBtn(page)).toHaveText("Remove liquidity");
    await expect(page.getByTestId("liquidity-panel")).toContainText("0.000002 USDC");
    await expect(page.getByTestId("liquidity-panel")).toContainText("0.00000001 SOL");
    await page.getByTestId("liquidity-panel").locator("input.amt").fill("6");
    await expect(removeBtn(page)).toHaveText("Insufficient LP");
  });

  test("Positions: LP tokens instead of a wrong fees line; Withdraw opens the Remove tab", async ({ page, request }) => {
    const m = await mints(request);
    await mockSolRpc(page, { [ata(kp.publicKey, m.lp)]: "5000000" }, 1_000_000_000);
    await page.goto("/positions");
    await connectWallet(page, "solana");
    const card = page.locator(".poscard").first();
    await expect(card).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("Fees earned")).toHaveCount(0);
    await expect(card.getByTestId("pos-lp")).toHaveText("5");
    await expect(card).toContainText("LP tokens");
    await expect(page.locator(".stats .stat")).toHaveCount(2);
    await expect(card.getByTestId("pos-manage")).toHaveAttribute("href", "/pools/30");
    await expect(card.getByTestId("pos-withdraw")).toHaveAttribute("href", "/pools/30?tab=remove");
    if (SHOTS) { await page.setViewportSize({ width: 1100, height: 900 }); await page.screenshot({ path: `${SHOTS}/positions.png` }); }
    await card.getByTestId("pos-withdraw").click();
    await expect(page).toHaveURL(/\/pools\/30\?tab=remove$/);
    await expect(page.getByTestId("liq-tab-remove")).toHaveAttribute("aria-selected", "true", { timeout: 15_000 });
    await expect(removeBtn(page)).toHaveText("Enter an amount");
    await shot(page, "withdraw-opens-remove");
  });
});
