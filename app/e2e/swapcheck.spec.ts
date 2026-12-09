/**
 * swapcheck.spec.ts — what the swap screen shows and checks BEFORE anything is sent.
 *   - both balances are shown; SOL on the Solana lane counts plain SOL + wSOL minus the swap's own costs
 *   - Max / Half put plain text (no commas, every decimal) into the field, also at 1,000 and above
 *   - exact-out is checked against the most the swap may take (amount + 0.5%), not the amount shown
 *   - a fresh quote is taken after the click: a price that broke the reviewed bound stops the swap
 *   - an EVM wallet that cannot pay for every transaction is stopped before the first prompt, with the reason
 *   - after a swap lands the balances are read again
 *   - a failure after account setup landed does not say "Nothing moved"
 * /api/tiers, the Solana RPC (/rpc) and the chain's EVM RPC are answered by this file, so the numbers are
 * exact and nothing reaches a chain. Screenshots go to $SWAPCHECK_SHOTS when it is set.
 */
import { type Page, type APIRequestContext } from "@playwright/test";
import { test, expect } from "./fixtures";
import { Keypair, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { getBase58Decoder } from "@solana/kit";
import { connectWallet, mockEvmRpc, noOraclePrices } from "./helpers";

test.beforeEach(async ({ page }) => { await noOraclePrices(page); });
import { injectSolWallet } from "./testWallets";
import { evmPdaFor } from "../lib/walletActions";

const SHOTS = process.env.SWAPCHECK_SHOTS;
const EVM_ADDR = "0x1111222233334444555566667777888899990000";
const MOCK_HASH = "0x" + "ab".repeat(32);

interface Hadrian { romeEvmProgramId: string; usdc: PublicKey; wsol: PublicKey }
async function hadrian(request: APIRequestContext): Promise<Hadrian> {
  const chains = (await (await request.get("/api/chains", { maxRetries: 3 })).json()) as { chainId: string; romeEvmProgramId: string; dex: { tiers: { pairId: string; mintA: string; mintB: string }[] } }[];
  const c = chains.find((x) => x.chainId === "200010")!;
  const t = c.dex.tiers.find((x) => x.pairId === "USDC-SOL")!;
  return { romeEvmProgramId: c.romeEvmProgramId, usdc: new PublicKey(t.mintA), wsol: new PublicKey(t.mintB) };
}
const ata = (owner: PublicKey, mint: PublicKey) => getAssociatedTokenAddressSync(mint, owner, true).toBase58();

// ---- /api/tiers: one price for every tier, exact numbers --------------------------------------------------
interface TiersState {
  /** raw output per raw input, as a fraction num/den (exact-in); the same rate gives the input of an exact-out.
   *  1:1 raw means 1 USDC (6 decimals) buys 0.001 SOL (9 decimals). */
  num: bigint; den: bigint; calls: number;
  /** when set, /api/tiers answers this HTTP status with { error } (no tiers field), like the route does before a good snapshot. */
  failStatus?: number;
}
function tiersState(num = 1000n, den = 1000n): TiersState { return { num, den, calls: 0 }; }
async function mockTiers(page: Page, st: TiersState) {
  await page.route((url) => url.pathname === "/api/tiers", async (route) => {
    st.calls += 1;
    if (st.failStatus) return route.fulfill({ status: st.failStatus, json: { error: "no snapshot yet" } });
    const u = new URL(route.request().url());
    const dir = u.searchParams.get("dir") ?? "AtoB";
    const inRaw = u.searchParams.get("amountIn"), outRaw = u.searchParams.get("amountOut");
    const exactIn = inRaw != null;
    const amountIn = exactIn ? BigInt(inRaw!) : (BigInt(outRaw!) * st.den) / st.num;
    const amountOut = exactIn ? (amountIn * st.num) / st.den : BigInt(outRaw!);
    const row = (tier: string, bps: number, best: boolean) => ({
      tier, bps, swapState: "x", spotPrice: Number(st.num) / Number(st.den), amountIn: amountIn.toString(), amountOut: amountOut.toString(),
      feePaid: ((amountIn * BigInt(bps)) / 10_000n).toString(), isBest: best,
    });
    await route.fulfill({
      json: { pairId: "USDC-SOL", dir, mode: exactIn ? "exactIn" : "exactOut", bestTier: "0.30%", tiers: [row("0.05%", 5, false), row("0.30%", 30, true), row("1.00%", 100, false)], decimalsA: 6, decimalsB: 9 },
    });
  });
}

// ---- the Solana RPC (/rpc) ---------------------------------------------------------------------------------
interface SolState { plain: number; tokens: Record<string, string>; sent: string[]; landed: boolean;
  /** every token account the flow asks about exists (owned by the token program); default: none do, so setup steps are planned */
  accountsExist?: boolean }
const TOKEN_ACCOUNT = { data: [Buffer.alloc(165).toString("base64"), "base64"], executable: false, lamports: 2_039_280, owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", rentEpoch: 0, space: 165 };
async function mockSolRpc(page: Page, st: SolState) {
  await page.route((url) => url.pathname === "/rpc", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { id: number; method: string; params: unknown[] };
    const ok = (result: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result }) });
    switch (body.method) {
      case "getBalance": return ok({ context: { slot: 1 }, value: st.plain });
      case "getTokenAccountBalance": {
        const amount = st.tokens[String(body.params[0])];
        if (amount === undefined) return route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32602, message: "Invalid param: could not find account" } }) });
        return ok({ context: { slot: 1 }, value: { amount, decimals: 6, uiAmount: 0, uiAmountString: "0" } });
      }
      case "getMultipleAccounts": return ok({ context: { slot: 1 }, value: (body.params[0] as string[]).map(() => (st.accountsExist ? TOKEN_ACCOUNT : null)) });
      case "getAccountInfo": return ok({ context: { slot: 1 }, value: st.accountsExist ? TOKEN_ACCOUNT : null });
      case "getLatestBlockhash": return ok({ context: { slot: 1 }, value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1_000 } });
      case "simulateTransaction": return ok({ context: { slot: 1 }, value: { err: null, unitsConsumed: 30_000, logs: [] } });
      case "getRecentPrioritizationFees": return ok([]);
      case "getBlockHeight": return ok(900);
      case "sendTransaction": {
        const bytes = Buffer.from((body.params as string[])[0], "base64");
        st.sent.push(getBase58Decoder().decode(bytes.subarray(bytes.length - 64)));
        st.landed = true;
        return ok(st.sent[st.sent.length - 1]);
      }
      case "getSignatureStatuses": return ok({ context: { slot: 1 }, value: [st.landed ? { slot: 2, confirmations: null, err: null, confirmationStatus: "confirmed" } : null] });
      default: return ok(null);
    }
  });
}

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  // Tall enough that the whole card is on screen; the sticky header is let go of so it never covers the card.
  await page.setViewportSize({ width: 520, height: 1500 });
  await page.addStyleTag({ content: ".top { position: static !important; }" });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByTestId("swap-panel").screenshot({ path: `${SHOTS}/${name}.png` });
}

test.describe("Swap screen: checks before anything is sent (Solana wallet)", () => {
  test.setTimeout(90_000);
  let kp: Keypair, h: Hadrian, st: SolState, tiers: TiersState;

  test.beforeEach(async ({ page, request }) => {
    h = await hadrian(request);
    kp = Keypair.generate();
    st = { plain: 0, tokens: {}, sent: [], landed: false };
    tiers = tiersState();
    await injectSolWallet(page, kp);
    await mockTiers(page, tiers);
  });

  async function arrive(page: Page) {
    await mockSolRpc(page, st);
    await page.goto("/");
    await expect(page.getByTestId("swap-panel")).toBeVisible();
    await connectWallet(page, "solana");
  }

  test("a plain-SOL wallet can swap SOL: balance = plain + wSOL - rent for each account - 0.002 SOL, and it updates after the swap", async ({ page }) => {
    // 3 SOL plain, no wSOL account, no USDC account; 12.345678 USDC elsewhere would show as the output balance.
    st.plain = 3_000_000_000;
    st.tokens[ata(kp.publicKey, h.usdc)] = "12345678";
    await arrive(page);
    await page.getByTestId("flip-btn").click(); // pay SOL, receive USDC
    // 3 SOL - 2 accounts x 0.00203928 - 0.002 = 2.99392144; shown cut down to 6 decimals.
    await expect(page.getByTestId("wallet-balance")).toHaveText("Balance 2.993921 SOL");
    await expect(page.getByTestId("wallet-balance-out")).toHaveText("Balance 12.345678 USDC");
    await expect(page.getByTestId("wallet-balance-unreadable")).toHaveCount(0);

    // Max fills the spendable amount with every decimal, no commas, and it quotes and can be swapped.
    await page.getByTestId("max-btn").click();
    await expect(page.getByTestId("swap-input")).toHaveValue("2.99392144");
    await expect(page.getByTestId("quote-breakdown")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("swap-btn")).toHaveText("Swap SOL → USDC");
    await expect(page.getByTestId("swap-btn")).toBeEnabled();
    await shot(page, "solana-lane-balances-max");

    // One more lamport-sized step over the spendable amount is Insufficient.
    await page.getByTestId("swap-input").fill("2.99392145");
    await expect(page.getByTestId("swap-btn")).toHaveText("Insufficient SOL");
    await shot(page, "solana-lane-insufficient");

    // Swap 1 SOL: after it lands, the balance is read again (the wallet now holds 1.5 SOL plain).
    await page.getByTestId("swap-input").fill("1");
    await expect(page.getByTestId("swap-btn")).toHaveText("Swap SOL → USDC", { timeout: 15_000 });
    await page.getByTestId("swap-btn").click();
    await page.getByTestId("confirm-swap-btn").click();
    st.plain = 1_500_000_000;
    await expect(page.getByTestId("swap-status")).toContainText("Swapped", { timeout: 30_000 });
    expect(st.sent.length).toBeGreaterThanOrEqual(1);
    await expect(page.getByTestId("wallet-balance")).toHaveText("Balance 1.493921 SOL", { timeout: 15_000 });
  });

  test("Max at a balance of 1,000 or more is plain text and quotes; Half halves it", async ({ page }) => {
    st.plain = 1_000_000_000;
    st.tokens[ata(kp.publicKey, h.usdc)] = "1234567890"; // 1,234.56789 USDC
    await arrive(page);
    await expect(page.getByTestId("wallet-balance")).toHaveText("Balance 1234.56789 USDC");
    await page.getByTestId("max-btn").click();
    await expect(page.getByTestId("swap-input")).toHaveValue("1234.56789");
    await expect(page.getByTestId("quote-breakdown")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("swap-output")).not.toHaveValue("");
    await expect(page.getByTestId("swap-btn")).toHaveText("Swap USDC → SOL");
    await page.getByTestId("half-btn").click();
    await expect(page.getByTestId("swap-input")).toHaveValue("617.283945");
    await expect(page.getByTestId("quote-breakdown")).toBeVisible({ timeout: 15_000 });
    // A value above the balance is refused at the button; a pasted "1,300" is 1.300 (a comma is the decimal mark, never grouping).
    await page.getByTestId("swap-input").fill("1300");
    await expect(page.getByTestId("swap-btn")).toHaveText("Insufficient USDC");
    await page.getByTestId("swap-input").fill("1,300");
    await expect(page.getByTestId("swap-input")).toHaveValue("1.300");
  });

  test("exact-out is checked against the most the swap may take, not the amount shown", async ({ page }) => {
    st.plain = 1_000_000_000;
    st.tokens[ata(kp.publicKey, h.usdc)] = "100000000"; // 100 USDC
    await arrive(page);
    // Receive exactly 0.0998 SOL: costs 99.8 USDC (under the 100 held), at most 99.8 x 1.005 = 100.299 (over).
    await page.getByTestId("swap-output").fill("0.0998");
    await expect(page.getByTestId("swap-input")).toHaveValue("99.8", { timeout: 15_000 });
    await expect(page.getByTestId("max-sold")).toContainText("100.299");
    await expect(page.getByTestId("swap-btn")).toHaveText("Insufficient USDC");
    await shot(page, "solana-lane-exact-out-insufficient");
    // A smaller amount fits even at the maximum.
    await page.getByTestId("swap-output").fill("0.09");
    await expect(page.getByTestId("swap-btn")).toHaveText("Swap USDC → SOL", { timeout: 15_000 });
  });

  test("the price moved after the click: nothing is signed, the new quote is in the fields", async ({ page }) => {
    st.plain = 1_000_000_000;
    st.tokens[ata(kp.publicKey, h.usdc)] = "100000000";
    await arrive(page);
    await page.getByTestId("swap-input").fill("10");
    await expect(page.getByTestId("swap-output")).toHaveValue("0.01", { timeout: 15_000 }); // 10 USDC -> 0.01 SOL
    await expect(page.getByTestId("swap-btn")).toHaveText("Swap USDC → SOL");
    // The pool moves 2% against the buyer before the click.
    tiers.num = 980n;
    await page.getByTestId("swap-btn").click();
    await page.getByTestId("confirm-swap-btn").click();
    await expect(page.getByTestId("swap-status")).toHaveText("The price moved. Review the new quote.", { timeout: 15_000 });
    await expect(page.getByTestId("swap-output")).toHaveValue("0.0098");
    expect(st.sent.length).toBe(0);
    await shot(page, "solana-lane-price-moved");
    // Reviewing the new quote and swapping again goes through.
    await page.getByTestId("swap-btn").click();
    await page.getByTestId("confirm-swap-btn").click();
    await expect(page.getByTestId("swap-status")).toContainText("Swapped", { timeout: 30_000 });
  });

  test("a price that moved within the shown minimum still swaps", async ({ page }) => {
    st.plain = 1_000_000_000;
    st.tokens[ata(kp.publicKey, h.usdc)] = "100000000";
    await arrive(page);
    await page.getByTestId("swap-input").fill("10");
    await expect(page.getByTestId("swap-output")).toHaveValue("0.01", { timeout: 15_000 });
    tiers.num = 998n; // 0.2% worse: inside the 0.5% slippage the person reviewed
    await page.getByTestId("swap-btn").click();
    await page.getByTestId("confirm-swap-btn").click();
    await expect(page.getByTestId("swap-status")).toContainText("Swapped", { timeout: 30_000 });
    expect(st.sent.length).toBeGreaterThanOrEqual(1);
  });
});

test.describe("Swap screen: the fresh price could not be read", () => {
  test.setTimeout(90_000);
  test("the tiers route answers 503 after the click: says so, sends nothing, and the button works again", async ({ page, request }) => {
    const h = await hadrian(request);
    const kp = Keypair.generate();
    const st: SolState = { plain: 1_000_000_000, tokens: {}, sent: [], landed: false };
    st.tokens[ata(kp.publicKey, h.usdc)] = "100000000";
    const tiers = tiersState();
    await injectSolWallet(page, kp);
    await mockTiers(page, tiers);
    await mockSolRpc(page, st);
    await page.goto("/");
    await connectWallet(page, "solana");
    await page.getByTestId("swap-input").fill("10");
    await expect(page.getByTestId("swap-output")).toHaveValue("0.01", { timeout: 15_000 });
    tiers.failStatus = 503; // the click-time read fails with an error body that has no tiers
    await page.getByTestId("swap-btn").click();
    await page.getByTestId("confirm-swap-btn").click();
    await expect(page.getByTestId("swap-status")).toHaveText("The price could not be refreshed, so nothing was sent. Try again in a moment.", { timeout: 15_000 });
    expect(st.sent.length).toBe(0);
    // Not stuck on "Swapping…": the button is usable and a retry with the route back goes through.
    await expect(page.getByTestId("swap-btn")).toBeEnabled();
    await expect(page.getByTestId("swap-btn")).toHaveText("Swap USDC → SOL");
    tiers.failStatus = undefined;
    await page.getByTestId("swap-btn").click();
    await page.getByTestId("confirm-swap-btn").click();
    await expect(page.getByTestId("swap-status")).toContainText("Swapped", { timeout: 30_000 });
  });
});

// ---- EVM wallet ---------------------------------------------------------------------------------------------
const evmScript = (opts: { rejectAfterSends?: number } = {}) => `
  (() => {
    const HASH = '${MOCK_HASH}';
    window.__sentTxs = [];
    window.ethereum = {
      isMetaMask: true,
      request: async ({ method, params }) => {
        if (method === 'eth_requestAccounts' || method === 'eth_accounts') return ['${EVM_ADDR}'];
        if (method === 'eth_chainId') return '0x30D4A';
        if (method === 'net_version') return '200010';
        if (method === 'eth_maxPriorityFeePerGas' || method === 'eth_gasPrice') return '0x0';
        if (method === 'eth_blockNumber') return '0x10';
        if (method === 'eth_getTransactionCount') return '0x0';
        if (method === 'eth_sendTransaction') {
          ${opts.rejectAfterSends !== undefined ? `if (window.__sentTxs.length >= ${opts.rejectAfterSends}) { const e = new Error('User rejected the request.'); e.code = 4001; throw e; }` : ""}
          window.__sentTxs.push(params[0]); return HASH;
        }
        return null;
      },
      on: () => {},
      removeListener: () => {},
    };
  })();
`;

test.describe("Swap screen: checks before anything is sent (EVM wallet)", () => {
  test.setTimeout(90_000);
  let h: Hadrian, st: SolState, tiers: TiersState;

  test.beforeEach(async ({ page, request }) => {
    h = await hadrian(request);
    st = { plain: 0, tokens: {}, sent: [], landed: false };
    tiers = tiersState();
    await mockTiers(page, tiers);
  });

  async function arrive(page: Page, o: { gasWei?: bigint; script?: string } = {}) {
    // 20 gwei max fee (10 gwei base x 2): one transaction at the estimate x 1.3 reserves 130,000 x 20 gwei.
    await mockEvmRpc(page, { gasBalanceWei: o.gasWei, baseFeeWei: 10n * 10n ** 9n });
    const pda = evmPdaFor(EVM_ADDR, h.romeEvmProgramId);
    st.tokens[ata(pda, h.usdc)] = "25500000"; // 25.5 USDC
    st.tokens[ata(pda, h.wsol)] = "3000000000"; // 3 SOL
    await mockSolRpc(page, st);
    await page.addInitScript(o.script ?? evmScript());
    await page.goto("/");
    await expect(page.getByTestId("swap-panel")).toBeVisible();
    await connectWallet(page, "evm");
  }
  const sentCount = (page: Page) => page.evaluate(() => (window as unknown as { __sentTxs: unknown[] }).__sentTxs.length);

  test("both balances are shown, and Max takes the whole token balance", async ({ page }) => {
    await arrive(page);
    await expect(page.getByTestId("wallet-balance")).toHaveText("Balance 25.5 USDC");
    await expect(page.getByTestId("wallet-balance-out")).toHaveText("Balance 3 SOL");
    await page.getByTestId("max-btn").click();
    await expect(page.getByTestId("swap-input")).toHaveValue("25.5");
    await expect(page.getByTestId("quote-breakdown")).toBeVisible({ timeout: 15_000 });
    await shot(page, "evm-lane-balances-max");
  });

  test("a wallet that can pay for every step goes through the same path and sends", async ({ page }) => {
    await arrive(page, { gasWei: 10n ** 18n });
    await page.getByTestId("swap-input").fill("1");
    await expect(page.getByTestId("swap-btn")).toHaveText("Swap USDC → SOL", { timeout: 15_000 });
    await page.getByTestId("swap-btn").click();
    await page.getByTestId("confirm-swap-btn").click();
    await expect(page.getByTestId("swap-status")).toContainText("Swapped", { timeout: 30_000 });
    expect(await sentCount(page)).toBeGreaterThanOrEqual(1);
  });

  test("Max is the token balance and one step over it is Insufficient", async ({ page }) => {
    await arrive(page);
    await page.getByTestId("swap-input").fill("25.500001");
    await expect(page.getByTestId("swap-btn")).toHaveText("Insufficient USDC");
    await shot(page, "evm-lane-insufficient");
    await page.getByTestId("max-btn").click();
    await expect(page.getByTestId("swap-btn")).toHaveText("Swap USDC → SOL", { timeout: 15_000 });
  });

  test("the price moved after the click: no prompt is opened, the new quote is in the fields", async ({ page }) => {
    await arrive(page, { gasWei: 10n ** 18n });
    await page.getByTestId("swap-input").fill("10");
    await expect(page.getByTestId("swap-output")).toHaveValue("0.01", { timeout: 15_000 });
    tiers.num = 980n;
    await page.getByTestId("swap-btn").click();
    await page.getByTestId("confirm-swap-btn").click();
    await expect(page.getByTestId("swap-status")).toHaveText("The price moved. Review the new quote.", { timeout: 15_000 });
    await expect(page.getByTestId("swap-output")).toHaveValue("0.0098");
    expect(await sentCount(page)).toBe(0);
    await shot(page, "evm-lane-price-moved");
  });

  test("an unreadable gas balance says so and sends nothing (never a zero balance)", async ({ page }) => {
    await arrive(page);
    // The chain's RPC answers an error for the balance read.
    await page.route((url) => url.hostname.endsWith("romeprotocol.xyz"), async (route) => {
      const body = route.request().postDataJSON() as { method?: string; id?: number } | null;
      if (body?.method === "eth_getBalance") return route.fulfill({ json: { jsonrpc: "2.0", id: body.id ?? 1, error: { code: -32000, message: "upstream timeout" } } });
      return route.fallback();
    });
    await page.getByTestId("swap-input").fill("1");
    await expect(page.getByTestId("swap-btn")).toHaveText("Swap USDC → SOL", { timeout: 15_000 });
    await page.getByTestId("swap-btn").click();
    await page.getByTestId("confirm-swap-btn").click();
    await expect(page.getByTestId("swap-status")).toContainText("could not be read, so nothing was sent", { timeout: 30_000 });
    expect(await sentCount(page)).toBe(0);
  });
});

// ---- EVM wallet: account setup first, then the swap -----------------------------------------------------------
test.describe("Swap screen: the EVM lane sets up a missing token account, then swaps", () => {
  test.setTimeout(90_000);
  let h: Hadrian, st: SolState, tiers: TiersState;
  const HELPER = "0xff00000000000000000000000000000000000009", CPI = "0xff00000000000000000000000000000000000008";

  test.beforeEach(async ({ page, request }) => {
    h = await hadrian(request);
    st = { plain: 0, tokens: {}, sent: [], landed: false };
    tiers = tiersState();
    await mockTiers(page, tiers);
  });

  async function arrive(page: Page, o: { gasWei?: bigint; script?: string; accountsExist?: boolean } = {}) {
    await mockEvmRpc(page, { gasBalanceWei: o.gasWei, baseFeeWei: 10n * 10n ** 9n });
    const pda = evmPdaFor(EVM_ADDR, h.romeEvmProgramId);
    st.tokens[ata(pda, h.usdc)] = "25500000";
    st.tokens[ata(pda, h.wsol)] = "3000000000";
    st.accountsExist = o.accountsExist ?? false;
    await mockSolRpc(page, st);
    await page.addInitScript(o.script ?? evmScript());
    await page.goto("/");
    await expect(page.getByTestId("swap-panel")).toBeVisible();
    await connectWallet(page, "evm");
  }
  const sentTo = (page: Page) => page.evaluate(() => (window as unknown as { __sentTxs: { to: string }[] }).__sentTxs.map((t) => t.to.toLowerCase()));
  async function swapOneUsdc(page: Page) {
    await page.getByTestId("swap-input").fill("1");
    await expect(page.getByTestId("swap-btn")).toHaveText("Swap USDC → SOL", { timeout: 15_000 });
    await page.getByTestId("swap-btn").click();
    await page.getByTestId("confirm-swap-btn").click();
  }

  test("output token account missing and too little gas: stopped before the first prompt, naming the 2 steps", async ({ page }) => {
    // create_ata (estimated, 130,000 gas) + the swap (fixed bound 27,300 gas) at 20 gwei = 0.003146; 0.001 held.
    await arrive(page, { gasWei: 10n ** 15n });
    await swapOneUsdc(page);
    await expect(page.getByTestId("swap-status")).toHaveText(
      "Not enough USDC for network fees: you have 0.001, the 2 steps need about 0.003146.", { timeout: 30_000 });
    expect(await sentTo(page)).toEqual([]);
  });

  test("output token account missing and enough gas: the account is created first, then the swap", async ({ page }) => {
    await arrive(page, { gasWei: 10n ** 18n });
    await swapOneUsdc(page);
    await expect(page.getByTestId("swap-status")).toContainText("Swapped", { timeout: 30_000 });
    expect(await sentTo(page)).toEqual([HELPER, CPI]);
  });

  test("the account was created, then the swap prompt was cancelled: the text says the setup went through", async ({ page }) => {
    await arrive(page, { gasWei: 10n ** 18n, script: evmScript({ rejectAfterSends: 1 }) });
    await swapOneUsdc(page);
    const status = page.getByTestId("swap-status");
    await expect(status).toContainText("Your account setup went through", { timeout: 30_000 });
    await expect(status).toContainText("no tokens were swapped");
    await expect(status).not.toContainText("Nothing moved");
    expect(await sentTo(page)).toEqual([HELPER]);
  });

  test("every account exists: the main step is estimated, so one transaction is checked and sent", async ({ page }) => {
    // One step at its own estimate (130,000 gas x 20 gwei = 0.0026); 0.001 held is short, so it names ONE transaction.
    await arrive(page, { gasWei: 10n ** 15n, accountsExist: true });
    await swapOneUsdc(page);
    await expect(page.getByTestId("swap-status")).toHaveText(
      "Not enough USDC for network fees: you have 0.001, this swap needs about 0.0026.", { timeout: 30_000 });
    expect(await sentTo(page)).toEqual([]);
  });

  test("every account exists and enough gas: one transaction, to the dex program", async ({ page }) => {
    await arrive(page, { gasWei: 10n ** 18n, accountsExist: true });
    await swapOneUsdc(page);
    await expect(page.getByTestId("swap-status")).toContainText("Swapped", { timeout: 30_000 });
    expect(await sentTo(page)).toEqual([CPI]);
  });
});
