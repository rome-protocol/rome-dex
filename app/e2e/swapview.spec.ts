/**
 * swapview.spec.ts — what the swap card SAYS about a quote.
 *   - exact-out price impact is the real figure (not 3,340% or "<0.01%"), on the card and in the Confirm window
 *   - the fee line shows a small fee at the token's full precision, never "0"
 *   - the button and a note say why there is no price (no pool holds that much, the read failed, the read timed out)
 *     and a failed read has a "Try again"
 *   - an amount of 0 or "." says so instead of "Fetching quote…"
 *   - the amount boxes refuse more decimals than the token has and a second dot
 * /api/tiers and the Solana RPC (/rpc) are answered by this file. Screenshots go to $SWAPVIEW_SHOTS when it is set.
 */
import { type Page, type APIRequestContext } from "@playwright/test";
import { test, expect } from "./fixtures";
import { Keypair, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { connectWallet, lookShot } from "./helpers";
import { injectSolWallet } from "./testWallets";

const SHOTS = process.env.SWAPVIEW_SHOTS;

async function usdcMint(request: APIRequestContext): Promise<PublicKey> {
  const chains = (await (await request.get("/api/chains", { maxRetries: 3 })).json()) as { chainId: string; dex: { tiers: { pairId: string; mintA: string }[] } }[];
  const c = chains.find((x) => x.chainId === "200010")!;
  return new PublicKey(c.dex.tiers.find((x) => x.pairId === "USDC-SOL")!.mintA);
}

interface Mock {
  /** raw lamports per raw micro-USDC at the pool's own rate (AtoB); the reverse direction uses 1/spot */
  spot: number;
  /** the rate the trade really gets, as a multiple of spot's output (1 = no impact) */
  worse: number;
  calls: number;
  /** ms each answer is held back */
  delay: number;
  /** the raw amountIn / amountOut of every read, in order */
  reads: string[];
  mode: "ok" | "fail" | "hang" | "nofill";
  /** tiers whose row has no figures (every other tier answers normally) */
  nofillTiers?: string[];
}
function mock(spot = 1000, worse = 1): Mock { return { spot, worse, calls: 0, delay: 0, reads: [], mode: "ok" }; }

async function mockTiers(page: Page, m: Mock) {
  await page.route((url) => url.pathname === "/api/tiers", async (route) => {
    m.calls += 1;
    m.reads.push(new URL(route.request().url()).searchParams.get("amountIn") ?? new URL(route.request().url()).searchParams.get("amountOut") ?? "");
    if (m.delay) await new Promise((r) => setTimeout(r, m.delay));
    if (m.mode === "fail") return route.fulfill({ status: 503, json: { error: "no snapshot yet" } });
    if (m.mode === "hang") await new Promise((r) => setTimeout(r, 14_000));
    const u = new URL(route.request().url());
    const dir = u.searchParams.get("dir") ?? "AtoB";
    const inRaw = u.searchParams.get("amountIn"), outRaw = u.searchParams.get("amountOut");
    const spot = dir === "AtoB" ? m.spot : 1 / m.spot;
    const exactIn = inRaw != null;
    const rate = spot * m.worse; // raw out per raw in the trade really gets
    const amountIn = exactIn ? BigInt(inRaw!) : BigInt(Math.ceil(Number(outRaw!) / rate));
    const amountOut = exactIn ? BigInt(Math.floor(Number(inRaw!) * rate)) : BigInt(outRaw!);
    const nofill = m.mode === "nofill" && !exactIn;
    const row = (tier: string, bps: number, best: boolean) => {
      const none = nofill || (!exactIn && (m.nofillTiers ?? []).includes(tier));
      return {
        tier, bps, swapState: "x", spotPrice: spot,
        amountIn: none ? null : amountIn.toString(), amountOut: none ? null : amountOut.toString(),
        feePaid: none ? null : ((amountIn * BigInt(bps)) / 10_000n).toString(), isBest: best && !nofill,
      };
    };
    await route.fulfill({
      json: { pairId: "USDC-SOL", dir, mode: exactIn ? "exactIn" : "exactOut", bestTier: nofill ? null : "0.30%", tiers: [row("0.05%", 5, false), row("0.30%", 30, true), row("1.00%", 100, false)], decimalsA: 6, decimalsB: 9 },
    });
  });
}

async function mockSolRpc(page: Page, usdcAta: string) {
  await page.route((url) => url.pathname === "/rpc", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { id: number; method: string; params: unknown[] };
    const ok = (result: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result }) });
    switch (body.method) {
      case "getBalance": return ok({ context: { slot: 1 }, value: 5_000_000_000 });
      case "getTokenAccountBalance":
        if (String(body.params[0]) === usdcAta) return ok({ context: { slot: 1 }, value: { amount: "1000000000000", decimals: 6, uiAmount: 0, uiAmountString: "0" } });
        return route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32602, message: "Invalid param: could not find account" } }) });
      default: return ok(null);
    }
  });
}

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.setViewportSize({ width: 520, height: 1500 });
  await page.addStyleTag({ content: ".top { position: static !important; }" });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByTestId("swap-panel").screenshot({ path: `${SHOTS}/${name}.png` });
}

test.describe("Swap card: honest numbers and labels (Solana wallet)", () => {
  test.setTimeout(90_000);
  let m: Mock;

  test.beforeEach(async ({ page, request }) => {
    const usdc = await usdcMint(request);
    const kp = Keypair.generate();
    m = mock();
    await injectSolWallet(page, kp);
    await mockTiers(page, m);
    await mockSolRpc(page, getAssociatedTokenAddressSync(usdc, kp.publicKey, true).toBase58());
    await page.goto("/");
    await expect(page.getByTestId("swap-panel")).toBeVisible();
    await connectWallet(page, "solana");
  });

  test("exact-out impact is the real figure, on the card and in the Confirm window", async ({ page }) => {
    m.spot = 1000; m.worse = 0.8; // the trade gets 20% less than the pool's own rate
    await page.getByTestId("swap-output").fill("1");
    await expect(page.getByTestId("price-impact")).toHaveText("20.000%");
    await shot(page, "impact-exact-out-card");
    await page.getByTestId("swap-btn").click();
    await expect(page.getByTestId("confirm-modal")).toContainText("20.000%");
    await shot(page, "impact-exact-out-confirm");
  });

  test("exact-out the other way (pay SOL, receive USDC) is the real figure too", async ({ page }) => {
    m.spot = 1000; m.worse = 0.9;
    await page.getByTestId("flip-btn").click();
    await page.getByTestId("swap-output").fill("1");
    await expect(page.getByTestId("price-impact")).toHaveText("10.000%");
  });

  test("a trade at the pool's own rate shows <0.01%", async ({ page }) => {
    await page.getByTestId("swap-input").fill("1");
    await expect(page.getByTestId("price-impact")).toHaveText("<0.01%");
  });

  test("a small fee shows at the token's full precision, not 0", async ({ page }) => {
    await page.getByTestId("flip-btn").click(); // pay SOL (9 decimals)
    await page.getByTestId("swap-input").fill("0.000001"); // 1000 lamports; fee 0.30% = 3 lamports
    await expect(page.getByTestId("fee-paid")).toHaveText("0.000000003 SOL");
    await shot(page, "fee-small");
    await page.getByTestId("swap-btn").click();
    await expect(page.getByTestId("confirm-modal")).toContainText("0.000000003 SOL");
  });

  test("a bigger fee has no trailing zeros", async ({ page }) => {
    await page.getByTestId("swap-input").fill("1000"); // 1000 USDC; fee 0.30% = 3 USDC
    await expect(page.getByTestId("fee-paid")).toHaveText("3 USDC");
  });

  test("exact-out bigger than every pool says so", async ({ page }) => {
    m.mode = "nofill";
    await page.getByTestId("swap-output").fill("999999");
    await expect(page.getByTestId("quote-note")).toHaveText("No pool holds that much SOL.");
    await expect(page.getByTestId("swap-btn")).toHaveText("No pool can fill this");
    await expect(page.getByTestId("quote-retry")).toHaveCount(0);
    await shot(page, "label-nofill");
    // A smaller amount ends the old answer at once: "Fetching quote…", no stale note.
    m.mode = "ok"; m.delay = 600;
    await page.getByTestId("swap-output").fill("1");
    await expect(page.getByTestId("quote-note")).toHaveCount(0);
    await expect(page.getByTestId("swap-btn")).toHaveText("Fetching quote…");
    await expect(page.getByTestId("quote-breakdown")).toBeVisible();
  });

  test("a picked fee tier that cannot fill says 'This pool' and clears the old figure", async ({ page }) => {
    m.nofillTiers = ["0.05%"];
    await page.getByTestId("swap-output").fill("1");
    await expect(page.getByTestId("swap-input")).not.toHaveValue("");
    await page.getByTestId("tier-option-0.05%").click();
    await expect(page.getByTestId("quote-note")).toHaveText("The 0.05% pool can't fill this amount.");
    await expect(page.getByTestId("swap-btn")).toHaveText("This pool can't fill this");
    await expect(page.getByTestId("swap-input")).toHaveValue("");
    await shot(page, "label-nofill-tier");
  });

  test("an old amount's late answer does not fill the boxes or stop the new amount's read", async ({ page }) => {
    m.delay = 400;
    const input = page.getByTestId("swap-input");
    await input.click();
    await input.pressSequentially("1");
    await page.waitForTimeout(450); // the read for 1 is in flight (350 ms wait + 100 ms)
    await input.pressSequentially("2");
    await expect.poll(() => m.reads.includes("12000000"), { timeout: 8_000 }).toBe(true);
    await expect(page.getByTestId("swap-input")).toHaveValue("12");
    await expect(page.getByTestId("swap-output")).toHaveValue("12"); // 12 USDC at the mock's 1000 lamports per micro-USDC = 12 SOL (the late answer for 1 USDC would show 1)
  });

  test("a failed read says so and Try again reads again", async ({ page }) => {
    m.mode = "fail";
    await page.getByTestId("swap-input").fill("1");
    await expect(page.getByTestId("quote-note")).toContainText("Couldn't get a price.");
    await expect(page.getByTestId("swap-btn")).toHaveText("No price yet");
    await shot(page, "label-failed");
    m.mode = "ok";
    await page.getByTestId("quote-retry").click();
    await expect(page.getByTestId("quote-breakdown")).toBeVisible();
    await expect(page.getByTestId("quote-note")).toHaveCount(0);
    await expect(page.getByTestId("swap-btn")).toHaveText("Swap USDC → SOL");
  });

  test("a read that does not answer says it took too long", async ({ page }) => {
    m.mode = "hang";
    await page.getByTestId("swap-input").fill("1");
    await expect(page.getByTestId("swap-btn")).toHaveText("Fetching quote…");
    await expect(page.getByTestId("quote-note")).toContainText("The price took too long.", { timeout: 25_000 });
    await expect(page.getByTestId("quote-retry")).toBeVisible();
    await shot(page, "label-timeout");
  });

  test("0, a lone dot and 0.000000 ask for an amount, with no read", async ({ page }) => {
    const btn = page.getByTestId("swap-btn");
    await page.getByTestId("swap-input").fill("0");
    await expect(btn).toHaveText("Enter an amount above 0");
    await page.getByTestId("swap-input").fill(".");
    await expect(btn).toHaveText("Enter an amount above 0");
    await page.getByTestId("swap-input").fill("0.000000"); // USDC has 6 decimals
    await expect(btn).toHaveText("Enter an amount above 0");
    await page.waitForTimeout(700);
    expect(m.calls).toBe(0);
    await shot(page, "label-zero");
  });

  test("the boxes refuse more decimals than the token has and a second dot", async ({ page }) => {
    const input = page.getByTestId("swap-input");
    await input.click();
    await input.pressSequentially("1.1234567"); // USDC: 6 decimals, the 7th is refused
    await expect(input).toHaveValue("1.123456");
    await input.fill("1.2.3"); // pasted: refused, the box keeps what it had
    await expect(input).toHaveValue("1.123456");
    await page.getByTestId("flip-btn").click(); // SOL: 9 decimals
    await input.pressSequentially("0.1234567891");
    await expect(input).toHaveValue("0.123456789");
    const out = page.getByTestId("swap-output");
    await out.fill("");
    await out.pressSequentially("2.0000001"); // receive box is USDC: 6 decimals
    await expect(out).toHaveValue("2.000000");
    await shot(page, "input-refused");
  });
});

// ---- what a big loss says, a quote that is stale, a dust amount ---------------------------------
async function mockPrices(page: Page, prices: Record<string, number> = { SOL: 1, USDC: 1 }) {
  await page.route((url) => url.pathname === "/api/price", (route) => {
    const out: Record<string, unknown> = {};
    for (const [sym, price] of Object.entries(prices)) out[sym] = { price, decimals: 8, updatedAt: Math.floor(Date.now() / 1000), stale: false, source: "pyth" };
    return route.fulfill({ json: { prices: out } });
  });
}

test.describe("Swap card: a big loss, a stale quote and a dust amount", () => {
  test.setTimeout(90_000);
  let m: Mock;

  test.beforeEach(async ({ page, request }) => {
    const usdc = await usdcMint(request);
    const kp = Keypair.generate();
    m = mock();
    await injectSolWallet(page, kp);
    await mockTiers(page, m);
    await mockPrices(page);
    await mockSolRpc(page, getAssociatedTokenAddressSync(usdc, kp.publicKey, true).toBase58());
    await page.goto("/");
    await expect(page.getByTestId("swap-panel")).toBeVisible();
    await connectWallet(page, "solana");
  });

  test("a trade that loses half says so, shows the loss next to the dollar value, and needs a tick in the review", async ({ page }) => {
    m.spot = 1000; m.worse = 0.5; // 1 USDC buys 0.5 SOL at $1 each: half the value is lost
    await page.getByTestId("swap-input").fill("1");
    await expect(page.getByTestId("loss-pct")).toHaveText("(-50%)");
    await expect(page.getByTestId("loss-warning")).toHaveText("You get about $0.50 less than you pay");
    const btn = page.getByTestId("swap-btn");
    await expect(btn).toHaveText("Swap anyway");
    await shot(page, "loss-card");
    await lookShot(page, "big-loss-card");
    await btn.click();
    await expect(page.getByTestId("loss-warning-review")).toContainText("You get about $0.50 less than you pay");
    const confirm = page.getByTestId("confirm-swap-btn");
    await expect(confirm).toBeDisabled();
    await page.getByTestId("loss-ack").check();
    await expect(confirm).toBeEnabled();
    await shot(page, "loss-review");
    await lookShot(page, "big-loss-review");
  });

  test("a 6% loss warns and reads 'Swap anyway', with no tick in the review", async ({ page }) => {
    m.spot = 1000; m.worse = 0.94;
    await page.getByTestId("swap-input").fill("1");
    await expect(page.getByTestId("swap-btn")).toHaveText("Swap anyway");
    await page.getByTestId("swap-btn").click();
    await expect(page.getByTestId("confirm-swap-btn")).toBeEnabled();
    await expect(page.getByTestId("loss-ack")).toHaveCount(0);
  });

  test("a trade at the pool's rate has no warning and the normal button", async ({ page }) => {
    await page.getByTestId("swap-input").fill("1");
    await expect(page.getByTestId("swap-btn")).toHaveText("Swap USDC → SOL");
    await expect(page.getByTestId("loss-warning")).toHaveCount(0);
  });

  test("an amount that pays out nothing says 'Amount too small' and cannot be swapped", async ({ page }) => {
    m.spot = 0.0001; // 1 raw USDC buys less than 1 raw SOL
    await page.getByTestId("swap-input").fill("0.000001");
    await expect(page.getByTestId("swap-btn")).toHaveText("Amount too small");
    await expect(page.getByTestId("swap-btn")).toBeDisabled();
    await shot(page, "dust");
    await lookShot(page, "amount-too-small");
  });

  test("typing again while a quote is on screen holds the button until the new quote is in", async ({ page }) => {
    await page.getByTestId("swap-input").fill("0.1");
    await expect(page.getByTestId("swap-btn")).toHaveText("Swap USDC → SOL");
    m.delay = 1500;
    await page.getByTestId("swap-input").fill("0.15");
    await expect(page.getByTestId("swap-btn")).toHaveText("Fetching quote…");
    await expect(page.getByTestId("swap-btn")).toBeDisabled();
    await lookShot(page, "quote-hold");
    await expect(page.getByTestId("confirm-modal")).toHaveCount(0);
    await expect(page.getByTestId("swap-btn")).toHaveText("Swap USDC → SOL", { timeout: 10_000 });
    await page.getByTestId("swap-btn").click();
    await expect(page.getByTestId("confirm-modal")).toContainText("0.15 USDC");
  });
});

test("the swap box reads one comma as the decimal mark, never guesses grouping, refuses a minus sign", async ({ page }) => {
  await page.goto("/");
  const input = page.getByTestId("swap-input");
  await input.fill("0,5");
  await expect(input).toHaveValue("0.5");
  await input.fill("-5");
  await expect(input).toHaveValue("0.5");
  await input.fill("0,500");
  await expect(input).toHaveValue("0.500");   // never "0500" (a 1,000x misread)
  await input.fill("12,345");
  await expect(input).toHaveValue("12.345");
  await input.fill("1.000,50");               // a dot and a comma: ambiguous, refused, the box keeps its text
  await expect(input).toHaveValue("12.345");
  await input.fill("1,000,000");
  await expect(input).toHaveValue("12.345");
  await lookShot(page, "comma-swap");
});
