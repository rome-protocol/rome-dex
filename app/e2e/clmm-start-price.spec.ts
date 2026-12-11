/**
 * clmm-start-price.spec.ts: an EMPTY concentrated pool whose pair has no market price. The depositor sets the starting price; the pool's own price is only a reference.
 *   - the Starting price box, its "?" note and the reference chip; Open stays off until a valid price is entered (positive, inside the pool's providable range)
 *   - the Solana send carries SetPrice with the ENTERED price (not the pool's) as the first program instruction, before Open and Increase
 *   - a priced pair keeps the off-market guard and shows no such box; a pool with liquidity shows none either
 * The stub serves no empty pool, so /api/clmm is answered with the first pool's position_liquidity at 0. Stub server and mock wallet; nothing leaves the machine.
 * Screenshots (light and dark, 1440 and 390 wide) go to $CLMM_START_SHOTS, or app/e2e-shots in CI (uploaded as a CI artifact by the e2e job).
 */
import { type Page } from "@playwright/test";
import path from "node:path";
import { test, expect } from "./fixtures";
import { Keypair } from "@solana/web3.js";
import { getBase58Decoder, getTransactionDecoder, getCompiledTransactionMessageDecoder } from "@solana/kit";
import { connectWallet, noOraclePrices } from "./helpers";
import { injectSolWallet } from "./testWallets";
import { getSqrtPriceAtTick, priceToTick } from "../lib/clmm-quote";

const SHOTS = process.env.CLMM_START_SHOTS ?? (process.env.CI ? path.resolve(__dirname, "..", "e2e-shots") : "");

interface Cfg { pool: string; decimals0: number; decimals1: number; symbol0: string; symbol1: string; tickSpacing: number; tickArrays: Record<string, string> }
let pool0!: Cfg;
let program = "";
test.beforeAll(async ({ request }) => {
  const chains = (await (await request.get("/api/chains", { maxRetries: 3 })).json()) as { chainId: string; clmm: { program: string; pools: Cfg[] } }[];
  const c = chains.find((x) => x.chainId === "200010")!;
  pool0 = c.clmm.pools[0];
  program = c.clmm.program;
});
test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: "ignoreErrors" }); });

/** The site's snapshot with the first pool empty: no position holds liquidity in it. */
async function emptyPool(page: Page, at?: number) {
  await page.route((u) => u.pathname === "/api/clmm", async (route) => {
    const res = await route.fetch({ maxRetries: 3 });
    const body = (await res.json()) as { pools: { pool: string; state: { positionLiquidity: string; liquidity: string; currentTick: number; sqrtPrice: string } | null }[] };
    for (const p of body.pools) if (p.pool === pool0.pool && p.state) {
      p.state.positionLiquidity = "0";
      p.state.liquidity = "0"; // nothing in range either: the pool card's "Liquidity at this price" reads it
      // someone moved the empty pool to a tick: its price is anywhere
      if (at != null) { p.state.currentTick = at; p.state.sqrtPrice = getSqrtPriceAtTick(at).toString(); }
    }
    await route.fulfill({ response: res, json: body });
  });
}
/** A tick no price-range account of the pool holds: the first array past the last one (or before the first). */
function tickWithoutArray(): number {
  const span = 88 * pool0.tickSpacing;
  const starts = Object.keys(pool0.tickArrays).map(Number).sort((a, b) => a - b);
  const up = starts[starts.length - 1] + span + 10 * pool0.tickSpacing;
  return up < 400_000 ? up : starts[0] - span + 10 * pool0.tickSpacing;
}

interface Sent { txs: string[]; landed: boolean }
/** The wallet's reads and the send path: every transaction the page sends is kept, and lands. */
async function mockWallet(page: Page, st: Sent) {
  await page.route((u) => u.pathname === "/rpc", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { id: number; method: string; params: unknown[] };
    const ok = (result: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result }) });
    switch (body.method) {
      case "getBalance": return ok({ context: { slot: 1 }, value: 5_000_000_000 });
      case "getTokenAccountBalance": return ok({ context: { slot: 1 }, value: { amount: "100000000000000", decimals: 9, uiAmount: 100000, uiAmountString: "100000" } });
      case "getLatestBlockhash": return ok({ context: { slot: 1 }, value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1_000 } });
      case "simulateTransaction": return ok({ context: { slot: 1 }, value: { err: null, unitsConsumed: 30_000, logs: [] } });
      case "getRecentPrioritizationFees": return ok([]);
      case "getBlockHeight": return ok(900);
      case "sendTransaction": {
        const b64 = (body.params as string[])[0];
        st.txs.push(b64); st.landed = true;
        const bytes = Buffer.from(b64, "base64");
        return ok(getBase58Decoder().decode(bytes.subarray(bytes.length - 64)));
      }
      case "getSignatureStatuses": return ok({ context: { slot: 1 }, value: [st.landed ? { slot: 2, confirmations: null, err: null, confirmationStatus: "confirmed" } : null] });
      default: return route.fallback();
    }
  });
}

async function shots(page: Page, name: string) {
  if (!SHOTS) return;
  await page.addStyleTag({ content: "*{animation:none!important;transition:none!important}" });
  for (const look of ["light", "dark"] as const) {
    await page.evaluate((v) => {
      const root = document.documentElement;
      root.setAttribute("data-rome-theme", v); root.setAttribute("data-theme", v); root.classList.toggle("dark", v === "dark"); root.style.colorScheme = v;
    }, look);
    for (const [w, h] of [[1440, 900], [390, 844]] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(250);
      await page.screenshot({ path: path.join(SHOTS, `${name}-${look}-${w}.png`), fullPage: true });
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

async function openScreen(page: Page, st: Sent) {
  await injectSolWallet(page, Keypair.generate());
  await mockWallet(page, st);
  await page.goto("/clmm");
  await connectWallet(page, "solana");
}

test.describe("CLMM starting price of an empty pool with no market price", () => {
  test("the depositor sets the price: Open waits for a valid one, and the send carries SetPrice with it", async ({ page }) => {
    await noOraclePrices(page);
    await emptyPool(page);
    const st: Sent = { txs: [], landed: false };
    await openScreen(page, st);

    const start = page.getByTestId("clmm-start");
    const btn = page.getByTestId("clmm-open-btn");
    await expect(start).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("clmm-start-price")).toHaveValue(""); // the pool's price is a reference, never the box's value
    await expect(btn).toBeDisabled();
    await expect(btn).toHaveText("Set a starting price");
    await expect(page.getByTestId("clmm-start-ref")).toHaveText(/^[\d,.]+$/);

    // the "?" note: short, opens and closes
    await expect(page.getByTestId("clmm-start-help")).toHaveCount(0);
    await page.getByTestId("clmm-start-help-toggle").click();
    await expect(page.getByTestId("clmm-start-help")).toContainText("can be set by anyone");
    await expect(page.getByTestId("clmm-start-help")).toContainText("before your deposit");
    await shots(page, "start-price-help");
    await page.getByTestId("clmm-start-help-toggle").click();
    await expect(page.getByTestId("clmm-start-help")).toHaveCount(0);
    // the pool card: an empty pool with no market price shows its price as a reference, and no liquidity at it
    await expect(page.getByTestId("clmm-price-label")).toHaveText("Pool price (no deposits yet)");
    await expect(page.getByTestId("clmm-active")).toHaveText("None");
    await shots(page, "start-price-empty");

    // inline validation: zero, and a price outside the pool's range; Open stays off
    await page.getByTestId("clmm-start-price").fill("0");
    await expect(page.getByTestId("clmm-start-invalid")).toHaveText("Enter a price above 0.");
    await expect(btn).toBeDisabled();
    await page.getByTestId("clmm-start-price").fill("99999999");
    await expect(page.getByTestId("clmm-start-invalid")).toContainText("Outside this pool's range");
    await expect(btn).toBeDisabled();
    await shots(page, "start-price-invalid");
    await page.getByTestId("clmm-start-price").fill("");
    await expect(page.getByTestId("clmm-start-invalid")).toHaveCount(0);

    // a price that is not the pool's: 5% above the reference
    const ref = parseFloat((await page.getByTestId("clmm-start-ref").innerText()).replace(/,/g, ""));
    const typed = (ref * 1.05).toFixed(4);
    await page.getByTestId("clmm-start-price").fill(typed);
    await expect(page.getByTestId("clmm-start-invalid")).toHaveCount(0);
    await expect(btn).toHaveText("Enter an amount", { timeout: 20_000 }); // the band follows the entered price; no amount yet
    await page.getByTestId("clmm-amount").fill("0.01");
    await expect(page.getByTestId("clmm-preview")).toBeVisible({ timeout: 20_000 });
    await expect(btn).toBeEnabled({ timeout: 15_000 });
    await expect(btn).toHaveText("Open position");
    await shots(page, "start-price-entered");

    expect(st.txs).toEqual([]);
    await btn.click();
    const confirm = page.getByTestId("clmm-confirm");
    if (await confirm.waitFor({ state: "visible", timeout: 1500 }).then(() => true, () => false)) await confirm.click();
    await expect.poll(() => st.txs.length, { timeout: 30_000 }).toBe(1);

    const tx = getTransactionDecoder().decode(Buffer.from(st.txs[0], "base64"));
    const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes) as unknown as { staticAccounts: string[]; instructionHeaders: { programAccountIndex: number }[]; instructionPayloads: { instructionAccountIndices: number[]; instructionData: Uint8Array }[] };
    const ixs = msg.instructionPayloads.map((p, i) => ({ prog: msg.staticAccounts[msg.instructionHeaders[i].programAccountIndex], data: Buffer.from(p.instructionData), keys: p.instructionAccountIndices.map((x) => msg.staticAccounts[x]) }));
    const clmm = ixs.filter((x) => x.prog === program);
    expect(clmm.length).toBeGreaterThanOrEqual(2);
    const set = clmm[0];
    expect(set.data[0]).toBe(8); // SetPrice first: before Open and Increase
    expect(set.keys[0]).toBe(pool0.pool);
    const sent = set.data.readBigUInt64LE(1) | (set.data.readBigUInt64LE(9) << 64n);
    const entered = getSqrtPriceAtTick(priceToTick(parseFloat(typed), 1, pool0.decimals0, pool0.decimals1));
    expect(sent).toBe(entered);
    expect(clmm.slice(1).every((x) => x.data[0] !== 8)).toBe(true); // once
  });

  test("the reference chip puts the pool's price in the box", async ({ page }) => {
    await noOraclePrices(page);
    await emptyPool(page);
    await openScreen(page, { txs: [], landed: false });
    await expect(page.getByTestId("clmm-start")).toBeVisible({ timeout: 30_000 });
    const ref = await page.getByTestId("clmm-start-ref").innerText();
    await page.getByTestId("clmm-start-ref").click();
    const v = parseFloat(await page.getByTestId("clmm-start-price").inputValue());
    expect(Math.abs(v / parseFloat(ref.replace(/,/g, "")) - 1)).toBeLessThan(0.001);
    await expect(page.getByTestId("clmm-start-invalid")).toHaveCount(0);
  });

  test("a priced pair keeps today's screen: no starting price box, the off-market guard decides", async ({ page }) => {
    await emptyPool(page); // the stub's own prices stay: SOL and USDC are priced
    await openScreen(page, { txs: [], landed: false });
    await expect(page.getByTestId("clmm-open-btn")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("clmm-open-btn")).not.toHaveText("Reading prices…", { timeout: 20_000 });
    await expect(page.getByTestId("clmm-start")).toHaveCount(0);
    await expect(page.getByTestId("clmm-price-label")).toHaveText("Current price"); // a priced pair keeps it even when empty
  });

  test("a pool with liquidity is unchanged even with no market price", async ({ page }) => {
    await noOraclePrices(page);
    await openScreen(page, { txs: [], landed: false });
    await expect(page.getByTestId("clmm-open-btn")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("clmm-open-btn")).not.toHaveText("Reading prices…", { timeout: 20_000 });
    await expect(page.getByTestId("clmm-start")).toHaveCount(0);
    await expect(page.getByTestId("clmm-open-btn")).not.toHaveText("Set a starting price");
    await expect(page.getByTestId("clmm-price-label")).toHaveText("Current price");
    await expect(page.getByTestId("clmm-active")).toHaveText("Yes");
  });

  test("an empty pool moved to a tick with no price-range account still shows the starting price box, never the create-range gate", async ({ page }) => {
    await noOraclePrices(page);
    await emptyPool(page, tickWithoutArray());
    await openScreen(page, { txs: [], landed: false });
    await expect(page.getByTestId("clmm-start")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("clmm-prepare")).toHaveCount(0);
    await expect(page.getByTestId("clmm-open-btn")).toHaveText("Set a starting price");
    await expect(page.getByTestId("clmm-open-btn")).toBeDisabled();
    // the reference chip is that far-off price: it has no range, so using it is refused inline
    await page.getByTestId("clmm-start-ref").click();
    await expect(page.getByTestId("clmm-start-invalid")).toBeVisible();
    await expect(page.getByTestId("clmm-prepare")).toHaveCount(0);
    await expect(page.getByTestId("clmm-open-btn")).toBeDisabled();
    await shots(page, "start-price-moved-pool");
  });

  test("a band typed or chosen before the starting price stays as it was", async ({ page }) => {
    await noOraclePrices(page);
    await emptyPool(page);
    await openScreen(page, { txs: [], landed: false });
    await expect(page.getByTestId("clmm-start")).toBeVisible({ timeout: 30_000 });
    const ref = parseFloat((await page.getByTestId("clmm-start-ref").innerText()).replace(/,/g, ""));
    // typed Min and Max (the box writes a price back as the band edge it snaps to: within one tick spacing, under 1%)
    const lo = (ref * 0.5).toFixed(4), hi = (ref * 2).toFixed(4);
    await page.getByTestId("clmm-lower").fill(lo);
    await page.getByTestId("clmm-upper").fill(hi);
    await page.getByTestId("clmm-start-price").fill(ref.toFixed(4));
    await expect(page.getByTestId("clmm-start-invalid")).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(Math.abs(parseFloat(await page.getByTestId("clmm-lower").inputValue()) / parseFloat(lo) - 1)).toBeLessThan(0.01);
    expect(Math.abs(parseFloat(await page.getByTestId("clmm-upper").inputValue()) / parseFloat(hi) - 1)).toBeLessThan(0.01);
    // a chip pressed before any price is recorded and applied once a price is entered
    await page.getByTestId("clmm-start-price").fill("");
    await page.getByTestId("clmm-lower").fill("");
    await page.getByTestId("clmm-upper").fill("");
    await page.getByTestId("clmm-preset-±5%").click();
    await expect(page.getByTestId("clmm-preset-±5%")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("clmm-start-price").fill(ref.toFixed(4));
    await expect(page.getByTestId("clmm-lower")).not.toHaveValue("", { timeout: 10_000 });
    expect(Math.abs(parseFloat(await page.getByTestId("clmm-lower").inputValue()) / (ref * 0.95) - 1)).toBeLessThan(0.01);
    expect(Math.abs(parseFloat(await page.getByTestId("clmm-upper").inputValue()) / (ref * 1.05) - 1)).toBeLessThan(0.01);
  });
});
