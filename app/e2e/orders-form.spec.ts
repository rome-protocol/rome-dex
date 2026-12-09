/**
 * orders-form.spec.ts — the Limit / DCA form.
 *   - the limit price starts at the market rate and follows pair, direction and tier until the person types their own
 *   - "You receive at least X" (amount x price, exact) and the limit-versus-market fact line, live
 *   - the balance, Max and "Insufficient X" for the sell amount
 *   - selling SOL on the Solana lane wraps plain SOL in the same transaction
 *   - the EVM lane checks the whole sequence before the first prompt and tells the truth about setup that landed
 *   - open orders are read from the chain for the connected wallet, not only this browser's records, and an order
 *     of a pool this chain does not have is never drawn (keyed by chain); the side label is "Sell <token>"
 *   - the market comes from the ACTIVE chain, by the order's own pool; "fills at once" follows the keeper's rule (a quote of the
 *     amount after the keeper fee); flipping keeps the typed price as the same price in the other units
 * Everything the chain would say is answered here (/api/tiers, /api/orders, the site's /rpc, the EVM RPC); nothing reaches a chain.
 * Screenshots go to ORDERS_SHOTS (when set).
 */
import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import fs from "node:fs";
import path from "node:path";
import { e2eChains } from "./chainsFile";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { getTransactionDecoder, getCompiledTransactionMessageDecoder } from "@solana/kit";
import { connectWallet, mockEvmRpc, pickChain, lookShot } from "./helpers";
import { injectSolWallet } from "./testWallets";
import { quoteOut } from "../keeper/orders.mjs";
import { ALLOWED_METHODS } from "../lib/server/rpcRoute.mjs";

const SHOTS = process.env.ORDERS_SHOTS ?? "";
// Scrolled to the top first (the sticky header must not be drawn across the middle of a full-page capture), and animations
// disabled (the pair chip's CSS transition must have finished, or it looks half selected).
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true, animations: "disabled" });
};

// The chains under test: Hadrian (200010) and Esquiline (121212) both have a USDC (6 decimals) / SOL (9 decimals) pair, in three tiers each.
const tiersOf = (chainId: string, pairId = "USDC-SOL") => e2eChains().find((c) => c.chainId === chainId)!.dex.tiers.filter((t) => t.pairId === pairId);
const TIERS = tiersOf("200010");
const POOL_030 = TIERS.find((t) => t.tier === "0.30%")!;
const ESQ_030 = tiersOf("121212").find((t) => t.tier === "0.30%")!;
if (ESQ_030.swapState === POOL_030.swapState) throw new Error("the two chains must have different pools"); // another chain's pool is another pool

// Market rates, human: SOL per USDC (USDC -> SOL) and USDC per SOL (SOL -> USDC), per tier. Esquiline's pools sit 10% higher.
const RATE = {
  AtoB: { "0.05%": 0.0070, "0.30%": 0.0069, "1.00%": 0.0068 },
  BtoA: { "0.05%": 146, "0.30%": 145, "1.00%": 144 },
} as const;
const CHAIN_FACTOR: Record<string, number> = { "200010": 1, "121212": 1.1, "121214": 1.1 };
// /api/tiers answers raw reserveOut / reserveIn: human x 10^(decDst - decSrc).
const rawSpot = (human: number, decSrc: number, decDst: number) => human * 10 ** (decDst - decSrc);
// The pools' reserves for the exact-in quote: 10,000 USDC and 69 SOL (spot 0.0069 SOL per USDC); a tier's fee is its percentage.
const FEE_BPS: Record<string, bigint> = { "0.05%": 5n, "0.30%": 30n, "1.00%": 100n };
const RESERVES = { AtoB: { reserveIn: 10_000n * 10n ** 6n, reserveOut: 69n * 10n ** 9n }, BtoA: { reserveIn: 69n * 10n ** 9n, reserveOut: 10_000n * 10n ** 6n } };

interface TiersMock { requests: URL[] }
/** /api/tiers for the chain in the query (as the real route): the chain's own pools, each by its swapState; amountIn gets an exact-in quote. */
async function mockTiers(page: Page, fail = false, scale: { value: number } = { value: 1 }): Promise<TiersMock> {
  const mock: TiersMock = { requests: [] };
  await page.route((url) => url.pathname === "/api/tiers", (route) => {
    const url = new URL(route.request().url());
    mock.requests.push(url);
    if (fail) return route.fulfill({ status: 503, json: { error: "no snapshot" } });
    const dir = url.searchParams.get("dir") === "BtoA" ? "BtoA" : "AtoB";
    const chainId = url.searchParams.get("chain") ?? "200010"; // the real route falls back to the first chain
    const amountIn = url.searchParams.get("amountIn");
    const [decSrc, decDst] = dir === "AtoB" ? [6, 9] : [9, 6];
    const factor = (CHAIN_FACTOR[chainId] ?? 1) * scale.value;
    return route.fulfill({
      json: {
        pairId: url.searchParams.get("pairId"), dir,
        tiers: tiersOf(chainId, url.searchParams.get("pairId") ?? "USDC-SOL").map((t) => ({
          tier: t.tier, swapState: t.swapState, spotPrice: rawSpot(RATE[dir][t.tier as keyof (typeof RATE)["AtoB"]] * factor, decSrc, decDst),
          amountOut: amountIn
            ? quoteOut({ amountIn: BigInt(amountIn), ...RESERVES[dir], fees: { tradeNum: FEE_BPS[t.tier], tradeDen: 10_000n, ownerNum: 0n, ownerDen: 10_000n } }).toString()
            : null,
        })),
      },
    });
  });
  return mock;
}

type Reply = (params: unknown[]) => unknown | { __error: { code: number; message: string } };
interface RpcOpts {
  token?: bigint | null;      // balance of every token account; null = the read fails
  plainLamports?: bigint;
  handlers?: Record<string, Reply>;
}
/** The site's /rpc, method-aware. `calls` records every method asked. */
async function mockRpc(page: Page, o: RpcOpts = {}) {
  const calls: { method: string; params: unknown[] }[] = [];
  await page.route((url) => url.pathname === "/rpc", (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { id: number; method: string; params: unknown[] };
    calls.push({ method: body.method, params: body.params });
    const ok = (result: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result }) });
    const err = (code: number, message: string) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code, message } }) });
    const custom = o.handlers?.[body.method];
    if (custom) {
      const r = custom(body.params) as { __error?: { code: number; message: string } };
      return r && r.__error ? err(r.__error.code, r.__error.message) : ok(r);
    }
    switch (body.method) {
      case "getTokenAccountBalance": {
        if (o.token === null) return err(-32000, "node is behind");
        const amount = (o.token ?? 1_000_000_000_000n).toString();
        return ok({ context: { slot: 1 }, value: { amount, decimals: 6, uiAmount: 0, uiAmountString: "0" } });
      }
      case "getBalance": return ok({ context: { slot: 1 }, value: Number(o.plainLamports ?? 10_000_000n) });
      case "getAccountInfo": return ok({ context: { slot: 1 }, value: null });
      case "getMultipleAccounts": return ok({ context: { slot: 1 }, value: ((body.params[0] as unknown[]) ?? []).map(() => null) });
      case "getLatestBlockhash": return ok({ context: { slot: 1 }, value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1000 } });
      case "simulateTransaction": return ok({ context: { slot: 1 }, value: { err: null, unitsConsumed: 30000, logs: [] } });
      case "getRecentPrioritizationFees": return ok([]);
      case "getBlockHeight": return ok(900);
      case "getSignatureStatuses": return ok({ context: { slot: 1 }, value: [{ slot: 2, confirmations: null, err: null, confirmationStatus: "confirmed" }] });
      default: return route.fallback();
    }
  });
  return calls;
}

async function openForm(page: Page, kind: "limit" | "dca" = "limit") {
  await page.goto("/");
  await page.getByTestId(`order-tab-${kind}`).click();
  await expect(page.getByTestId("orders-form")).toBeVisible();
  await expect(page.getByTestId("orders-tier-0.30%")).toBeVisible(); // the chain's pairs are in: the page is live, typing is kept
}

// ── the limit price ──────────────────────────────────────────────────────────

test.describe("Limit price starts at the market", () => {
  let tiers: TiersMock;
  let scale = { value: 1 };
  test.beforeEach(async ({ page }) => { scale = { value: 1 }; tiers = await mockTiers(page, false, scale); });

  test("prefilled with the market rate; the receive line and the fact line follow the amount", async ({ page }) => {
    await openForm(page);
    await expect(page.getByTestId("orders-price")).toHaveValue("0.0069");
    await expect(page.getByTestId("orders-min-out")).toHaveText("—");
    await page.getByTestId("orders-amount").fill("100");
    await expect(page.getByTestId("orders-min-out")).toHaveText("0.69 SOL");
    await expect(page.getByTestId("orders-vs-market")).toHaveText("at market");
    await expect(page.getByTestId("orders-use-market")).toHaveCount(0); // nothing to reset yet
    await shot(page, "01-limit-prefilled-usdc-to-sol");
  });

  test("a price above market says so, and the floor follows", async ({ page }) => {
    await openForm(page);
    await page.getByTestId("orders-amount").fill("100");
    await page.getByTestId("orders-price").fill("0.00704");
    await expect(page.getByTestId("orders-min-out")).toHaveText("0.704 SOL");
    await expect(page.getByTestId("orders-vs-market")).toHaveText("2.0% above market");
    await expect(page.getByTestId("orders-use-market")).toBeVisible();
    await shot(page, "02-limit-above-market");
  });

  test("a price below market says it fills at once, like a swap, when the keeper's own quote reaches the floor", async ({ page }) => {
    await openForm(page);
    await page.getByTestId("orders-amount").fill("100");
    await page.getByTestId("orders-price").fill("0.0068");
    // 100 USDC less the 0.10% keeper fee quotes 0.6802 SOL in this pool, the floor is 0.68
    await expect(page.getByTestId("orders-vs-market")).toHaveText("1.4% below market — fills at once, like a swap");
    await shot(page, "03-limit-below-market");
  });

  test("below market inside the keeper-fee band: only the percentage, no fills claim", async ({ page }) => {
    await openForm(page);
    await page.getByTestId("orders-amount").fill("10");
    await page.getByTestId("orders-price").fill("0.006875"); // 0.4% below market, above market x (1 - pool fee), yet the keeper's quote is 0.0687 SOL < 0.06875
    await expect(page.getByTestId("orders-vs-market")).toHaveText("0.4% below market");
    await shot(page, "03b-limit-below-market-no-fill-claim");
  });

  test("a big amount's price impact: below market, does not fill", async ({ page }) => {
    await openForm(page);
    await page.getByTestId("orders-amount").fill("1000");
    await page.getByTestId("orders-price").fill("0.0068"); // 1.4% below, but 1,000 USDC moves this pool by about 9%
    await expect(page.getByTestId("orders-vs-market")).toHaveText("1.4% below market");
    // the quote asked for the amount after the keeper fee: 999 USDC, not 1,000
    await expect.poll(() => tiers.requests.some((u) => u.searchParams.get("amountIn") === "999000000")).toBe(true);
  });

  test("no fills claim while the quote has not arrived", async ({ page }) => {
    await page.route((url) => url.pathname === "/api/tiers" && url.searchParams.has("amountIn"), async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.fallback(); });
    await openForm(page);
    await page.getByTestId("orders-amount").fill("100");
    await page.getByTestId("orders-price").fill("0.0068");
    await expect(page.getByTestId("orders-vs-market")).toHaveText("1.4% below market");
    await expect(page.getByTestId("orders-vs-market")).toHaveText("1.4% below market — fills at once, like a swap", { timeout: 10_000 });
  });

  test("a price inside the pool fee is below market but is not told it fills", async ({ page }) => {
    await openForm(page);
    await page.getByTestId("orders-amount").fill("100");
    await page.getByTestId("orders-price").fill("0.00689"); // 0.14% below; the 0.30% tier takes more than that
    await expect(page.getByTestId("orders-vs-market")).toHaveText("0.1% below market");
    await page.waitForTimeout(800);
    await expect(page.getByTestId("orders-vs-market")).toHaveText("0.1% below market");
  });

  test("the SOL-to-USDC direction is prefilled too, and flipping refills an unedited price", async ({ page }) => {
    await openForm(page);
    await page.getByTestId("orders-flip").click();
    await expect(page.getByTestId("orders-price")).toHaveValue("145");
    await page.getByTestId("orders-amount").fill("2");
    await expect(page.getByTestId("orders-min-out")).toHaveText("290 USDC");
    await expect(page.getByTestId("orders-vs-market")).toHaveText("at market");
    await shot(page, "04-limit-flipped-sol-to-usdc");
    await page.getByTestId("orders-flip").click();
    await expect(page.getByTestId("orders-price")).toHaveValue("0.0069");
  });

  test("a different fee tier refills an unedited price", async ({ page }) => {
    await openForm(page);
    await expect(page.getByTestId("orders-price")).toHaveValue("0.0069");
    await page.getByTestId("orders-tier-0.05%").click();
    await expect(page.getByTestId("orders-price")).toHaveValue("0.007");
    await page.getByTestId("orders-tier-1.00%").click();
    await expect(page.getByTestId("orders-price")).toHaveValue("0.0068");
  });

  test("a price the person typed is kept through a tier change; use market resets it", async ({ page }) => {
    await openForm(page);
    await page.getByTestId("orders-price").fill("0.0072");
    await page.getByTestId("orders-tier-0.05%").click();
    await expect(page.getByTestId("orders-price")).toHaveValue("0.0072");
    await page.getByTestId("orders-use-market").click();
    await expect(page.getByTestId("orders-price")).toHaveValue("0.007"); // the 0.05% tier's market
    await expect(page.getByTestId("orders-use-market")).toHaveCount(0);
    await page.getByTestId("orders-tier-0.30%").click();
    await expect(page.getByTestId("orders-price")).toHaveValue("0.0069"); // following the market again
  });

  test("a typed price stays the same price through a flip: inverted into the other units, and back", async ({ page }) => {
    await openForm(page);
    await page.getByTestId("orders-amount").fill("100");
    await page.getByTestId("orders-price").fill("0.0072");
    await expect(page.getByTestId("orders-vs-market")).toHaveText("4.3% above market");
    await page.getByTestId("orders-flip").click();
    await expect(page.getByTestId("orders-price")).toHaveValue("138.8889"); // 1 / 0.0072
    await page.getByTestId("orders-amount").fill("2");
    await expect(page.getByTestId("orders-min-out")).toHaveText("277.7778 USDC"); // not 0.0144 USDC at a near-zero price
    await expect(page.getByTestId("orders-vs-market")).toHaveText("4.2% below market"); // 138.89 against 145
    await expect(page.getByTestId("orders-use-market")).toBeVisible();
    await shot(page, "04b-limit-typed-price-flipped");
    await page.getByTestId("orders-flip").click();
    await expect(page.getByTestId("orders-price")).toHaveValue("0.0072"); // exactly what was typed
  });

  test("a market that moves while the form is open refills an unedited price; an edited one stays", async ({ page }) => {
    await page.clock.install();
    await openForm(page);
    await expect(page.getByTestId("orders-price")).toHaveValue("0.0069");
    scale.value = 1.5;
    await page.clock.runFor(16_000); // the form reads the market again every 15 s
    await expect(page.getByTestId("orders-price")).toHaveValue("0.01035");
    await page.getByTestId("orders-price").fill("0.0072");
    scale.value = 2;
    await page.clock.runFor(16_000);
    await page.waitForTimeout(300);
    await expect(page.getByTestId("orders-price")).toHaveValue("0.0072");
    await expect(page.getByTestId("orders-use-market")).toContainText("0.0138");
  });

  test("the market is read from the active chain, by the order's own pool, and a chain switch reads it again", async ({ page }) => {
    await openForm(page);
    await expect(page.getByTestId("orders-price")).toHaveValue("0.0069");
    expect(tiers.requests.length).toBeGreaterThan(0);
    expect(tiers.requests.every((u) => u.searchParams.get("chain") === "200010")).toBe(true);
    const before = tiers.requests.length;
    await pickChain(page, "121214"); // Martius: the other chain with an orders entry (Esquiline has none: its dex is not the one orders pins)
    await expect(page.getByTestId("orders-price")).toHaveValue("0.00759", { timeout: 15_000 }); // mocked 10% higher
    expect(tiers.requests.length).toBeGreaterThan(before);
    expect(tiers.requests.at(-1)!.searchParams.get("chain")).toBe("121214");
    await shot(page, "04c-limit-other-chain-market");
  });

  test("clearing the box leaves it empty: no refill under the person's hands", async ({ page }) => {
    await openForm(page);
    await expect(page.getByTestId("orders-price")).toHaveValue("0.0069");
    await page.getByTestId("orders-price").fill("");
    await page.waitForTimeout(300);
    await expect(page.getByTestId("orders-price")).toHaveValue("");
    await page.getByTestId("orders-amount").fill("5");
    await expect(page.getByTestId("orders-place-btn")).toHaveText("Connect wallet");
  });

  test("more decimals than the token has are refused in the amount box", async ({ page }) => {
    await openForm(page);
    await page.getByTestId("orders-amount").pressSequentially("1.1234567");
    await expect(page.getByTestId("orders-amount")).toHaveValue("1.123456");
  });

  test("DCA: the minimum price starts 1% under the pool's quote of a tranche, below the market, and the market is shown beside it", async ({ page }) => {
    await openForm(page, "dca");
    await expect(page.getByTestId("orders-price")).toHaveValue(""); // no amount, no quote, no default
    await page.getByTestId("orders-amount").fill("100"); // 4 tranches of 25 USDC on the 0.30% tier
    const trancheIn = 25_000_000n;
    const quote = quoteOut({ amountIn: trancheIn - (trancheIn * 10n) / 10_000n, ...RESERVES.AtoB, fees: { tradeNum: FEE_BPS["0.30%"], tradeDen: 10_000n, ownerNum: 0n, ownerDen: 10_000n } });
    const quotePrice = Number(quote) / Number(trancheIn) * 1e-3; // SOL per USDC the pool pays on a tranche
    await expect.poll(async () => Number(await page.getByTestId("orders-price").inputValue())).toBeGreaterThan(0);
    const shown = Number(await page.getByTestId("orders-price").inputValue());
    expect(shown / quotePrice).toBeGreaterThan(0.9899);
    expect(shown / quotePrice).toBeLessThan(0.9901);
    expect(shown).toBeLessThan(0.0069 * 0.99); // under the spot-based floor: the pool's fee and the price impact are in it
    await expect(page.getByTestId("orders-use-market")).toContainText("market 0.0069");
    await expect(page.getByTestId("orders-receive")).toHaveCount(0);
    await shot(page, "05-dca-market-reference");
    await page.getByTestId("orders-use-market").click();
    await expect(page.getByTestId("orders-price")).toHaveValue("0.0069");
    await shot(page, "05b-dca-min-price-used");
  });

  test("no market read: the form says so and the price box stays the person's", async ({ page }) => {
    await page.unroute((url) => url.pathname === "/api/tiers");
    await mockTiers(page, true);
    await openForm(page);
    await expect(page.getByTestId("orders-market-unavailable")).toBeVisible();
    await expect(page.getByTestId("orders-price")).toHaveValue("");
    await page.getByTestId("orders-price").fill("0.007");
    await page.getByTestId("orders-amount").fill("10");
    await expect(page.getByTestId("orders-min-out")).toHaveText("0.07 SOL");
    await expect(page.getByTestId("orders-vs-market")).toHaveCount(0);
    await shot(page, "06-limit-no-market-read");
  });
});

// ── balance, Max, insufficient (Solana wallet) ───────────────────────────────

test.describe("Balance and Max for the sell amount", () => {
  test.beforeEach(async ({ page }) => { await mockTiers(page); });

  test("balance, Max and Insufficient USDC", async ({ page }) => {
    await mockRpc(page, { token: 25_500_000n });
    await injectSolWallet(page, Keypair.generate());
    await openForm(page);
    await connectWallet(page, "solana");
    await expect(page.getByTestId("orders-balance")).toHaveText("Balance 25.5 USDC");
    await page.getByTestId("orders-max").click();
    await expect(page.getByTestId("orders-amount")).toHaveValue("25.5");
    await expect(page.getByTestId("orders-place-btn")).toBeEnabled();
    await page.getByTestId("orders-amount").fill("25.6");
    await expect(page.getByTestId("orders-place-btn")).toHaveText("Insufficient USDC");
    await expect(page.getByTestId("orders-place-btn")).toBeDisabled();
    await shot(page, "07-balance-max-insufficient");
  });

  test("a balance that could not be read says so and does not block the order", async ({ page }) => {
    await mockRpc(page, { token: null });
    await injectSolWallet(page, Keypair.generate());
    await openForm(page);
    await connectWallet(page, "solana");
    await expect(page.getByTestId("orders-balance-unreadable")).toBeVisible();
    await expect(page.getByTestId("orders-balance")).toHaveCount(0);
    await page.getByTestId("orders-amount").fill("5");
    await expect(page.getByTestId("orders-place-btn")).toHaveText("Place limit order");
    await expect(page.getByTestId("orders-place-btn")).toBeEnabled();
    await shot(page, "08-balance-unreadable");
  });

  test("selling SOL: balance is plain SOL minus what the order itself costs", async ({ page }) => {
    // 5 SOL plain, no wSOL account: the order keeps back the escrow, the order account, the wSOL account and the owner's USDC account (4 x 0.00203928) + 0.002
    await mockRpc(page, { token: 0n, plainLamports: 5_000_000_000n });
    await injectSolWallet(page, Keypair.generate());
    await openForm(page);
    await page.getByTestId("orders-flip").click();
    await connectWallet(page, "solana");
    await expect(page.getByTestId("orders-balance")).toHaveText("Balance 4.989842 SOL");
    await page.getByTestId("orders-max").click();
    await expect(page.getByTestId("orders-amount")).toHaveValue("4.98984288");
    await expect(page.getByTestId("orders-place-btn")).toBeEnabled();
    await shot(page, "09-sell-sol-balance-max");
  });
});

// ── plain SOL is wrapped in the same transaction ──────────────────────

interface Wire { program: string; data: Buffer }
function instructionsOf(b64: string): Wire[] {
  // a v1 message keeps each instruction's header (program index) and payload (accounts, data) apart
  const msg = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(Buffer.from(b64, "base64")).messageBytes) as unknown as {
    staticAccounts: string[];
    instructionHeaders: { programAccountIndex: number }[];
    instructionPayloads: { instructionData: Uint8Array }[];
  };
  return msg.instructionHeaders.map((h, i) => ({ program: String(msg.staticAccounts[h.programAccountIndex]), data: Buffer.from(msg.instructionPayloads[i].instructionData) }));
}

test.describe("Sell SOL with plain SOL", () => {
  test("the order transaction wraps the shortfall: transfer to the wSOL account, then sync", async ({ page }) => {
    await mockTiers(page);
    const sent: string[] = [];
    await mockRpc(page, {
      token: 0n, plainLamports: 5_000_000_000n,
      handlers: { sendTransaction: (p) => { sent.push((p as string[])[0]); return "5j7s1Qb1x9rC6h2u3v4w5x6y7z8A9B1C2D3E4F5G6H7J8K9L1M2N3P4Q5R6S7T8U9V"; } },
    });
    await injectSolWallet(page, Keypair.generate());
    await openForm(page);
    await page.getByTestId("orders-flip").click();
    await connectWallet(page, "solana");
    await page.getByTestId("orders-amount").fill("1");
    await expect(page.getByTestId("orders-min-out")).toHaveText("145 USDC"); // 1 SOL at the prefilled market of 145
    await expect(page.getByTestId("orders-place-btn")).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId("orders-place-btn").click();
    await expect.poll(() => sent.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(1);

    const ixs = instructionsOf(sent[0]);
    // the minimum the order carries on chain is the figure on the screen (Place layout: tag, nonce 8, bump, side, amount_in_total, tranche_in, min_out_per_tranche)
    const place = ixs.find((i) => i.program === ORDERS_PROGRAM && i.data.length >= 53 && i.data[0] === 0);
    expect(place, "the Place instruction").toBeTruthy();
    expect(place!.data.readBigUInt64LE(11)).toBe(1_000_000_000n); // amount_in_total: 1 SOL
    expect(place!.data.readBigUInt64LE(27)).toBe(145_000_000n); // min_out_per_tranche: 145 USDC, as "You receive at least" says
    const sys = ixs.find((i) => i.program === SystemProgram.programId.toBase58() && i.data.readUInt32LE(0) === 2); // Transfer
    expect(sys, "a system transfer wraps the SOL").toBeTruthy();
    expect(sys!.data.readBigUInt64LE(4)).toBe(1_000_000_000n); // the whole sell amount: the wSOL account held nothing
    const sync = ixs.find((i) => i.program === TOKEN_PROGRAM_ID.toBase58() && i.data.length === 1 && i.data[0] === 17); // SyncNative
    expect(sync, "then SyncNative").toBeTruthy();
    expect(ixs.indexOf(sys!)).toBeLessThan(ixs.indexOf(sync!));
    // the wSOL account is closed LAST, after the order is placed: the wrap's leftover comes back as plain SOL
    const closeAt = (w: Wire[]) => w.map((i, k) => (i.program === TOKEN_PROGRAM_ID.toBase58() && i.data.length === 1 && i.data[0] === 9 ? k : -1)).filter((k) => k >= 0);
    expect(closeAt(ixs)).toEqual([ixs.length - 1]);
    expect(ixs.indexOf(place!)).toBeLessThan(ixs.length - 1);
    await expect(page.getByTestId("ordflow-done")).toBeVisible({ timeout: 30_000 });
    await shot(page, "10-sell-sol-placed");
  });

  test("selling USDC adds no wrap and no close", async ({ page }) => {
    await mockTiers(page);
    const sent: string[] = [];
    await mockRpc(page, {
      token: 50_000_000n,
      handlers: { sendTransaction: (p) => { sent.push((p as string[])[0]); return "5j7s1Qb1x9rC6h2u3v4w5x6y7z8A9B1C2D3E4F5G6H7J8K9L1M2N3P4Q5R6S7T8U9V"; } },
    });
    await injectSolWallet(page, Keypair.generate());
    await openForm(page);
    await connectWallet(page, "solana");
    await page.getByTestId("orders-amount").fill("10");
    await expect(page.getByTestId("orders-place-btn")).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId("orders-place-btn").click();
    await expect.poll(() => sent.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(1);
    const ixs = instructionsOf(sent[0]);
    expect(ixs.some((i) => i.program === TOKEN_PROGRAM_ID.toBase58() && i.data.length === 1 && i.data[0] === 17)).toBe(false);
    expect(ixs.some((i) => i.program === TOKEN_PROGRAM_ID.toBase58() && i.data.length === 1 && i.data[0] === 9), "no SOL leg, no close").toBe(false);
    expect(ixs.some((i) => i.program === SystemProgram.programId.toBase58() && i.data.length >= 12 && i.data.readUInt32LE(0) === 2)).toBe(false);
  });
});

// ── EVM lane: the whole sequence is checked before the first prompt ───

const MOCK_EOA = "0x1111222233334444555566667777888899990000";
const MOCK_HASH = "0x" + "cd".repeat(32);
// An injected EVM provider; `cancelFrom` = the 1-based send that is rejected (0 = none).
const ethScript = (cancelFrom: number) => `
  (() => {
    const HASH = '${MOCK_HASH}';
    const receipt = { status: '0x1', transactionHash: HASH, transactionIndex: '0x0', blockNumber: '0x10', blockHash: '0x' + '22'.repeat(32),
      from: '${MOCK_EOA}', to: '0x' + '33'.repeat(20), cumulativeGasUsed: '0x5208', gasUsed: '0x5208', logs: [], logsBloom: '0x' + '00'.repeat(256),
      type: '0x2', effectiveGasPrice: '0x0', contractAddress: null };
    window.__sent = 0;
    window.ethereum = { isMetaMask: true, request: async ({ method, params }) => {
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return ['${MOCK_EOA}'];
      if (method === 'eth_chainId') return '0x30D4A';
      if (method === 'net_version') return '200010';
      if (method === 'eth_maxPriorityFeePerGas' || method === 'eth_gasPrice') return '0x0';
      if (method === 'eth_blockNumber') return '0x10';
      if (method === 'eth_estimateGas') return '0x5208';
      if (method === 'eth_getTransactionCount') return '0x0';
      if (method === 'eth_sendTransaction') {
        window.__sent += 1;
        if (${cancelFrom} > 0 && window.__sent >= ${cancelFrom}) { const e = new Error('User rejected the request.'); e.code = 4001; throw e; }
        return HASH;
      }
      if (method === 'eth_getTransactionByHash') return { hash: HASH, blockNumber: '0x10', blockHash: receipt.blockHash, transactionIndex: '0x0', from: receipt.from, to: receipt.to,
        nonce: '0x0', value: '0x0', gas: '0x5208', input: '0x', type: '0x2', chainId: '0x30D4A', gasPrice: '0x0', maxFeePerGas: '0x0', maxPriorityFeePerGas: '0x0',
        accessList: [], v: '0x1', r: '0x' + '11'.repeat(32), s: '0x' + '12'.repeat(32) };
      if (method === 'eth_getTransactionReceipt') return receipt;
      return null;
    }, on: () => {}, removeListener: () => {} };
  })();
`;
const sentCount = (page: Page) => page.evaluate(() => (window as unknown as { __sent: number }).__sent);

test.describe("EVM order: the whole sequence is checked before the first prompt", () => {
  test.beforeEach(async ({ page }) => { await mockTiers(page); });

  async function fill(page: Page, amount: string) {
    await openForm(page);
    await connectWallet(page, "evm");
    await page.getByTestId("orders-amount").fill(amount);
  }

  test("more USDC than the wallet holds: stopped before any prompt, with the reason", async ({ page }) => {
    await page.addInitScript(ethScript(0));
    await mockEvmRpc(page);
    await mockRpc(page, { token: 5_000_000n });
    await fill(page, "10");
    // the screen already knows: the button says so and nothing is sent
    await expect(page.getByTestId("orders-place-btn")).toHaveText("Insufficient USDC");
    expect(await sentCount(page)).toBe(0);
    await shot(page, "11-evm-insufficient");
  });

  test("the check at the button: a balance that fell after the screen read it stops the order before the first prompt", async ({ page }) => {
    await page.addInitScript(ethScript(0));
    await mockEvmRpc(page);
    let balance = 50_000_000n;
    await mockRpc(page, { handlers: { getTokenAccountBalance: () => ({ context: { slot: 1 }, value: { amount: balance.toString(), decimals: 6, uiAmount: 0, uiAmountString: "0" } }) } });
    await fill(page, "10");
    await expect(page.getByTestId("orders-balance")).toHaveText("Balance 50 USDC");
    await expect(page.getByTestId("orders-place-btn")).toBeEnabled({ timeout: 15_000 });
    balance = 2_000_000n; // spent elsewhere
    await page.getByTestId("orders-place-btn").click();
    await expect(page.getByTestId("ordflow-failed")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("orders-flow")).toContainText("Not enough USDC: you have 2, this order may use 10.");
    await expect(page.getByTestId("orders-flow")).toContainText("Nothing was sent.");
    expect(await sentCount(page)).toBe(0);
    await shot(page, "12-evm-precheck-token-stop");
  });

  test("not enough gas token for every step: stopped before the first prompt", async ({ page }) => {
    await page.addInitScript(ethScript(0));
    await mockEvmRpc(page, { gasBalanceWei: 1_000_000n });
    await mockRpc(page, { token: 50_000_000n });
    await fill(page, "10");
    await expect(page.getByTestId("orders-place-btn")).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId("orders-place-btn").click();
    await expect(page.getByTestId("ordflow-failed")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("orders-flow")).toContainText(/Not enough USDC for network fees/);
    await expect(page.getByTestId("orders-flow")).toContainText("Nothing was sent.");
    expect(await sentCount(page)).toBe(0);
    await shot(page, "13-evm-precheck-gas-stop");
  });

  test("setup landed, then the order prompt was cancelled: the text says the setup went through, never Nothing moved", async ({ page }) => {
    await page.addInitScript(ethScript(2)); // the escrow setup (1st send, plus the funding when cold) goes through, a later one is cancelled
    await mockEvmRpc(page);
    await mockRpc(page, { token: 50_000_000n, plainLamports: 10_000_000n }); // a warm PDA: one setup prompt, then the order
    await fill(page, "10");
    await expect(page.getByTestId("orders-place-btn")).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId("orders-place-btn").click();
    await expect(page.getByTestId("ordflow-failed")).toBeVisible({ timeout: 30_000 });
    const flow = page.getByTestId("orders-flow");
    await expect(flow).toContainText("Your account setup went through");
    await expect(flow).toContainText("the order itself was not placed");
    await expect(flow).not.toContainText(/nothing moved/i);
    expect(await sentCount(page)).toBe(2);
    await shot(page, "14-evm-setup-landed-then-cancelled");
  });

  test("the first prompt cancelled: nothing landed, so Nothing moved is true", async ({ page }) => {
    await page.addInitScript(ethScript(1));
    await mockEvmRpc(page);
    await mockRpc(page, { token: 50_000_000n, plainLamports: 10_000_000n });
    await fill(page, "10");
    await expect(page.getByTestId("orders-place-btn")).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId("orders-place-btn").click();
    await expect(page.getByTestId("orders-flow")).toContainText("Cancelled in your wallet. Nothing moved.", { timeout: 30_000 });
  });
});

// ── open orders from the chain ─────────────────────────────────

/** A 230-byte order account (orders/src/state.rs layout), as the chain would hold it. */
function orderAccount(o: { owner: string; pool: string; aToB: boolean; amount: bigint; minOut: bigint; interval?: bigint; nonce?: bigint }): string {
  const b = Buffer.alloc(230);
  b[0] = 1; b[2] = 0;
  new PublicKey(o.owner).toBuffer().copy(b, 3);
  new PublicKey(o.pool).toBuffer().copy(b, 35);
  new PublicKey(Buffer.alloc(32, 7)).toBuffer().copy(b, 67); // input escrow
  b.writeBigUInt64LE(o.nonce ?? 1n, 163);
  b[171] = o.aToB ? 1 : 0;
  b.writeBigUInt64LE(o.amount, 172);
  b.writeBigUInt64LE(o.amount, 180);
  b.writeBigUInt64LE(o.interval ? o.amount / 4n : o.amount, 188);
  b.writeBigUInt64LE(o.minOut, 196);
  b.writeBigUInt64LE(o.interval ?? 0n, 204);
  b.writeBigInt64LE(BigInt(Math.floor(Date.now() / 1000) + 86400), 220);
  b.writeUInt16LE(10, 228);
  return b.toString("base64");
}
const ORDERS_PROGRAM = "ordWTztCBW7fpoq6eLHQBp2aeoB17CAbmAx6FjtfQ7C";
const acct = (data: string, owner = ORDERS_PROGRAM) => ({ lamports: 1, owner, data: [data, "base64"], executable: false, rentEpoch: 0, space: 230 });
const ACC_A = new PublicKey(Buffer.alloc(32, 21)).toBase58();
const ACC_B = new PublicKey(Buffer.alloc(32, 22)).toBase58();
const ACC_C = new PublicKey(Buffer.alloc(32, 23)).toBase58();

/** The site's /api/orders: the server's account-index read. `answer` gets the owner and returns the PDAs, or null for a failed read. */
async function mockOrdersApi(page: Page, answer: (owner: string, chain: string) => string[] | null) {
  const asked: { owner: string; chain: string }[] = [];
  await page.route((url) => url.pathname === "/api/orders", (route) => {
    const u = new URL(route.request().url());
    const owner = u.searchParams.get("owner") ?? "", chain = u.searchParams.get("chain") ?? "";
    asked.push({ owner, chain });
    const pdas = answer(owner, chain);
    return pdas ? route.fulfill({ json: { pdas } }) : route.fulfill({ status: 503, json: { error: "Solana RPC unavailable" } });
  });
  return asked;
}
/** The methods the browser asked /rpc for must be ones the real /rpc allows (it answers the others with -32601). */
const methodsAllowed = (calls: { method: string }[]) => calls.map((c) => c.method).filter((m) => !ALLOWED_METHODS.includes(m));

test.describe("Open orders are read from the chain for the connected wallet", () => {
  test.beforeEach(async ({ page }) => { await mockTiers(page); });

  test("orders this browser never placed are listed: Sell <token>, kind from the order, and a foreign pool is dropped", async ({ page }) => {
    const kp = Keypair.generate();
    const mine = kp.publicKey.toBase58();
    const data: Record<string, string> = {
      [ACC_A]: orderAccount({ owner: mine, pool: POOL_030.swapState, aToB: false, amount: 2_000_000_000n, minOut: 290_000_000n }), // sells SOL
      [ACC_B]: orderAccount({ owner: mine, pool: POOL_030.swapState, aToB: true, amount: 40_000_000n, minOut: 0n, interval: 3600n }),  // DCA, sells USDC
      [ACC_C]: orderAccount({ owner: mine, pool: new PublicKey(Buffer.alloc(32, 99)).toBase58(), aToB: true, amount: 5_000_000n, minOut: 1n }), // a pool of another chain
    };
    const asked = await mockOrdersApi(page, (owner) => (owner === mine ? Object.keys(data) : []));
    const calls = await mockRpc(page, {
      handlers: { getMultipleAccounts: (p) => ({ context: { slot: 1 }, value: (p[0] as string[]).map((k) => (data[k] ? acct(data[k]) : null)) }) },
    });
    await injectSolWallet(page, kp);
    await page.goto("/positions");
    await connectWallet(page, "solana");
    await expect(page.getByTestId(`order-row-${ACC_A}`)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId(`order-row-${ACC_B}`)).toBeVisible();
    await expect(page.getByTestId(`order-row-${ACC_C}`)).toHaveCount(0);
    // the server was asked for this wallet's orders on the active chain; the browser's /rpc was asked only for what it allows
    expect(asked.some((a) => a.owner === mine && a.chain === "200010")).toBe(true);
    expect(methodsAllowed(calls)).toEqual([]);
    // An order that sells SOL says Sell SOL, not Buy
    await expect(page.getByTestId(`order-side-${ACC_A}`)).toHaveText("Sell SOL");
    await expect(page.getByTestId(`order-side-${ACC_B}`)).toHaveText("Sell USDC");
    await expect(page.getByTestId(`order-row-${ACC_A}`)).toContainText("2 SOL");
    await expect(page.getByTestId(`order-row-${ACC_A}`)).toContainText("145 USDC"); // the limit price, no cut-off digits
    await expect(page.getByTestId(`order-row-${ACC_A}`)).toContainText("Limit");
    await expect(page.getByTestId(`order-row-${ACC_B}`)).toContainText("DCA");
    await expect(page.getByTestId("open-orders-table")).not.toContainText("Buy");
    await shot(page, "15-open-orders-from-chain");
  });

  test("the server's read fails but this browser has its own record: that order is still listed", async ({ page }) => {
    const kp = Keypair.generate();
    const data = orderAccount({ owner: kp.publicKey.toBase58(), pool: POOL_030.swapState, aToB: false, amount: 1_000_000_000n, minOut: 140_000_000n });
    await mockOrdersApi(page, () => null);
    await mockRpc(page, { handlers: { getMultipleAccounts: (p) => ({ context: { slot: 1 }, value: (p[0] as string[]).map((k) => (k === ACC_A ? acct(data) : null)) }) } });
    await injectSolWallet(page, kp);
    await page.addInitScript(({ owner, pda }) => {
      window.localStorage.setItem(`rome-dex:orders:200010:${owner}`, JSON.stringify([{ pda, nonce: "1", pairId: "USDC-SOL", tier: "0.30%", aToB: false, kind: "limit", placedAt: 1 }]));
    }, { owner: kp.publicKey.toBase58(), pda: ACC_A });
    await page.goto("/positions");
    await connectWallet(page, "solana");
    await expect(page.getByTestId(`order-row-${ACC_A}`)).toBeVisible({ timeout: 15_000 });
    // the list is incomplete (orders from another browser are missing), and it says so
    await expect(page.getByTestId("open-orders-status")).toContainText("Orders placed from another browser could not be read right now");
    await shot(page, "17-open-orders-partial-read-notice");
  });

  test("another wallet's order in this browser's records is never listed", async ({ page }) => {
    const kp = Keypair.generate();
    const someoneElse = Keypair.generate().publicKey.toBase58();
    const data = orderAccount({ owner: someoneElse, pool: POOL_030.swapState, aToB: true, amount: 1_000_000n, minOut: 1n });
    await mockOrdersApi(page, () => []);
    await mockRpc(page, { handlers: { getMultipleAccounts: (p) => ({ context: { slot: 1 }, value: (p[0] as string[]).map((k) => (k === ACC_A ? acct(data) : null)) }) } });
    await injectSolWallet(page, kp);
    await page.addInitScript(({ owner, pda }) => {
      window.localStorage.setItem(`rome-dex:orders:${owner}`, JSON.stringify([{ pda, nonce: "1", pairId: "USDC-SOL", tier: "0.30%", aToB: true, kind: "limit", placedAt: 1 }]));
    }, { owner: kp.publicKey.toBase58(), pda: ACC_A });
    await page.goto("/positions");
    await connectWallet(page, "solana");
    await expect(page.getByTestId("open-orders-empty")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId(`order-row-${ACC_A}`)).toHaveCount(0);
  });

  test("an order of another chain's pool is not drawn on this chain (keyed by chain)", async ({ page }) => {
    const kp = Keypair.generate();
    const mine = kp.publicKey.toBase58();
    // the server answers with an order whose pool belongs to Esquiline; the active chain is Hadrian
    const data = orderAccount({ owner: mine, pool: ESQ_030.swapState, aToB: true, amount: 5_000_000n, minOut: 30_000_000n });
    await mockOrdersApi(page, () => [ACC_A]);
    await mockRpc(page, { handlers: { getMultipleAccounts: (p) => ({ context: { slot: 1 }, value: (p[0] as string[]).map((k) => (k === ACC_A ? acct(data) : null)) }) } });
    await injectSolWallet(page, kp);
    await page.goto("/positions");
    await connectWallet(page, "solana");
    await expect(page.getByTestId("open-orders-empty")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId(`order-row-${ACC_A}`)).toHaveCount(0);
  });

  test("a chain read that fails with nothing local says so", async ({ page }) => {
    await mockOrdersApi(page, () => null);
    await mockRpc(page);
    await injectSolWallet(page, Keypair.generate());
    await page.goto("/positions");
    await connectWallet(page, "solana");
    await expect(page.getByTestId("open-orders-status")).toContainText("could not be read from the chain", { timeout: 15_000 });
    await shot(page, "16-open-orders-read-failed");
  });
});

// ── what the order button says, the schedule against the 7-day expiry, a price kept per tab ──

test.describe("Order button and schedule (Solana wallet)", () => {
  test.beforeEach(async ({ page }) => {
    await mockTiers(page);
    await mockRpc(page, { token: 1_000_000_000_000n });
    await injectSolWallet(page, Keypair.generate());
  });

  test("a DCA that outlasts the 7-day order says so and cannot be placed; days are plural", async ({ page }) => {
    await openForm(page, "dca");
    await connectWallet(page, "solana");
    await page.getByTestId("orders-amount").fill("100");
    await page.getByTestId("orders-tranches").fill("4");
    await page.getByTestId("orders-interval").fill("3");
    await page.getByTestId("orders-unit-day").click();
    await expect(page.getByTestId("orders-summary")).toContainText("4 × every 3 days");
    await expect(page.getByTestId("orders-runs-for")).toHaveText("9 days");
    await expect(page.getByTestId("orders-min-out")).toHaveText(/^0\.16\d* SOL$/); // 1% under the pool's quote of 25 USDC (about 0.1713 SOL)
    await expect(page.getByTestId("orders-place-btn")).toHaveText("Schedule is longer than 7 days");
    await expect(page.getByTestId("orders-place-btn")).toBeDisabled();
    await shot(page, "u1-dca-too-long");
    await lookShot(page, "dca-outlasts-expiry");
    await page.getByTestId("orders-tranches").fill("3"); // last tranche on day 6
    await expect(page.getByTestId("orders-runs-for")).toHaveText("6 days");
    await expect(page.getByTestId("orders-place-btn")).toHaveText("Place DCA order");
    await expect(page.getByTestId("orders-place-btn")).toBeEnabled();
  });

  test("a DCA amount that does not split evenly rounds each tranche up and can be placed; a Limit whose floor rounds to nothing is refused", async ({ page }) => {
    await openForm(page, "dca");
    await connectWallet(page, "solana");
    await page.getByTestId("orders-amount").fill("100.000003"); // 100.000003 over 4 tranches: 25.000001 each (rounded up), never a crumb
    await expect(page.getByTestId("orders-place-btn")).toHaveText("Place DCA order");
    await expect(page.getByTestId("orders-per-tranche")).toContainText("25.000001");
    await shot(page, "u1-dca-too-small");
    await lookShot(page, "dca-rounds-up");
    await page.getByTestId("order-tab-limit").click();
    await page.getByTestId("orders-amount").fill("0.000001"); // 1 raw
    await page.getByTestId("orders-price").fill("0.0000001"); // a price whose floor for 1 raw rounds to 0
    await expect(page.getByTestId("orders-place-btn")).toHaveText("Price too low");
    await page.getByTestId("orders-price").fill("");
    await expect(page.getByTestId("orders-place-btn")).toHaveText("Enter a limit price");
  });

  test("a DCA whose minimum price rounds to nothing says 'Price too low' and the button stays off", async ({ page }) => {
    await openForm(page, "dca");
    await connectWallet(page, "solana");
    await page.getByTestId("orders-amount").fill("100");
    await page.getByTestId("orders-tranches").fill("4");
    await page.getByTestId("orders-interval").fill("1");
    await page.getByTestId("orders-price").fill("0.000000000001");
    await expect(page.getByTestId("orders-place-btn")).toHaveText("Price too low");
    await expect(page.getByTestId("orders-place-btn")).toBeDisabled();
    await lookShot(page, "dca-price-too-low");
    await page.getByTestId("orders-price").fill("");
    await expect(page.getByTestId("orders-place-btn")).toHaveText("Enter a min price"); // a DCA always carries a floor
    await expect(page.getByTestId("orders-place-btn")).toBeDisabled();
  });

  test("a Limit for one lamport of SOL at the market price the form fills in says 'Amount too small', not 'Price too low'", async ({ page }) => {
    await openForm(page, "limit");
    await connectWallet(page, "solana");
    await page.getByTestId("orders-flip").click();
    await expect(page.getByTestId("orders-price")).toHaveValue("145"); // the market, filled in
    await page.getByTestId("orders-amount").fill("0.000000001");
    await expect(page.getByTestId("orders-place-btn")).toHaveText("Amount too small");
    await expect(page.getByTestId("orders-place-btn")).toBeDisabled();
  });

  test("a price typed on Limit is not the DCA's minimum price; Half fills half the balance", async ({ page }) => {
    await openForm(page, "limit");
    await connectWallet(page, "solana");
    await page.getByTestId("orders-price").fill("77");
    await page.getByTestId("orders-amount").fill("100");
    await page.getByTestId("order-tab-dca").click();
    await expect(page.getByTestId("orders-price")).not.toHaveValue("77"); // the DCA's own default, not the 77
    await expect(page.getByTestId("orders-price")).not.toHaveValue("");
    await page.getByTestId("order-tab-limit").click();
    await expect(page.getByTestId("orders-price")).toHaveValue("0.0069"); // back to following the market
    await page.getByTestId("orders-half").click();
    await expect(page.getByTestId("orders-amount")).toHaveValue("500000");
    await lookShot(page, "limit-price-kept");
  });
});
