/**
 * swap-ux.spec.ts — the swap card's everyday behaviour.
 *   - flip keeps the numbers with their tokens and quotes again; changing a token keeps the typed amount when its token stays
 *   - Market, Limit and DCA share the market and the direction, and the address bar carries them
 *   - both token pickers list every token; one-tier markets have no fee-tier row
 *   - a token with no oracle feed shows an estimated dollar value (≈) on the card, in the rate and in Limit / DCA
 *   - the trade's own rate (click to invert), slippage setting, 15 s refresh, review step with dollars
 *   - Limit: header, flip keeps the order size, far-from-market warnings, schedule that fits a phone
 * /api/chains (a tROME market is added), /api/tiers, /api/price, /rpc and the EVM RPC are answered here; nothing is signed or sent.
 * Screenshots go to $SCREEN_SHOTS (the shared screenshot hook, helpers.lookShot) when it is set.
 */
import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import fs from "node:fs";
import path from "node:path";
import { Keypair } from "@solana/web3.js";
import { connectWallet, mockEvmRpc, lookShot } from "./helpers";
import { injectSolWallet } from "./testWallets";

const ETH_SCRIPT = `
  window.ethereum = {
    isMetaMask: true,
    request: async ({ method }) => {
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return ['0x1111222233334444555566667777888899990000'];
      if (method === 'eth_chainId') return '0x30D2A';
      if (method === 'net_version') return '200010';
      if (method === 'eth_maxPriorityFeePerGas' || method === 'eth_gasPrice') return '0x0';
      return null;
    },
    on: () => {},
    removeListener: () => {},
  };
`;

const DEC: Record<string, number> = { USDC: 6, SOL: 9, tROME: 9 };
// Human output per 1 input token, by market and direction (A to B, B to A).
const RATE: Record<string, [number, number]> = { "USDC-SOL": [1 / 90, 90], "tROME-SOL": [0.0033, 300], "tROME-USDC": [0.3, 1 / 0.3] };
const PAIRS: Record<string, [string, string]> = { "USDC-SOL": ["USDC", "SOL"], "tROME-SOL": ["tROME", "SOL"], "tROME-USDC": ["tROME", "USDC"] };
const PRICES: Record<string, unknown> = {
  SOL: { price: 90, decimals: 8, updatedAt: 1, stale: false, source: "pyth" },
  USDC: { price: 1, decimals: 8, updatedAt: 1, stale: false, source: "pyth" },
  tROME: { price: 0.3, decimals: null, updatedAt: 1, stale: false, source: "pool" },
};
const key = () => Keypair.generate().publicKey.toBase58();

interface Mocks { tiers: URL[]; balance: { raw: string }; gate: Promise<void> | null; worse: number }

/** The chain list with a tROME market added to Hadrian (the local config has none), and every read the swap card makes. */
async function mockAll(page: Page, balanceRaw = "100000000000000"): Promise<Mocks> {
  const m: Mocks = { tiers: [], balance: { raw: balanceRaw }, gate: null, worse: 1 };
  const trome = key();
  const pools: Record<string, { tier: string; bps: number; swapState: string }[]> = {};
  await page.route((url) => url.pathname === "/api/chains", async (route) => {
    const res = await route.fetch({ maxRetries: 3 });
    const chains = (await res.json()) as { chainId: string; dex: { tiers: Record<string, unknown>[] } }[];
    const hadrian = chains.find((c) => c.chainId === "200010")!;
    const base = hadrian.dex.tiers.find((t) => t.pairId === "USDC-SOL" && t.tier === "0.30%")! as Record<string, string>;
    const mint = { USDC: base.mintA, SOL: base.mintB, tROME: trome };
    for (const id of ["tROME-SOL", "tROME-USDC"]) {
      const [a, b] = PAIRS[id];
      hadrian.dex.tiers.push({
        ...base, pairId: id, pairName: `${a} / ${b}`, tier: "0.30%", bps: 30, swapState: key(), vaultA: key(), vaultB: key(), poolMint: key(),
        mintA: mint[a as keyof typeof mint], mintB: mint[b as keyof typeof mint], symbols: { A: a, B: b }, decimalsA: DEC[a], decimalsB: DEC[b],
      });
    }
    // The pools' own addresses: the order form reads each pool's rate by its swap-state address.
    for (const t of hadrian.dex.tiers as { pairId: string; tier: string; bps: number; swapState: string }[]) {
      (pools[t.pairId] ??= []).push({ tier: t.tier, bps: t.bps, swapState: t.swapState });
    }
    await route.fulfill({ json: chains });
  });
  await page.route((url) => url.pathname === "/api/tiers", async (route) => {
    const u = new URL(route.request().url());
    m.tiers.push(u);
    if (m.gate) await m.gate; // a held read answers later, at whatever the price is by then
    const id = u.searchParams.get("pairId") ?? "USDC-SOL";
    const dir = u.searchParams.get("dir") === "BtoA" ? 1 : 0;
    const [a, b] = PAIRS[id] ?? PAIRS["USDC-SOL"];
    const [src, dst] = dir === 0 ? [a, b] : [b, a];
    const rate = (RATE[id] ?? RATE["USDC-SOL"])[dir];
    const inRaw = u.searchParams.get("amountIn"), outRaw = u.searchParams.get("amountOut");
    const net = rate * 0.997 * m.worse;
    let amountIn: bigint | null = null, amountOut: bigint | null = null;
    if (inRaw) { amountIn = BigInt(inRaw); amountOut = BigInt(Math.floor((Number(amountIn) / 10 ** DEC[src]) * net * 10 ** DEC[dst])); }
    else if (outRaw) { amountOut = BigInt(outRaw); amountIn = BigInt(Math.ceil((Number(amountOut) / 10 ** DEC[dst] / net) * 10 ** DEC[src])); }
    return route.fulfill({
      json: {
        dir: dir === 0 ? "AtoB" : "BtoA", mode: outRaw ? "exactOut" : "exactIn", bestTier: "0.30%", decimalsA: DEC[a], decimalsB: DEC[b],
        tiers: (pools[id] ?? []).map(({ tier, bps, swapState }) => ({
          tier, bps, swapState, spotPrice: rate * 10 ** (DEC[dst] - DEC[src]),
          amountIn: amountIn?.toString() ?? null, amountOut: amountOut?.toString() ?? null,
          feePaid: amountIn ? (amountIn * 3n / 1000n).toString() : null, isBest: tier === "0.30%",
        })),
      },
    });
  });
  await page.route((url) => url.pathname === "/api/price", (route) => {
    const symbols = (new URL(route.request().url()).searchParams.get("symbols") ?? "").split(",").filter(Boolean);
    return route.fulfill({ json: { prices: Object.fromEntries(symbols.map((s) => [s, PRICES[s] ?? null])) } });
  });
  await page.route((url) => url.pathname === "/rpc", (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { id: number; method: string };
    const ok = (result: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result }) });
    if (body.method === "getTokenAccountBalance") return ok({ context: { slot: 1 }, value: { amount: m.balance.raw, decimals: 6, uiAmount: 0, uiAmountString: "0" } });
    if (body.method === "getBalance") return ok({ context: { slot: 1 }, value: 10_000_000_000 });
    // What a send reads before the wallet is asked to sign (nothing is ever sent).
    if (body.method === "getLatestBlockhash") return ok({ context: { slot: 1 }, value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1000 } });
    if (body.method === "simulateTransaction") return ok({ context: { slot: 1 }, value: { err: null, unitsConsumed: 100_000, logs: [] } });
    return route.fallback();
  });
  await mockEvmRpc(page);
  return m;
}

async function open(page: Page, connected = true, url = "/") {
  await page.addInitScript(ETH_SCRIPT);
  await page.goto(url);
  await expect(page.getByTestId("swap-panel").or(page.getByTestId("orders-form"))).toBeVisible();
  if (connected) await connectWallet(page, "evm");
}
async function pickMarket(page: Page, pairId: string) {
  await page.getByTestId("market-select").click();
  await page.getByTestId(`pair-option-${pairId}`).click();
}
const quoted = (page: Page) => expect(page.getByTestId("rate")).toBeVisible({ timeout: 15_000 });
const num = async (page: Page, id: string) => Number(await page.getByTestId(id).inputValue());

test.describe("Swap card: flip, token choice and the shared market", () => {
  test("flip keeps each number with its token and quotes again (typed 10 USDC becomes receive exactly 10 USDC)", async ({ page }) => {
    await mockAll(page);
    await open(page);
    await page.getByTestId("swap-input").fill("10");
    await quoted(page);
    const sol = await page.getByTestId("swap-output").inputValue();
    await lookShot(page, "before-flip");
    await page.getByTestId("flip-btn").click();
    // The boxes swapped places at once, not emptied.
    await expect(page.getByTestId("swap-input")).toHaveValue(sol);
    await expect(page.getByTestId("swap-output")).toHaveValue("10");
    await expect(page.getByTestId("token-in")).toContainText("SOL");
    await expect(page.getByTestId("output-label")).toHaveText("You receive (exact)");
    await quoted(page);
    // Exact-out for 10 USDC: the pay box is recalculated from the pool, a little more than the old 0.1105 SOL (fee both ways).
    expect(await num(page, "swap-output")).toBe(10);
    expect(await num(page, "swap-input")).toBeGreaterThan(0.11);
    await expect(page.getByTestId("swap-btn")).toContainText("Swap SOL → USDC");
    await lookShot(page, "flip");
    // Flipping with nothing quoted yet carries the typed number to the other box.
    await page.getByTestId("swap-input").fill("");
    await page.getByTestId("swap-output").fill("3");
    await page.getByTestId("flip-btn").click();
    await expect(page.getByTestId("swap-input")).toHaveValue("3");
    await expect(page.getByTestId("swap-output")).toHaveValue(/^\d/);
  });

  test("both pickers list every token; changing a token keeps the typed amount when its token stays; the other side's token flips", async ({ page }) => {
    await mockAll(page);
    await open(page);
    await page.getByTestId("swap-input").fill("5");
    await quoted(page);
    await page.getByTestId("token-in").click();
    for (const s of ["USDC", "SOL", "tROME"]) await expect(page.getByTestId(`token-row-${s}`)).toBeVisible();
    await lookShot(page, "pickers");
    // Picking the token of the other side flips the swap.
    await page.getByTestId("token-row-SOL").click();
    await expect(page.getByTestId("token-in")).toContainText("SOL");
    await expect(page.getByTestId("token-out")).toContainText("USDC");
    await page.getByTestId("flip-btn").click();
    await expect(page.getByTestId("token-in")).toContainText("USDC");
    // Receive tROME while paying USDC: the market becomes tROME/USDC and the typed 5 USDC stays.
    await page.getByTestId("token-out").click();
    await page.getByTestId("token-row-tROME").click();
    await expect(page.getByTestId("token-out")).toContainText("tROME");
    await expect(page.getByTestId("token-in")).toContainText("USDC");
    await expect(page.getByTestId("swap-input")).toHaveValue(/^[\d.]+$/);
    await quoted(page);
    expect(await num(page, "swap-output")).toBeGreaterThan(10); // 5 USDC at 0.3 USDC per tROME
    // Paying a token that has no pool with the receive token moves to the first market that has it.
    await page.getByTestId("token-in").click();
    await page.getByTestId("token-row-SOL").click();
    await expect(page.getByTestId("token-in")).toContainText("SOL");
  });

  test("Limit and DCA open on the same market and direction; the address carries it and a reload restores it", async ({ page }) => {
    await mockAll(page);
    await open(page, false);
    await pickMarket(page, "tROME-SOL");
    await page.getByTestId("flip-btn").click();
    await expect(page.getByTestId("token-in")).toContainText("SOL");
    await expect(page).toHaveURL(/\?pair=tROME-SOL&dir=BtoA$/);
    await page.getByTestId("order-tab-limit").click();
    await expect(page.getByTestId("orders-token-src")).toContainText("SOL");
    await expect(page.getByTestId("orders-token-dst")).toContainText("tROME");
    await lookShot(page, "limit-dca-market");
    await page.getByTestId("order-tab-dca").click();
    await expect(page.getByTestId("orders-token-src")).toContainText("SOL");
    await page.getByTestId("order-tab-market").click();
    await expect(page.getByTestId("token-in")).toContainText("SOL");
    await expect(page.getByTestId("token-out")).toContainText("tROME");
    await page.reload();
    await expect(page.getByTestId("token-in")).toContainText("SOL");
    await expect(page.getByTestId("token-out")).toContainText("tROME");
    // The default market leaves the address clean.
    await pickMarket(page, "USDC-SOL");
    await expect(page.getByTestId("token-in")).toContainText("USDC");
    await page.getByTestId("flip-btn").click();
    await page.getByTestId("flip-btn").click();
    await expect.poll(() => new URL(page.url()).search).toBe("");
    // A link names the market too.
    await page.goto("/?pair=tROME-USDC");
    await expect(page.getByTestId("token-in")).toContainText("tROME");
    await expect(page.getByTestId("token-out")).toContainText("USDC");
  });

  test("a market with one fee tier has no fee-tier row; the one with three keeps it", async ({ page }) => {
    await mockAll(page);
    await open(page, false);
    await page.getByTestId("swap-input").fill("1");
    await expect(page.getByTestId("tier-selector")).toBeVisible();
    await pickMarket(page, "tROME-SOL");
    await expect(page.getByTestId("tier-selector")).toHaveCount(0);
    await page.getByTestId("swap-input").fill("1");
    await expect(page.getByTestId("market-select")).toContainText("0.30%"); // the market badge names the tier
    await page.getByTestId("order-tab-limit").click();
    await expect(page.getByTestId("orders-tier-0.30%")).toHaveCount(0);
    await lookShot(page, "one-fee-tier");
  });
});

test.describe("Dollar values and the rate (the shared price rule)", () => {
  test("a token with no feed shows an estimated dollar value under its box and in the rate; the rate is the trade's own and inverts", async ({ page }) => {
    await mockAll(page);
    await open(page, false);
    await pickMarket(page, "tROME-SOL");
    await page.getByTestId("swap-input").fill("10");
    await quoted(page);
    // Under both boxes: 10 tROME at ≈ $0.30 and the SOL it buys.
    const usd = page.getByTestId("usd-value");
    await expect(usd).toHaveCount(2);
    await expect(usd.first()).toHaveText("≈ $3.00");
    await expect(usd.nth(1)).toHaveText(/^≈ \$2\.9\d$/);
    await expect(page.getByTestId("rate")).toContainText("1 tROME = 0.0032901 SOL");
    await expect(page.getByTestId("rate-usd")).toHaveText("(≈ $0.30)");
    await lookShot(page, "estimated-dollars");
    await page.getByTestId("rate").click();
    await expect(page.getByTestId("rate")).toContainText("1 SOL = 303.9421 tROME");
    await expect(page.getByTestId("rate-usd")).toHaveText("(≈ $90.00)");
    await lookShot(page, "estimated-rate");
    // No separate spot line: one rate on the card.
    await expect(page.getByTestId("spot-rate")).toHaveCount(0);
  });

  test("a pool-estimated price counts in the loss, so a pool that disagrees with the estimate says so in words", async ({ page }) => {
    await mockAll(page);
    const was = PRICES.tROME;
    PRICES.tROME = { price: 0.6, decimals: null, updatedAt: 1, stale: false, source: "pool" }; // the estimate comes from another pool: twice this pool's 0.30
    try {
      await open(page, false);
      await pickMarket(page, "tROME-USDC");
      await page.getByTestId("swap-input").fill("10");
      await quoted(page);
      await expect(page.getByTestId("loss-warning")).toBeVisible();
      await expect(page.getByTestId("loss-pct")).toBeVisible();
      await lookShot(page, "estimated-loss");
    } finally { PRICES.tROME = was; }
  });

  test("Limit and DCA show dollars under the sell amount and under 'you receive at least', for a token with no feed too", async ({ page }) => {
    await mockAll(page);
    await open(page, false);
    await pickMarket(page, "tROME-SOL");
    await page.getByTestId("order-tab-limit").click();
    await page.getByTestId("orders-amount").fill("10");
    await expect(page.getByTestId("orders-form").getByTestId("usd-value").first()).toHaveText("≈ $3.00");
    await expect(page.getByTestId("orders-receive").getByTestId("usd-value")).toHaveText(/^≈ \$2\.9\d$/);
    await lookShot(page, "limit-dollars");
    await page.getByTestId("order-tab-dca").click();
    await page.getByTestId("orders-amount").fill("10");
    await expect(page.getByTestId("orders-per-tranche")).toHaveText("2.5 tROME");
    await expect(page.getByTestId("orders-summary").getByTestId("usd-value").first()).toHaveText("≈ $0.75");
    await lookShot(page, "dca-dollars");
  });

  test("the review shows dollars, the full receive amount, the slippage and the wallet; the title is plain", async ({ page }) => {
    await mockAll(page);
    await open(page);
    await page.getByTestId("swap-input").fill("10");
    await quoted(page);
    await expect(page.getByTestId("swap-btn")).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId("swap-btn").click();
    const dialog = page.getByTestId("confirm-modal");
    await expect(dialog).toContainText("Review swap");
    await expect(page.getByTestId("review-pay").getByTestId("usd-value")).toHaveText("≈ $10.00");
    await expect(page.getByTestId("review-receive").getByTestId("usd-value")).toHaveText(/^≈ \$9\.\d\d$/);
    const box = await page.getByTestId("swap-output").inputValue();
    await expect(page.getByTestId("review-receive")).toContainText(box); // the same number as the box, not cut to 6 decimals
    await expect(dialog).toContainText("Min received (0.5% slip)");
    await expect(page.getByTestId("review-wallet")).toContainText("EVM wallet");
    await expect(page.getByTestId("review-rate")).toContainText("1 USDC = ");
    await expect(page.getByTestId("confirm-swap-btn")).toHaveText("Confirm");
    await lookShot(page, "dollar-line");
    await page.getByTestId("cancel-swap-btn").click();
  });

  test("a pool-priced token (tROME) keeps its dollar figure on its own line below the amount, paying and receiving", async ({ page }) => {
    await mockAll(page);
    await open(page);
    await pickMarket(page, "tROME-SOL");
    await page.getByTestId("swap-input").fill("10");
    await quoted(page);
    await expect(page.getByTestId("swap-btn")).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId("swap-btn").click();
    for (const id of ["review-pay", "review-receive"]) {
      const row = page.getByTestId(id);
      await expect(row.getByTestId("usd-value")).toBeVisible();
      const gap = await row.evaluate((el) => {
        const usd = el.querySelector("[data-testid=usd-value]")!.getBoundingClientRect();
        const icon = el.querySelector("img,svg,span")!.getBoundingClientRect();
        return usd.top - icon.bottom;
      });
      expect(gap, `${id} usd figure sits below the amount line`).toBeGreaterThanOrEqual(-1);
    }
    await lookShot(page, "dollar-line-trome");
    await page.getByTestId("cancel-swap-btn").click();
  });
});

test.describe("Slippage, refresh, focus, Max and the phone", () => {
  test("one settings chip holds the slippage and the priority fee; the chosen slippage moves the bound on the card", async ({ page }) => {
    await mockAll(page);
    await open(page);
    await page.getByTestId("swap-input").fill("10");
    await quoted(page);
    await expect(page.getByTestId("min-received")).toBeVisible();
    const out = Number(await page.getByTestId("swap-output").inputValue());
    const min = async () => Number((await page.getByTestId("min-received").textContent())!.split(" ")[0]);
    expect(await min()).toBeCloseTo(out * 0.995, 4);
    await page.getByTestId("swap-settings-toggle").click();
    await expect(page.getByTestId("swap-settings-popover")).toContainText("Priority fee");
    await lookShot(page, "settings-chip");
    await page.getByTestId("slippage-1").click();
    await expect(page.getByTestId("swap-settings-value")).toContainText("1% slippage");
    await expect(page.getByText("Min received (1% slip)")).toBeVisible();
    expect(await min()).toBeCloseTo(out * 0.99, 4);
    await page.getByTestId("slippage-custom").click();
    await page.getByTestId("slippage-custom-input").fill("7");
    await expect(page.getByTestId("slippage-help")).toContainText("High slippage");
    await lookShot(page, "slippage-bound");
    await page.keyboard.press("Escape");
    // The review uses the same value.
    await page.getByTestId("swap-btn").click();
    await expect(page.getByTestId("confirm-modal")).toContainText("Min received (7% slip)");
    await page.getByTestId("cancel-swap-btn").click();
  });

  test("a quote on screen is read again every 15 s while the page is open", async ({ page }) => {
    test.setTimeout(90_000);
    const m = await mockAll(page);
    await open(page);
    await page.getByTestId("swap-input").fill("10");
    await quoted(page);
    const before = m.tiers.filter((u) => u.searchParams.get("amountIn")).length;
    await expect.poll(() => m.tiers.filter((u) => u.searchParams.get("amountIn")).length, { timeout: 25_000, intervals: [1000] }).toBeGreaterThan(before);
    // No "quoting…" flash from the quiet read, and the typed amount is untouched.
    await expect(page.getByTestId("swap-input")).toHaveValue("10");
  });

  test("a read still in flight when the review opens does not change the review", async ({ page }) => {
    test.setTimeout(90_000);
    const m = await mockAll(page);
    await open(page);
    await page.getByTestId("swap-input").fill("10");
    await quoted(page);
    await expect(page.getByTestId("swap-btn")).toBeEnabled({ timeout: 15_000 });
    // Hold the next refresh read, open the review while it is out, then let it answer 10% worse.
    const before = m.tiers.length;
    let release!: () => void;
    m.gate = new Promise<void>((r) => { release = r; });
    await expect.poll(() => m.tiers.length, { timeout: 25_000, intervals: [500] }).toBeGreaterThan(before);
    await page.getByTestId("swap-btn").click();
    await expect(page.getByTestId("confirm-modal")).toBeVisible();
    const receive = await page.getByTestId("review-receive").innerText();
    const dialogText = await page.getByTestId("confirm-modal").innerText();
    m.worse = 0.9;
    release();
    await page.waitForTimeout(1500);
    expect(await page.getByTestId("review-receive").innerText()).toBe(receive);
    expect(await page.getByTestId("confirm-modal").innerText()).toBe(dialogText);
    await lookShot(page, "review-held");
    await page.getByTestId("cancel-swap-btn").click();
  });

  test("the pay box has focus at desktop width, and not on a phone", async ({ page }) => {
    await mockAll(page);
    await open(page, false);
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe("swap-input");
    await lookShot(page, "pay-focus");
    const phone = await page.context().newPage();
    await mockAll(phone);
    await phone.setViewportSize({ width: 390, height: 844 });
    await open(phone, false);
    await phone.waitForTimeout(500);
    expect(await phone.evaluate(() => document.activeElement?.getAttribute("data-testid"))).not.toBe("swap-input");
    await phone.close();
  });

  test("on a phone the Swap button is on the first screen right under the receive box; Max, Half and tier chips are 36 px tall", async ({ page }) => {
    await mockAll(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page);
    await page.getByTestId("swap-input").fill("10");
    await quoted(page);
    const btn = (await page.getByTestId("swap-btn").boundingBox())!;
    expect(btn.y + btn.height).toBeLessThanOrEqual(844);
    const out = (await page.getByTestId("swap-output").boundingBox())!;
    expect(btn.y).toBeGreaterThan(out.y);
    for (const id of ["max-btn", "half-btn", "tier-option-0.30%"]) expect((await page.getByTestId(id).boundingBox())!.height, id).toBeGreaterThanOrEqual(35.5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await lookShot(page, "phone-first-screen");
  });

  test("with an empty balance there is no Max or Half", async ({ page }) => {
    await mockAll(page, "0");
    await open(page);
    await expect(page.getByTestId("wallet-balance")).toBeVisible();
    await expect(page.getByTestId("max-btn")).toHaveCount(0);
    await expect(page.getByTestId("half-btn")).toHaveCount(0);
    await lookShot(page, "empty-balance");
  });

  test("a long amount shrinks to stay whole in its box", async ({ page }) => {
    await mockAll(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, false);
    await pickMarket(page, "tROME-SOL");
    await page.getByTestId("swap-input").fill("123456.7890123");
    await quoted(page);
    for (const id of ["swap-input", "swap-output"]) {
      const m = await page.getByTestId(id).evaluate((el) => ({ sw: (el as HTMLInputElement).scrollWidth, cw: (el as HTMLInputElement).clientWidth, fs: getComputedStyle(el).fontSize, v: (el as HTMLInputElement).value }));
      expect(m.sw, `${id} ${JSON.stringify(m)}`).toBeLessThanOrEqual(m.cw + 1);
    }
    await lookShot(page, "long-amount");
  });
});

test.describe("Limit and DCA", () => {
  test("the header does not state a second direction, and the flip keeps the order's size", async ({ page }) => {
    await mockAll(page);
    await open(page, false);
    await page.getByTestId("order-tab-limit").click();
    await expect(page.getByText("Limit price", { exact: true })).toBeVisible();
    await expect(page.getByTestId("orders-form")).not.toContainText("SOL/USDC");
    await page.getByTestId("orders-amount").fill("1");
    await expect(page.getByTestId("orders-price")).toHaveValue(/^0\.011/);
    await lookShot(page, "flip-order-before");
    await page.getByTestId("orders-flip").click();
    // 1 USDC at 0.0111 SOL becomes ~0.0111 SOL sold (the same order), not 1 SOL.
    await expect(page.getByTestId("orders-token-src")).toContainText("SOL");
    expect(Number(await page.getByTestId("orders-amount").inputValue())).toBeCloseTo(0.01111, 3);
    await lookShot(page, "flip-order");
    await page.getByTestId("order-tab-dca").click();
    await expect(page.getByText("Min price", { exact: true })).toBeVisible();
  });

  test("a price far from the market is coloured and says what happens, above and below", async ({ page }) => {
    await mockAll(page);
    await open(page, false);
    await page.getByTestId("order-tab-limit").click();
    await page.getByTestId("orders-amount").fill("1");
    await page.getByTestId("orders-price").fill("0.0000001");
    const w = page.getByTestId("orders-vs-market-warning");
    await expect(w).toContainText("Your price is far below the market, so it gives no protection");
    await expect(w).toHaveAttribute("data-level", "bad");
    await lookShot(page, "far-price");
    await page.getByTestId("orders-price").fill("1");
    await expect(w).toContainText("Fills only if the price rises 8,");
    await expect(w).toContainText("within 7 days");
    await page.getByTestId("orders-price").fill("0.0113");
    await expect(w).toHaveCount(0); // 1.7% from the market: nothing to say
  });

  test("the DCA schedule stays inside the card on a phone, the price header is one line, the sell label does not break", async ({ page }) => {
    await mockAll(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page);
    await page.getByTestId("order-tab-dca").click();
    await expect(page.getByTestId("orders-tranches")).toBeVisible();
    expect((await page.getByTestId("orders-tranches").boundingBox())!.width).toBeGreaterThan(40);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const card = (await page.getByTestId("orders-form").boundingBox())!;
    const day = (await page.getByTestId("orders-unit-day").boundingBox())!;
    expect(day.x + day.width).toBeLessThanOrEqual(card.x + card.width);
    await page.getByTestId("orders-amount").fill("10");
    const use = page.getByTestId("orders-use-market");
    await expect(use).toBeVisible();
    expect((await use.boundingBox())!.height).toBeLessThan(24); // one line
    await lookShot(page, "dca-phone-schedule");
  });
});

test.describe("A Solana wallet (nothing is signed)", () => {
  test("flip, rate, settings without a priority fee, and the review names the Solana wallet; the Swap button is on the first phone screen", async ({ page }) => {
    await mockAll(page);
    await injectSolWallet(page, Keypair.generate());
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.getByTestId("swap-panel")).toBeVisible();
    await connectWallet(page, "solana");
    await page.getByTestId("swap-input").fill("10");
    await quoted(page);
    await page.getByTestId("flip-btn").click();
    await expect(page.getByTestId("swap-output")).toHaveValue("10");
    await expect(page.getByTestId("token-in")).toContainText("SOL");
    await quoted(page);
    await page.getByTestId("swap-settings-toggle").click();
    await expect(page.getByTestId("swap-settings-popover")).toBeVisible();
    await expect(page.getByTestId("priority-fee")).toHaveCount(0); // the Solana lane prices its own priority fee
    await lookShot(page, "settings-chip-sol");
    await page.keyboard.press("Escape");
    const btn = (await page.getByTestId("swap-btn").boundingBox())!;
    expect(btn.y + btn.height).toBeLessThanOrEqual(844);
    await expect(page.getByTestId("swap-btn")).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId("swap-btn").click();
    await expect(page.getByTestId("review-wallet")).toContainText("Solana wallet");
    await lookShot(page, "dollar-line-sol");
    await page.getByTestId("cancel-swap-btn").click();
  });
});

test.describe("Plain words", () => {
  test("the old-wallet error has no technical names", async () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "lib", "solWallet.ts"), "utf8");
    const messages = src.split("\n").filter((l) => l.includes("throw new Error(")).join("\n");
    expect(messages).not.toMatch(/SIMD-0385|Wallet Standard|Nothing moved/); // the screens add "Nothing moved." themselves
    expect(src).toContain("Your wallet is too old to sign this transaction");
  });

  test("on the Market card an old Solana wallet gets the plain error, with 'Nothing moved.' said once", async ({ page }) => {
    await mockAll(page);
    await injectSolWallet(page, Keypair.generate(), { standard: false });
    await page.goto("/");
    await expect(page.getByTestId("swap-panel")).toBeVisible();
    await connectWallet(page, "solana");
    await page.getByTestId("swap-input").fill("10");
    await quoted(page);
    await expect(page.getByTestId("swap-btn")).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId("swap-btn").click();
    await page.getByTestId("confirm-swap-btn").click();
    await expect(page.getByTestId("swap-status")).toContainText("Update the wallet extension");
    // The whole card: the status box and the journey strip together say it once.
    const text = await page.getByTestId("swap-panel").innerText();
    expect(text.match(/Nothing moved/g)?.length, text).toBe(1);
    await lookShot(page, "old-wallet-error");
  });
});
