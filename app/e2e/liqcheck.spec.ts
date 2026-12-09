/**
 * liqcheck.spec.ts — what the add / remove liquidity panel shows and checks BEFORE anything is sent.
 *   - both balances are shown on add; Max puts in the largest deposit both balances cover at the pool ratio
 *     (1% headroom included); SOL on the Solana lane counts plain SOL + wSOL minus what the deposit itself costs
 *   - "Insufficient X" on add, "Insufficient LP" on remove
 *   - the 25/50/75/100% chips put plain text (no commas, every decimal) into the field, also at 1,000 LP and above
 *   - the pool is read again after the click: a price that broke the reviewed limits stops the send (add and remove)
 *   - an EVM wallet that cannot cover the inputs or the network fee of every transaction is stopped before the first prompt
 *   - after an add / remove lands the balances are read again
 *   - a failure after account setup landed does not say "Nothing moved"
 * /api/pools, the Solana RPC (/rpc) and the chain's EVM RPC are answered by this file, so the numbers are exact and nothing
 * reaches a chain. Screenshots go to $LIQCHECK_SHOTS when it is set.
 *
 * The pool: 200 USDC and 1 SOL, 400 LP (1 USDC buys 0.005 SOL). The panel's own arithmetic is checked against lib/liqCheck.mjs.
 */
import { type Page, type APIRequestContext } from "@playwright/test";
import { test, expect } from "./fixtures";
import { Keypair, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { getBase58Decoder } from "@solana/kit";
import { connectWallet, mockEvmRpc, lookShot, tokenAccountInfo } from "./helpers";
import { injectSolWallet } from "./testWallets";
import { evmPdaFor } from "../lib/walletActions";
import { depositFromA, depositShown, maxDepositA } from "../lib/liqCheck.mjs";
import { fmtPlain, fmtSig } from "../lib/amounts.mjs";

const SHOTS = process.env.LIQCHECK_SHOTS;
const EVM_ADDR = "0x1111222233334444555566667777888899990000";
const MOCK_HASH = "0x" + "ab".repeat(32);
const HELPER = "0xff00000000000000000000000000000000000009", CPI = "0xff00000000000000000000000000000000000008";

interface Hadrian { romeEvmProgramId: string; usdc: PublicKey; wsol: PublicKey; lp: PublicKey }
async function hadrian(request: APIRequestContext): Promise<Hadrian> {
  const chains = (await (await request.get("/api/chains", { maxRetries: 3 })).json()) as { chainId: string; romeEvmProgramId: string; dex: { tiers: { pairId: string; tier: string; mintA: string; mintB: string; poolMint: string }[] } }[];
  const c = chains.find((x) => x.chainId === "200010")!;
  const t = c.dex.tiers.find((x) => x.pairId === "USDC-SOL" && x.tier === "0.30%")!;
  return { romeEvmProgramId: c.romeEvmProgramId, usdc: new PublicKey(t.mintA), wsol: new PublicKey(t.mintB), lp: new PublicKey(t.poolMint) };
}
const ata = (owner: PublicKey, mint: PublicKey) => getAssociatedTokenAddressSync(mint, owner, true).toBase58();

// ---- /api/pools: the pool numbers, exact and changeable between the screen and the click ---------------------------
interface PoolState { rA: bigint; rB: bigint; lpS: bigint; calls: number; failStatus?: number }
const poolState = (): PoolState => ({ rA: 200_000_000n, rB: 1_000_000_000n, lpS: 400_000_000n, calls: 0 });
const reserves = (p: PoolState) => ({ rA: p.rA, rB: p.rB, lpS: p.lpS });
async function mockPools(page: Page, st: PoolState) {
  await page.route((url) => url.pathname === "/api/pools", async (route) => {
    st.calls += 1;
    if (st.failStatus) return route.fulfill({ status: st.failStatus, json: { ok: false, error: "no snapshot yet" } });
    const chains = (await (await page.request.get("/api/chains", { maxRetries: 3 })).json()) as { chainId: string; dex: { tiers: Record<string, unknown>[] } }[];
    const c = chains.find((x) => x.chainId === "200010")!;
    const pools = c.dex.tiers.map((t) => ({
      pairId: t.pairId, pairName: t.pairName, poolId: t.poolId, tier: t.tier, bps: t.bps, program: t.program, swapState: t.swapState,
      reserveA: st.rA.toString(), reserveB: st.rB.toString(), lpSupply: st.lpS.toString(), feesAccruedA: "0", feesAccruedB: "0",
      decimalsA: 6, decimalsB: 9, symbolA: "USDC", symbolB: "SOL",
    }));
    await route.fulfill({ json: { ok: true, pools, snapshotAgeMs: 100 } });
  });
}

// ---- the Solana RPC (/rpc) ---------------------------------------------------------------------------------
interface SolState { plain: number; tokens: Record<string, string>; sent: string[]; landed: boolean; accountsExist?: boolean; lp?: Record<string, string> }
/** The wallet's LP ATA: read together with the pool's creation account in one getMultipleAccounts (answered from `lp`). */
const setLp = (st: SolState, address: string, amount: string) => { st.lp = { ...(st.lp ?? {}), [address]: amount }; st.tokens[address] = amount; };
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
      case "getMultipleAccounts": return ok({ context: { slot: 1 }, value: (body.params[0] as string[]).map((k, i, all) => (all.length === 2 && i === 0 && st.lp?.[k] !== undefined ? tokenAccountInfo(st.lp[k]) : st.accountsExist ? TOKEN_ACCOUNT : null)) }); // [LP ATA, creation account] is the holding read; any other list is an existence check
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
  await page.setViewportSize({ width: 520, height: 1700 });
  await page.addStyleTag({ content: ".top { position: static !important; }" });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByTestId("liquidity-panel").screenshot({ path: `${SHOTS}/${name}.png` });
}

const addBtn = (page: Page) => page.getByTestId("add-liquidity-btn");
const removeBtn = (page: Page) => page.getByTestId("remove-liquidity-btn");
const status = (page: Page) => page.getByTestId("liq-status");

// ---- Solana wallet --------------------------------------------------------------------------------------------
test.describe("Liquidity: checks before anything is sent (Solana wallet)", () => {
  test.setTimeout(90_000);
  let kp: Keypair, h: Hadrian, st: SolState, pool: PoolState;

  test.beforeEach(async ({ page, request }) => {
    h = await hadrian(request);
    kp = Keypair.generate();
    st = { plain: 0, tokens: {}, sent: [], landed: false };
    pool = poolState();
    await injectSolWallet(page, kp);
    await mockPools(page, pool);
  });

  async function arrive(page: Page) {
    await mockSolRpc(page, st);
    await page.goto("/pools/30");
    await expect(page.getByTestId("liquidity-panel")).toBeVisible({ timeout: 15_000 });
    await connectWallet(page, "solana");
  }

  test("a plain-SOL wallet: both balances shown, SOL net of the accounts the deposit creates; Max, Insufficient, and the balances update after the add", async ({ page }) => {
    st.plain = 3_000_000_000; // 3 SOL plain, no wSOL, no LP, 10,000 USDC
    st.tokens[ata(kp.publicKey, h.usdc)] = "10000000000";
    await arrive(page);
    await expect(page.getByTestId("liq-balance-a")).toHaveText("Balance 10000 USDC");
    // 3 SOL - 3 accounts (LP, USDC, wSOL are all missing) x 0.00203928 - 0.002 = 2.99188216; shown cut down to 6 decimals.
    await expect(page.getByTestId("liq-balance-b")).toHaveText("Balance 2.991882 SOL");
    const spendB = 3_000_000_000n - 3n * 2_039_280n - 2_000_000n;

    // Max is SOL-limited here: the deposit whose maxB fits 2.99188216 SOL, plain text in both fields.
    const rawA = maxDepositA({ spendA: 10_000_000_000n, spendB, reserves: reserves(pool) })!;
    await page.getByTestId("liq-max-a").click();
    await expect(page.getByTestId("liq-add-input")).toHaveValue(fmtPlain(rawA, 6));
    await expect(page.getByTestId("liq-add-input-b")).toHaveValue(fmtSig(depositShown(depositFromA(rawA, reserves(pool))!).b, 9)); // the derived box shows at most 6 significant digits
    expect(depositFromA(rawA, reserves(pool))!.maxB).toBeLessThanOrEqual(spendB);
    expect(depositFromA(rawA + 1n, reserves(pool))!.maxB).toBeGreaterThan(spendB);
    await expect(addBtn(page)).toHaveText("Add liquidity");
    await expect(addBtn(page)).toBeEnabled();
    await shot(page, "solana-add-balances-max");
    // Max on the other side is the same deposit.
    await page.getByTestId("liq-add-input").fill("");
    await page.getByTestId("liq-max-b").click();
    await expect(page.getByTestId("liq-add-input")).toHaveValue(fmtPlain(rawA, 6));

    // A deposit the SOL side covers is fine even when the 1% room of its limit is above the balance (2.99 <= 2.991882).
    await page.getByTestId("liq-add-input-b").fill("2.99");
    await expect(addBtn(page)).toHaveText("Add liquidity");
    // One step over what the SOL side can cover is Insufficient SOL (A is typed through B so SOL leads).
    await page.getByTestId("liq-add-input-b").fill("3");
    await expect(addBtn(page)).toHaveText("Insufficient SOL");
    await expect(addBtn(page)).toBeDisabled();
    await shot(page, "solana-add-insufficient-sol");

    // A smaller deposit is fine, and after it lands the balances are read again.
    await page.getByTestId("liq-add-input").fill("10");
    await expect(addBtn(page)).toHaveText("Add liquidity");
    await addBtn(page).click();
    st.tokens[ata(kp.publicKey, h.usdc)] = "9990000000";
    st.plain = 2_900_000_000;
    await expect(page.getByTestId("liqflow-done")).toBeVisible({ timeout: 30_000 });
    expect(st.sent.length).toBeGreaterThanOrEqual(1);
    await expect(page.getByTestId("liq-balance-a")).toHaveText("Balance 9990 USDC", { timeout: 15_000 });
    await expect(page.getByTestId("liq-balance-b")).toHaveText("Balance 2.891882 SOL", { timeout: 15_000 });
  });

  test("a token side: Insufficient names the USDC side first, and what the deposit takes is what counts (not the 1% room of its limit)", async ({ page }) => {
    st.plain = 3_000_000_000;
    st.tokens[ata(kp.publicKey, h.usdc)] = "50500000"; // 50.5 USDC
    await arrive(page);
    await expect(page.getByTestId("liq-balance-a")).toHaveText("Balance 50.5 USDC");
    // 50 and 50.5 USDC are covered by a balance of 50.5; 50.500001 is one unit over.
    await page.getByTestId("liq-add-input").fill("50");
    await expect(addBtn(page)).toHaveText("Add liquidity");
    await page.getByTestId("liq-add-input").fill("50.5");
    await expect(addBtn(page)).toHaveText("Add liquidity");
    await page.getByTestId("liq-add-input").fill("50.500001");
    await expect(addBtn(page)).toHaveText("Insufficient USDC");
    await shot(page, "solana-add-insufficient-usdc");
    // Max never exceeds that.
    await page.getByTestId("liq-max-a").click();
    await expect(page.getByTestId("liq-add-input")).toHaveValue("50");
    await expect(addBtn(page)).toHaveText("Add liquidity");
  });

  test("a comma is the decimal mark, a second dot and extra decimals are refused, in the add and remove boxes", async ({ page }) => {
    st.plain = 3_000_000_000;
    st.tokens[ata(kp.publicKey, h.usdc)] = "50500000";
    await arrive(page);
    const box = page.getByTestId("liq-add-input");
    await box.fill("0,5");
    await expect(box).toHaveValue("0.5"); // it was "05", ten times the amount
    await box.fill("1.2.3");
    await expect(box).toHaveValue("0.5");
    await box.fill("0.1234567"); // USDC has 6 decimals
    await expect(box).toHaveValue("0.5");
    await lookShot(page, "comma-liquidity");
  });

  test("Remove: the chips put plain text at 1,000 LP and above, Remove stays enabled, one step over is Insufficient LP", async ({ page }) => {
    pool.lpS = 5_000_000_000n; // 5,000 LP in the pool
    st.plain = 1_000_000_000;
    setLp(st, ata(kp.publicKey, h.lp), "1234567890"); // 1,234.56789 LP
    await arrive(page);
    await page.getByTestId("liq-tab-remove").click();
    await expect(page.getByTestId("lp-balance")).toHaveText("Balance 1234.56789 LP");
    await page.getByTestId("chip-25").click();
    await expect(page.getByTestId("liquidity-panel").locator("input.amt")).toHaveValue("308.641972");
    await expect(removeBtn(page)).toBeEnabled();
    await expect(removeBtn(page)).toHaveText("Remove liquidity");
    await page.getByTestId("chip-50").click();
    await expect(page.getByTestId("liquidity-panel").locator("input.amt")).toHaveValue("617.283945");
    await page.getByTestId("chip-75").click();
    await expect(page.getByTestId("liquidity-panel").locator("input.amt")).toHaveValue("925.925917");
    await page.getByTestId("chip-100").click();
    await expect(page.getByTestId("liquidity-panel").locator("input.amt")).toHaveValue("1234.56789");
    await expect(removeBtn(page)).toBeEnabled();
    await shot(page, "solana-remove-chip-100");
    await page.getByTestId("liquidity-panel").locator("input.amt").fill("1234.567891");
    await expect(removeBtn(page)).toHaveText("Insufficient LP");
    await expect(removeBtn(page)).toBeDisabled();
    await shot(page, "solana-remove-insufficient-lp");
    // A pasted, grouped number is stripped to digits by the field, so it parses the same.
    await page.getByTestId("liquidity-panel").locator("input.amt").fill("1,000");
    await expect(removeBtn(page)).toHaveText("Remove liquidity");
  });

  test("Add: the price moved after the click -> nothing is signed, the new numbers are in the fields; reviewing them and adding again goes through", async ({ page }) => {
    st.plain = 3_000_000_000;
    st.tokens[ata(kp.publicKey, h.usdc)] = "10000000000";
    await arrive(page);
    await page.getByTestId("liq-add-input").fill("10");
    await expect(page.getByTestId("liq-add-input-b")).toHaveValue("0.05");
    // The pool moves 2% against the depositor (SOL per USDC up) before the click.
    pool.rB = 1_020_000_000n;
    await addBtn(page).click();
    await expect(status(page)).toHaveText("Price moved: SOL needed 0.05 → 0.051. Press Add again to accept.", { timeout: 15_000 });
    await expect(page.getByTestId("liq-add-input-b")).toHaveValue("0.051");
    await expect(page.getByTestId("paired-b")).toContainText("0.051 SOL");
    expect(st.sent.length).toBe(0);
    await expect(addBtn(page)).toBeEnabled(); // not stuck on "Adding…"
    await shot(page, "solana-add-price-moved");
    await addBtn(page).click();
    await expect(page.getByTestId("liqflow-done")).toBeVisible({ timeout: 30_000 });
    expect(st.sent.length).toBeGreaterThanOrEqual(1);
  });

  test("Add: a price that moved within the shown limit still adds", async ({ page }) => {
    st.plain = 3_000_000_000;
    st.tokens[ata(kp.publicKey, h.usdc)] = "10000000000";
    await arrive(page);
    await page.getByTestId("liq-add-input").fill("10");
    await expect(page.getByTestId("liq-add-input-b")).toHaveValue("0.05");
    pool.rB = 1_004_000_000n; // 0.4% more SOL per USDC: inside the 1% the deposit may take
    await addBtn(page).click();
    await expect(page.getByTestId("liqflow-done")).toBeVisible({ timeout: 30_000 });
    expect(st.sent.length).toBeGreaterThanOrEqual(1);
  });

  test("Remove: a swap moved BOTH reserves; the message names the side that fell below its minimum (SOL), not the one that rose", async ({ page }) => {
    st.plain = 1_000_000_000;
    setLp(st, ata(kp.publicKey, h.lp), "100000000"); // 100 LP
    await arrive(page);
    await page.getByTestId("liq-tab-remove").click();
    await page.getByTestId("chip-50").click();
    await expect(page.getByText("25 USDC")).toBeVisible();
    pool.rA = 210_000_000n; pool.rB = 952_000_000n; // USDC up 5%, SOL down 4.8%: only SOL is under its minimum
    await removeBtn(page).click();
    await expect(status(page)).toHaveText("Price moved: SOL you receive 0.125 → 0.119. Press Remove again to accept.", { timeout: 15_000 });
    expect(st.sent.length).toBe(0);
  });

  test("Remove: the pool would now return less than the shown minimum -> nothing is signed, the new numbers are shown", async ({ page }) => {
    st.plain = 1_000_000_000;
    setLp(st, ata(kp.publicKey, h.lp), "100000000"); // 100 LP
    await arrive(page);
    await page.getByTestId("liq-tab-remove").click();
    await page.getByTestId("chip-50").click();
    await expect(page.getByText("25 USDC")).toBeVisible(); // 50 of 400 LP of a 200 USDC pool
    pool.rA = 196_000_000n; // the USDC side falls 2%: 24.5 < the shown minimum 24.75
    await removeBtn(page).click();
    await expect(status(page)).toHaveText("Price moved: USDC you receive 25 → 24.5. Press Remove again to accept.", { timeout: 15_000 });
    await expect(page.getByText("24.5 USDC")).toBeVisible();
    expect(st.sent.length).toBe(0);
    await expect(removeBtn(page)).toBeEnabled();
    await shot(page, "solana-remove-price-moved");
    await removeBtn(page).click();
    await expect(page.getByTestId("liqflow-done")).toBeVisible({ timeout: 30_000 });
    expect(st.sent.length).toBeGreaterThanOrEqual(1);
  });

  test("the pool was read again but cannot price the deposit any more: says so truthfully, sends nothing", async ({ page }) => {
    st.plain = 3_000_000_000;
    st.tokens[ata(kp.publicKey, h.usdc)] = "10000000000";
    await arrive(page);
    await page.getByTestId("liq-add-input").fill("10");
    await expect(page.getByTestId("liq-add-input-b")).toHaveValue("0.05");
    pool.lpS = 0n; // the pool is read fine, but it has no LP supply to price against
    await addBtn(page).click();
    await expect(status(page)).toHaveText("This pool cannot take this amount right now, so nothing was sent.", { timeout: 15_000 });
    await expect(status(page)).not.toContainText("could not be read");
    expect(st.sent.length).toBe(0);
  });

  test("the pool could not be read again after the click: says so, sends nothing, the button works again", async ({ page }) => {
    st.plain = 3_000_000_000;
    st.tokens[ata(kp.publicKey, h.usdc)] = "10000000000";
    await arrive(page);
    await page.getByTestId("liq-add-input").fill("10");
    await expect(page.getByTestId("liq-add-input-b")).toHaveValue("0.05");
    pool.failStatus = 503;
    await addBtn(page).click();
    await expect(status(page)).toHaveText("The pool could not be read again, so nothing was sent. Try again in a moment.", { timeout: 15_000 });
    expect(st.sent.length).toBe(0);
    await expect(addBtn(page)).toBeEnabled();
    pool.failStatus = undefined;
    await addBtn(page).click();
    await expect(page.getByTestId("liqflow-done")).toBeVisible({ timeout: 30_000 });
  });

  test("a balance that could not be read says so and is never shown as zero or Insufficient", async ({ page }) => {
    st.plain = 3_000_000_000;
    await arrive(page);
    await page.route((url) => url.pathname === "/rpc", async (route) => {
      const body = JSON.parse(route.request().postData() ?? "{}") as { id: number; method: string };
      const params = (body as { params?: unknown[] }).params;
      const lpRead = body.method === "getMultipleAccounts" && Array.isArray(params?.[0]) && (params![0] as string[]).length === 2; // the LP ATA + the creation account
      if (body.method === "getTokenAccountBalance" || lpRead) return route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
      return route.fallback();
    });
    await page.getByTestId("liq-tab-remove").click();
    await expect(page.getByTestId("lp-balance")).toHaveText("balance could not be read", { timeout: 15_000 });
    await page.getByTestId("liquidity-panel").locator("input.amt").fill("5");
    await expect(removeBtn(page)).toHaveText("Remove liquidity");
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

test.describe("Liquidity: checks before anything is sent (EVM wallet)", () => {
  test.setTimeout(90_000);
  let h: Hadrian, st: SolState, pool: PoolState;

  test.beforeEach(async ({ request }) => {
    h = await hadrian(request);
    st = { plain: 0, tokens: {}, sent: [], landed: false };
    pool = poolState();
  });

  async function arrive(page: Page, o: { gasWei?: bigint; script?: string; accountsExist?: boolean; lp?: string } = {}) {
    await mockPools(page, pool);
    // 20 gwei max fee (10 gwei base x 2): one transaction at the estimate x 1.3 reserves 130,000 x 20 gwei = 0.0026.
    await mockEvmRpc(page, { gasBalanceWei: o.gasWei, baseFeeWei: 10n * 10n ** 9n });
    const pda = evmPdaFor(EVM_ADDR, h.romeEvmProgramId);
    st.tokens[ata(pda, h.usdc)] = "25500000"; // 25.5 USDC
    st.tokens[ata(pda, h.wsol)] = "3000000000"; // 3 SOL
    setLp(st, ata(pda, h.lp), o.lp ?? "12000000"); // 12 LP
    st.accountsExist = o.accountsExist ?? false;
    await mockSolRpc(page, st);
    await page.addInitScript(o.script ?? evmScript());
    await page.goto("/pools/30");
    await expect(page.getByTestId("liquidity-panel")).toBeVisible({ timeout: 15_000 });
    await connectWallet(page, "evm");
  }
  const sentTo = (page: Page) => page.evaluate(() => (window as unknown as { __sentTxs: { to: string }[] }).__sentTxs.map((t) => t.to.toLowerCase()));
  const sentCount = async (page: Page) => (await sentTo(page)).length;

  test("both balances are shown, Max is the largest deposit both balances cover, and one step over is Insufficient", async ({ page }) => {
    await arrive(page);
    await expect(page.getByTestId("liq-balance-a")).toHaveText("Balance 25.5 USDC");
    await expect(page.getByTestId("liq-balance-b")).toHaveText("Balance 3 SOL");
    const rawA = maxDepositA({ spendA: 25_500_000n, spendB: 3_000_000_000n, reserves: reserves(pool) })!;
    await page.getByTestId("liq-max-b").click();
    await expect(page.getByTestId("liq-add-input")).toHaveValue(fmtPlain(rawA, 6));
    await expect(page.getByTestId("liq-add-input")).toHaveValue("25.247525");
    await expect(page.getByTestId("liq-add-input-b")).toHaveValue("0.126237");
    await expect(addBtn(page)).toHaveText("Add liquidity");
    await shot(page, `evm-direct-add-balances-max`);
    await page.getByTestId("liq-add-input").fill("25.500001"); // one unit over the 25.5 held
    await expect(addBtn(page)).toHaveText("Insufficient USDC");
    await shot(page, `evm-direct-add-insufficient`);
    // SOL side: a deposit that needs more SOL than the 3 held.
    await page.getByTestId("liq-add-input-b").fill("3");
    await expect(addBtn(page)).toHaveText("Insufficient USDC"); // 600 USDC is needed for 3 SOL: the USDC side is short first
  });

  test("Remove: balance, chips and Insufficient LP", async ({ page }) => {
    await arrive(page, { lp: "1234567890" });
    await page.getByTestId("liq-tab-remove").click();
    await expect(page.getByTestId("lp-balance")).toHaveText("Balance 1234.56789 LP");
    await page.getByTestId("chip-100").click();
    await expect(page.getByTestId("liquidity-panel").locator("input.amt")).toHaveValue("1234.56789");
    await expect(removeBtn(page)).toBeEnabled();
    await page.getByTestId("liquidity-panel").locator("input.amt").fill("1234.567891");
    await expect(removeBtn(page)).toHaveText("Insufficient LP");
    await shot(page, `evm-direct-remove-insufficient-lp`);
  });

  test("Add with too little gas for the whole sequence: stopped before the first prompt, with the reason", async ({ page }) => {
    // 0.001 held. A fresh wallet has none of the three accounts: three create_ata + the deposit: 4 steps, 0.008346.
    await arrive(page, { gasWei: 10n ** 15n });
    await page.getByTestId("liq-add-input").fill("10");
    await expect(addBtn(page)).toHaveText("Add liquidity");
    await addBtn(page).click();
    await expect(status(page)).toHaveText(
      "Not enough USDC for network fees: you have 0.001, the 4 steps need about 0.008346.",
      { timeout: 30_000 });
    expect(await sentCount(page)).toBe(0); // no wallet prompt was ever opened
    await expect(addBtn(page)).toBeEnabled();
    await shot(page, `evm-direct-add-gas-reason`);
  });

  test("Remove with too little gas for the whole sequence: stopped before the first prompt, naming the withdrawal's steps", async ({ page }) => {
    // The two token accounts are missing: two create_ata + the withdrawal: 3 steps, 0.005746.
    await arrive(page, { gasWei: 10n ** 15n });
    await page.getByTestId("liq-tab-remove").click();
    await page.getByTestId("chip-50").click();
    await removeBtn(page).click();
    await expect(status(page)).toHaveText(
      "Not enough USDC for network fees: you have 0.001, the 3 steps need about 0.005746.",
      { timeout: 30_000 });
    expect(await sentCount(page)).toBe(0);
    await shot(page, `evm-direct-remove-gas-reason`);
  });

  test("a token balance that fell after the screen was drawn is caught before the first prompt", async ({ page }) => {
    await arrive(page, { gasWei: 10n ** 18n });
    await page.getByTestId("liq-add-input").fill("10"); // may take 10.1 USDC
    await expect(addBtn(page)).toHaveText("Add liquidity");
    st.tokens[ata(evmPdaFor(EVM_ADDR, h.romeEvmProgramId), h.usdc)] = "10000000"; // 10 USDC now
    await addBtn(page).click();
    await expect(status(page)).toHaveText("Not enough USDC: you have 10, this deposit may use 10.1.", { timeout: 30_000 });
    expect(await sentCount(page)).toBe(0);
  });

  test("an unreadable gas balance says so and sends nothing (never a zero balance)", async ({ page }) => {
    await arrive(page);
    await page.route((url) => url.hostname.endsWith("romeprotocol.xyz"), async (route) => {
      const body = route.request().postDataJSON() as { method?: string; id?: number } | null;
      if (body?.method === "eth_getBalance") return route.fulfill({ json: { jsonrpc: "2.0", id: body.id ?? 1, error: { code: -32000, message: "upstream timeout" } } });
      return route.fallback();
    });
    await page.getByTestId("liq-add-input").fill("10");
    await expect(addBtn(page)).toHaveText("Add liquidity");
    await addBtn(page).click();
    await expect(status(page)).toContainText("could not be read, so nothing was sent", { timeout: 30_000 });
    expect(await sentCount(page)).toBe(0);
  });

  test("Add: the price moved after the click -> no prompt is opened, the new numbers are in the fields", async ({ page }) => {
    await arrive(page, { gasWei: 10n ** 18n });
    await page.getByTestId("liq-add-input").fill("10");
    await expect(page.getByTestId("liq-add-input-b")).toHaveValue("0.05");
    pool.rB = 1_020_000_000n;
    await addBtn(page).click();
    await expect(status(page)).toHaveText("Price moved: SOL needed 0.05 → 0.051. Press Add again to accept.", { timeout: 15_000 });
    await expect(page.getByTestId("liq-add-input-b")).toHaveValue("0.051");
    expect(await sentCount(page)).toBe(0);
    await shot(page, `evm-direct-add-price-moved`);
  });

  test("with a setup step ahead the strip does not promise 'nothing moves'", async ({ page }) => {
    await arrive(page, { gasWei: 10n ** 18n });
    await page.getByTestId("liq-add-input").fill("10");
    await expect(addBtn(page)).toHaveText("Add liquidity");
    const strip = page.getByTestId("liq-flow");
    await expect(strip).toContainText("If adding fails, your tokens stay in your wallet", { timeout: 15_000 });
    await expect(strip).not.toContainText("nothing moves");
  });

  test("Remove: the price moved after the click -> no prompt is opened, the new numbers are shown", async ({ page }) => {
    await arrive(page, { gasWei: 10n ** 18n });
    await page.getByTestId("liq-tab-remove").click();
    await page.getByTestId("chip-50").click(); // 6 of 12 LP
    pool.rB = 980_000_000n; // SOL out falls 2%, below the 1% allowed
    await removeBtn(page).click();
    await expect(status(page)).toHaveText("Price moved: SOL you receive 0.015 → 0.0147. Press Remove again to accept.", { timeout: 15_000 });
    expect(await sentCount(page)).toBe(0);
    await shot(page, `evm-direct-remove-price-moved`);
  });

  test("a wallet that can pay for every step sends: setup first, then the deposit; the balances are read again", async ({ page }) => {
    await arrive(page, { gasWei: 10n ** 18n });
    await page.getByTestId("liq-add-input").fill("10");
    await expect(addBtn(page)).toHaveText("Add liquidity");
    await addBtn(page).click();
    st.tokens[ata(evmPdaFor(EVM_ADDR, h.romeEvmProgramId), h.usdc)] = "15500000";
    await expect(page.getByTestId("liqflow-done")).toBeVisible({ timeout: 30_000 });
    // 3 create_ata then the dex call
    expect(await sentTo(page)).toEqual([HELPER, HELPER, HELPER, CPI]);
    await expect(page.getByTestId("liq-balance-a")).toHaveText("Balance 15.5 USDC", { timeout: 15_000 });
  });

  test("setup landed, then the deposit prompt was cancelled: the text says the setup went through, never 'Nothing moved'", async ({ page }) => {
    await arrive(page, { gasWei: 10n ** 18n, script: evmScript({ rejectAfterSends: 1 }) });
    await page.getByTestId("liq-add-input").fill("10");
    await expect(addBtn(page)).toHaveText("Add liquidity");
    await addBtn(page).click();
    const strip = page.getByTestId("liq-flow");
    await expect(strip).toContainText("Your account setup went through", { timeout: 30_000 });
    await expect(strip).toContainText("no tokens were deposited");
    await expect(strip).not.toContainText(/nothing moved/i);
    await expect(strip).not.toContainText("No changes made");
    expect(await sentCount(page)).toBe(1);
    await shot(page, `evm-direct-add-setup-then-cancelled`);
  });

  test("setup landed, then the withdrawal prompt was cancelled: the text says the setup went through and names the withdrawal", async ({ page }) => {
    await arrive(page, { gasWei: 10n ** 18n, script: evmScript({ rejectAfterSends: 1 }) });
    await page.getByTestId("liq-tab-remove").click();
    await page.getByTestId("chip-50").click();
    await removeBtn(page).click();
    const strip = page.getByTestId("liq-flow");
    await expect(strip).toContainText("Your account setup went through", { timeout: 30_000 });
    await expect(strip).toContainText("no tokens were withdrawn");
    await expect(strip).not.toContainText(/nothing moved/i);
    expect(await sentCount(page)).toBe(1);
  });

  test("the very first prompt cancelled: nothing was sent, so 'Nothing moved' is true", async ({ page }) => {
    await arrive(page, { gasWei: 10n ** 18n, script: evmScript({ rejectAfterSends: 0 }) });
    await page.getByTestId("liq-add-input").fill("10");
    await expect(addBtn(page)).toHaveText("Add liquidity");
    await addBtn(page).click();
    await expect(page.getByTestId("liq-flow")).toContainText(/nothing moved/i, { timeout: 30_000 });
    expect(await sentCount(page)).toBe(0);
  });
});

test.describe("Liquidity: every account exists on the direct path (the main step is estimated)", () => {
  test.setTimeout(90_000);
  test("add: one transaction is checked at its own estimate and sent to the dex program", async ({ page, request }) => {
    const h = await hadrian(request);
    const st: SolState = { plain: 0, tokens: {}, sent: [], landed: false, accountsExist: true };
    const pool = poolState();
    await mockPools(page, pool);
    await mockEvmRpc(page, { gasBalanceWei: 10n ** 15n, baseFeeWei: 10n * 10n ** 9n });
    const pda = evmPdaFor(EVM_ADDR, h.romeEvmProgramId);
    st.tokens[ata(pda, h.usdc)] = "25500000"; st.tokens[ata(pda, h.wsol)] = "3000000000"; setLp(st, ata(pda, h.lp), "0");
    await mockSolRpc(page, st);
    await page.addInitScript(evmScript());
    await page.goto("/pools/30");
    await connectWallet(page, "evm");
    await page.getByTestId("liq-add-input").fill("10");
    await expect(addBtn(page)).toHaveText("Add liquidity");
    // One step at its own estimate (130,000 gas x 20 gwei = 0.0026); 0.001 held is short, so it names ONE transaction.
    await addBtn(page).click();
    await expect(status(page)).toHaveText("Not enough USDC for network fees: you have 0.001, this deposit needs about 0.0026.", { timeout: 30_000 });
    expect(await page.evaluate(() => (window as unknown as { __sentTxs: unknown[] }).__sentTxs.length)).toBe(0);
  });
});
