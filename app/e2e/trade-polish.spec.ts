/**
 * trade-polish.spec.ts — the "trade-polish" feature switch (lib/features.mjs). /api/env is mocked, so this runs against any server of
 * playwright.config.ts, with or without E2E_THEME. Everything the chain would say is answered here; nothing reaches a chain.
 *   1. Limit price chips +1%, +5%, +10% (above the market) beside the limit price
 *   2. Expiry choice 1d / 7d / 30d for Limit and DCA: the DCA "too long" check follows it, and the order carries it
 *   3. The Market / Limit / DCA tab and the slippage are remembered per chain in this browser (bad values and a blocked storage fall back)
 *   4. "Slippage X% · Change" beside a swap stopped by the price; Change opens the slippage settings
 *   5. One polite live region per card with the card's own words (swap result, quote note, order placed, order cancelled)
 *   off: none of the new controls render, nothing is written to storage, and an order carries today's 7 days.
 * TRADE_POLISH_SHOTS=<dir> also writes screenshots (Limit tab, stopped swap) at 1440 and 390, in Aurora (dark) and Cream (light).
 */
import { type Page, type APIRequestContext } from "@playwright/test";
import { test, expect } from "./fixtures";
import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import { Keypair, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { getBase58Decoder, getTransactionDecoder, getCompiledTransactionMessageDecoder } from "@solana/kit";
import { connectWallet, noOraclePrices, pickChain } from "./helpers";
import { injectSolWallet } from "./testWallets";
import { quoteOut } from "../keeper/orders.mjs";
import { hashWallet } from "../lib/features.mjs";

const SHOTS = process.env.TRADE_POLISH_SHOTS ?? "";
const SIG = "5j7s1Qb1x9rC6h2u3v4w5x6y7z8A9B1C2D3E4F5G6H7J8K9L1M2N3P4Q5R6S7T8U9V";
const ORDERS_PROGRAM = "ordWTztCBW7fpoq6eLHQBp2aeoB17CAbmAx6FjtfQ7C";
const DAY = 86400;

// ── the switch: /api/env is answered here ────────────────────────────────────────────────────────────────
const FEATURES = ["swap", "liquidity", "create-pool", "clmm", "farm", "orders"];
async function serve(page: Page, o: { polish?: boolean | { wallets: string[] }; orders?: boolean; theme?: "light" | "dark" } = {}) {
  const features: Record<string, string> = Object.fromEntries(FEATURES.map((n) => [n, n === "orders" && o.orders === false ? "off" : "on"]));
  features.theme = o.theme ? "on" : "off";
  features["trade-polish"] = o.polish === false ? "off" : typeof o.polish === "object" ? ({ wallets: await Promise.all(o.polish.wallets.map(hashWallet)) } as unknown as string) : "on";
  await page.route("**/api/env", (r) => r.fulfill({ json: { features } }));
  if (o.theme) {
    await page.addInitScript((t) => {
      try {
        window.localStorage.setItem("rome-dex-theme-on", "1");
        window.localStorage.setItem("rome-dex-theme", JSON.stringify({ state: { preference: t }, version: 0 }));
      } catch { /* none */ }
    }, o.theme);
  }
}

const stored = (page: Page, chain = "200010") => page.evaluate((k) => window.localStorage.getItem(k), `rome-dex:trade:v1:${chain}`);

// ── the chain's pools (chains.yaml) ──────────────────────────────────────────────────────────────────────
type TierCfg = { pairId: string; tier: string; swapState: string };
const cfg = yaml.load(fs.readFileSync(path.join(__dirname, "..", "chains.yaml"), "utf8")) as { chains: { chainId: string; dex: { tiers: TierCfg[] } }[] };
const tiersOf = (chainId: string, pairId = "USDC-SOL") => cfg.chains.find((c) => c.chainId === chainId)!.dex.tiers.filter((t) => t.pairId === pairId);
const POOL_030 = tiersOf("200010").find((t) => t.tier === "0.30%")!;

const RATE = { AtoB: { "0.05%": 0.0070, "0.30%": 0.0069, "1.00%": 0.0068 }, BtoA: { "0.05%": 146, "0.30%": 145, "1.00%": 144 } } as const;
const FEE_BPS: Record<string, bigint> = { "0.05%": 5n, "0.30%": 30n, "1.00%": 100n };
const RESERVES = { AtoB: { reserveIn: 10_000n * 10n ** 6n, reserveOut: 69n * 10n ** 9n }, BtoA: { reserveIn: 69n * 10n ** 9n, reserveOut: 10_000n * 10n ** 6n } };

/** /api/tiers for the Limit form: the market rate (raw reserveOut / reserveIn) of each tier, and an exact-in quote when amountIn is asked. */
async function mockOrderTiers(page: Page) {
  await page.route((url) => url.pathname === "/api/tiers", (route) => {
    const url = new URL(route.request().url());
    const dir = url.searchParams.get("dir") === "BtoA" ? "BtoA" : "AtoB";
    const chainId = url.searchParams.get("chain") ?? "200010";
    const amountIn = url.searchParams.get("amountIn");
    const [decSrc, decDst] = dir === "AtoB" ? [6, 9] : [9, 6];
    return route.fulfill({
      json: {
        pairId: url.searchParams.get("pairId"), dir,
        tiers: tiersOf(chainId, url.searchParams.get("pairId") ?? "USDC-SOL").map((t) => ({
          tier: t.tier, swapState: t.swapState, spotPrice: RATE[dir][t.tier as keyof (typeof RATE)["AtoB"]] * 10 ** (decDst - decSrc),
          amountOut: amountIn
            ? quoteOut({ amountIn: BigInt(amountIn), ...RESERVES[dir], fees: { tradeNum: FEE_BPS[t.tier], tradeDen: 10_000n, ownerNum: 0n, ownerDen: 10_000n } }).toString()
            : null,
        })),
      },
    });
  });
}

type Reply = (params: unknown[]) => unknown;
/** The site's /rpc, method-aware: a USDC balance of 1,000,000 for every token account, sends recorded in `sent`. */
async function mockRpc(page: Page, o: { handlers?: Record<string, Reply>; sendError?: string } = {}) {
  const sent: string[] = [];
  await page.route((url) => url.pathname === "/rpc", (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { id: number; method: string; params: unknown[] };
    const ok = (result: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result }) });
    const custom = o.handlers?.[body.method];
    if (custom) return ok(custom(body.params));
    switch (body.method) {
      case "getTokenAccountBalance": return ok({ context: { slot: 1 }, value: { amount: "1000000000000", decimals: 6, uiAmount: 0, uiAmountString: "0" } });
      case "getBalance": return ok({ context: { slot: 1 }, value: 10_000_000 });
      case "getAccountInfo": return ok({ context: { slot: 1 }, value: null });
      case "getMultipleAccounts": return ok({ context: { slot: 1 }, value: ((body.params[0] as unknown[]) ?? []).map(() => null) });
      case "getLatestBlockhash": return ok({ context: { slot: 1 }, value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1000 } });
      case "simulateTransaction": return ok({ context: { slot: 1 }, value: { err: null, unitsConsumed: 30000, logs: [] } });
      case "getRecentPrioritizationFees": return ok([]);
      case "getBlockHeight": return ok(900);
      case "sendTransaction":
        if (o.sendError) return route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32002, message: o.sendError } }) });
        sent.push((body.params as string[])[0]);
        return ok(SIG);
      case "getSignatureStatuses": return ok({ context: { slot: 1 }, value: [{ slot: 2, confirmations: null, err: null, confirmationStatus: "confirmed" }] });
      default: return route.fallback();
    }
  });
  return sent;
}

async function openLimit(page: Page, kind: "limit" | "dca" = "limit") {
  await page.goto("/");
  await page.getByTestId(`order-tab-${kind}`).click();
  await expect(page.getByTestId("orders-form")).toBeVisible();
  await expect(page.getByTestId("orders-tier-0.30%")).toBeVisible({ timeout: 30_000 }); // the chain's pairs are in (the first visit of a cold dev server compiles the page)
}

/** The Place instruction of a sent order transaction: its expiry (i64 at byte 43 of the data) and its amount. */
function placeOf(b64: string): { expiry: bigint; amount: bigint } {
  const msg = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(Buffer.from(b64, "base64")).messageBytes) as unknown as {
    staticAccounts: string[]; instructionHeaders: { programAccountIndex: number }[]; instructionPayloads: { instructionData: Uint8Array }[];
  };
  const i = msg.instructionHeaders.findIndex((h, k) => String(msg.staticAccounts[h.programAccountIndex]) === ORDERS_PROGRAM && msg.instructionPayloads[k].instructionData[0] === 0);
  expect(i, "the Place instruction").toBeGreaterThanOrEqual(0);
  const data = Buffer.from(msg.instructionPayloads[i].instructionData);
  return { amount: data.readBigUInt64LE(11), expiry: data.readBigInt64LE(43) };
}
const nowSecs = () => BigInt(Math.floor(Date.now() / 1000));

// ── 1. limit price chips ─────────────────────────────────────────────────────────────────────────────────
test.describe("Limit price chips", () => {
  test.beforeEach(async ({ page }) => { await mockOrderTiers(page); await serve(page); });

  test("+1%, +5%, +10% put the limit price that far ABOVE the market (it pays more); the comparison line and Use market keep working", async ({ page }) => {
    await openLimit(page);
    await expect(page.getByTestId("orders-price")).toHaveValue("0.0069");
    await expect(page.getByTestId("orders-price-chips").getByRole("button")).toHaveText(["+1%", "+5%", "+10%"]);
    await page.getByTestId("orders-amount").fill("100");
    await expect(page.getByTestId("orders-min-out")).toHaveText("0.69 SOL");
    await page.getByTestId("orders-chip-5").click();
    await expect(page.getByTestId("orders-price")).toHaveValue("0.007245");
    await expect(page.getByTestId("orders-min-out")).toHaveText("0.7245 SOL"); // more than the 0.69 at market
    await expect(page.getByTestId("orders-vs-market")).toHaveText("5.0% above market");
    await expect(page.getByTestId("orders-chip-5")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("orders-chip-1")).toHaveAttribute("aria-pressed", "false");
    await page.getByTestId("orders-chip-10").click();
    await expect(page.getByTestId("orders-price")).toHaveValue("0.00759");
    await expect(page.getByTestId("orders-vs-market")).toHaveText("10.0% above market");
    await page.getByTestId("orders-chip-1").click();
    await expect(page.getByTestId("orders-price")).toHaveValue("0.006969");
    await expect(page.getByTestId("orders-vs-market")).toHaveText("1.0% above market");
    // Use market takes the price back to following the market
    await expect(page.getByTestId("orders-use-market")).toContainText("0.0069");
    await page.getByTestId("orders-use-market").click();
    await expect(page.getByTestId("orders-price")).toHaveValue("0.0069");
    await expect(page.getByTestId("orders-vs-market")).toHaveText("at market");
    await expect(page.getByTestId("orders-chip-1")).toHaveAttribute("aria-pressed", "false");
  });

  test("the other direction too: the chips follow the market of what is sold", async ({ page }) => {
    await openLimit(page);
    await page.getByTestId("orders-flip").click();
    await expect(page.getByTestId("orders-price")).toHaveValue("145");
    await page.getByTestId("orders-chip-10").click();
    await expect(page.getByTestId("orders-price")).toHaveValue("159.5");
    await expect(page.getByTestId("orders-chip-10")).toHaveAttribute("aria-pressed", "true");
  });

  test("no chips on DCA, and none while the market price is not known", async ({ page }) => {
    await openLimit(page, "dca");
    await expect(page.getByTestId("orders-price-chips")).toHaveCount(0);
    await page.unroute((url) => url.pathname === "/api/tiers");
    await page.route((url) => url.pathname === "/api/tiers", (route) => route.fulfill({ status: 503, json: { error: "no snapshot" } }));
    await page.goto("/");
    await page.getByTestId("order-tab-limit").click();
    await expect(page.getByTestId("orders-market-unavailable")).toBeVisible();
    await expect(page.getByTestId("orders-price-chips")).toHaveCount(0);
  });
});

// ── 2. order expiry ──────────────────────────────────────────────────────────────────────────────────────
test.describe("Order expiry choice", () => {
  test.beforeEach(async ({ page }) => {
    await mockOrderTiers(page);
    await serve(page);
    await injectSolWallet(page, Keypair.generate());
  });

  test("Limit and DCA offer 1d, 7d, 30d with 7d chosen, instead of the fixed 'in 7 days'", async ({ page }) => {
    await mockRpc(page);
    await openLimit(page);
    await expect(page.getByTestId("orders-expiry").getByRole("button")).toHaveText(["1d", "7d", "30d"]);
    await expect(page.getByTestId("orders-expiry-7d")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("orders-summary")).not.toContainText("in 7 days");
    await page.getByTestId("orders-expiry-30d").click();
    await expect(page.getByTestId("orders-expiry-30d")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("orders-expiry-7d")).toHaveAttribute("aria-pressed", "false");
    await page.getByTestId("order-tab-dca").click();
    await expect(page.getByTestId("orders-expiry").getByRole("button")).toHaveText(["1d", "7d", "30d"]);
  });

  test("the DCA 'too long' check uses the chosen expiry", async ({ page }) => {
    await mockRpc(page);
    await openLimit(page, "dca");
    await connectWallet(page, "solana");
    await page.getByTestId("orders-amount").fill("100");
    await page.getByTestId("orders-tranches").fill("4");
    await page.getByTestId("orders-interval").fill("3");
    await page.getByTestId("orders-unit-day").click();
    await expect(page.getByTestId("orders-runs-for")).toHaveText("9 days");
    // 7d (the default): 9 days is too long, as today
    await expect(page.getByTestId("orders-place-btn")).toHaveText("Schedule is longer than 7 days");
    await expect(page.getByTestId("orders-place-btn")).toBeDisabled();
    // 30d: it fits
    await page.getByTestId("orders-expiry-30d").click();
    await expect(page.getByTestId("orders-place-btn")).toHaveText("Place DCA order");
    await expect(page.getByTestId("orders-place-btn")).toBeEnabled();
    // 1d: 3 tranches every 12 hours run 24 hours, which is the expiry itself
    await page.getByTestId("orders-expiry-1d").click();
    await page.getByTestId("orders-tranches").fill("3");
    await page.getByTestId("orders-interval").fill("12");
    await page.getByTestId("orders-unit-hour").click();
    await expect(page.getByTestId("orders-runs-for")).toHaveText("1 day");
    await expect(page.getByTestId("orders-place-btn")).toHaveText("Schedule is longer than 1 day");
    await page.getByTestId("orders-tranches").fill("2"); // 12 hours: fits in a day
    await expect(page.getByTestId("orders-place-btn")).toHaveText("Place DCA order");
  });

  test("a price far above the market names the chosen expiry", async ({ page }) => {
    await mockRpc(page);
    await openLimit(page);
    await page.getByTestId("orders-amount").fill("100");
    await page.getByTestId("orders-price").fill("0.0138"); // 100% above the market
    await expect(page.getByTestId("orders-vs-market-warning")).toHaveText("Fills only if the price rises 100% within 7 days.");
    await page.getByTestId("orders-expiry-1d").click();
    await expect(page.getByTestId("orders-vs-market-warning")).toHaveText("Fills only if the price rises 100% within 1 day.");
  });

  for (const [id, days] of [["30d", 30], ["1d", 1], ["7d", 7]] as const) {
    test(`placing with ${id} sends an order that expires in ${days} day${days > 1 ? "s" : ""}`, async ({ page }) => {
      const sent = await mockRpc(page);
      await openLimit(page);
      await connectWallet(page, "solana");
      await page.getByTestId("orders-expiry-" + id).click();
      await page.getByTestId("orders-amount").fill("10");
      await expect(page.getByTestId("orders-place-btn")).toBeEnabled({ timeout: 15_000 });
      await page.getByTestId("orders-place-btn").click();
      await expect.poll(() => sent.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(1);
      const p = placeOf(sent[0]);
      expect(p.amount).toBe(10_000_000n);
      expect(p.expiry).toBeGreaterThan(nowSecs() + BigInt(days * DAY) - 120n);
      expect(p.expiry).toBeLessThanOrEqual(nowSecs() + BigInt(days * DAY) + 5n);
    });
  }
});

// ── 3. remembered tab and slippage ───────────────────────────────────────────────────────────────────────
test.describe("Remembered tab and slippage", () => {
  test.beforeEach(async ({ page }) => { await mockOrderTiers(page); await noOraclePrices(page); });

  test("the tab comes back after a reload, per chain", async ({ page }) => {
    await serve(page);
    await page.goto("/");
    await expect(page.getByTestId("order-tab-market")).toHaveAttribute("aria-selected", "true");
    await page.getByTestId("order-tab-limit").click();
    await expect(page.getByTestId("orders-form")).toBeVisible();
    await expect.poll(async () => JSON.parse((await stored(page)) ?? "null")).toEqual({ tab: "limit" });
    await page.reload();
    await expect(page.getByTestId("order-tab-limit")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("orders-form")).toBeVisible();
    // another chain with nothing saved keeps the open tab; once changed there it has its own
    await pickChain(page, "121214");
    await expect(page.getByTestId("order-tab-limit")).toHaveAttribute("aria-selected", "true");
    expect(await stored(page, "121214")).toBeNull();
    await page.getByTestId("order-tab-dca").click();
    await expect.poll(async () => JSON.parse((await stored(page, "121214")) ?? "null")).toEqual({ tab: "dca" });
    await pickChain(page, "200010");
    await expect(page.getByTestId("order-tab-limit")).toHaveAttribute("aria-selected", "true"); // this chain's own
    await pickChain(page, "121214");
    await expect(page.getByTestId("order-tab-dca")).toHaveAttribute("aria-selected", "true");
    // a fresh browser opens on Market
    expect(await stored(page, "999999")).toBeNull();
  });

  test("the slippage comes back after a reload: a preset, and a custom value", async ({ page }) => {
    await serve(page);
    await page.goto("/");
    await expect(page.getByTestId("swap-settings-value")).toHaveText("0.5% slippage");
    await page.getByTestId("swap-settings-toggle").click();
    await page.getByTestId("slippage-1").click();
    await expect(page.getByTestId("swap-settings-value")).toHaveText("1% slippage");
    await page.reload();
    await expect(page.getByTestId("swap-settings-value")).toHaveText("1% slippage");
    await page.getByTestId("swap-settings-toggle").click();
    await expect(page.getByTestId("slippage-1")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("slippage-custom").click();
    await page.getByTestId("slippage-custom-input").fill("0.3");
    await expect(page.getByTestId("swap-settings-value")).toHaveText("0.3% slippage");
    await page.reload();
    await expect(page.getByTestId("swap-settings-value")).toHaveText("0.3% slippage");
    await page.getByTestId("swap-settings-toggle").click();
    await expect(page.getByTestId("slippage-custom-input")).toHaveValue("0.3");
    // it survives a trip to the Limit tab and back (the Market card is built again)
    await page.getByTestId("order-tab-limit").click();
    await page.getByTestId("order-tab-market").click();
    await expect(page.getByTestId("swap-settings-value")).toHaveText("0.3% slippage");
    // another chain with nothing saved keeps the one that is set; once changed there it has its own
    await pickChain(page, "121214");
    await expect(page.getByTestId("swap-settings-value")).toHaveText("0.3% slippage");
    expect(await stored(page, "121214")).toBeNull();
    await page.getByTestId("swap-settings-toggle").click();
    await page.getByTestId("slippage-1").click();
    await expect.poll(async () => JSON.parse((await stored(page, "121214")) ?? "null")).toEqual({ slipBps: 100 });
    await pickChain(page, "200010");
    await expect(page.getByTestId("swap-settings-value")).toHaveText("0.3% slippage");
    await pickChain(page, "121214");
    await expect(page.getByTestId("swap-settings-value")).toHaveText("1% slippage");
  });

  test("a stored tab or slippage that is not valid falls back to Market and 0.5%", async ({ page }) => {
    await serve(page);
    await page.addInitScript(() => { window.localStorage.setItem("rome-dex:trade:v1:200010", JSON.stringify({ tab: "swap", slipBps: 99999 })); });
    await page.goto("/");
    await expect(page.getByTestId("order-tab-market")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("swap-settings-value")).toHaveText("0.5% slippage");
  });

  test("one bad value does not take the other with it", async ({ page }) => {
    await serve(page);
    await page.addInitScript(() => { window.localStorage.setItem("rome-dex:trade:v1:200010", JSON.stringify({ tab: "limit", slipBps: 0 })); });
    await page.goto("/");
    await expect(page.getByTestId("order-tab-limit")).toHaveAttribute("aria-selected", "true");
    await page.getByTestId("order-tab-market").click();
    await expect(page.getByTestId("swap-settings-value")).toHaveText("0.5% slippage");
  });

  test("text that is not JSON, or a storage that throws, gives today's defaults and the page works", async ({ page }) => {
    await serve(page);
    await page.addInitScript(() => { window.localStorage.setItem("rome-dex:trade:v1:200010", "{nope"); });
    await page.goto("/");
    await expect(page.getByTestId("order-tab-market")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("swap-settings-value")).toHaveText("0.5% slippage");
    // a storage that refuses every read and write
    const blocked = await page.context().newPage();
    await serve(blocked);
    await mockOrderTiers(blocked);
    await noOraclePrices(blocked);
    await blocked.addInitScript(() => {
      for (const m of ["getItem", "setItem", "removeItem"] as const) Storage.prototype[m] = () => { throw new Error("blocked"); };
    });
    await blocked.goto("/");
    await expect(blocked.getByTestId("order-tab-market")).toHaveAttribute("aria-selected", "true");
    await blocked.getByTestId("order-tab-limit").click();
    await expect(blocked.getByTestId("orders-form")).toBeVisible();
    await blocked.getByTestId("order-tab-market").click();
    await blocked.getByTestId("swap-settings-toggle").click();
    await blocked.getByTestId("slippage-1").click();
    await expect(blocked.getByTestId("swap-settings-value")).toHaveText("1% slippage");
  });

  test("a saved Limit with the orders switch off shows Market, and there are no tabs", async ({ page }) => {
    await serve(page, { orders: false });
    await page.addInitScript(() => { window.localStorage.setItem("rome-dex:trade:v1:200010", JSON.stringify({ tab: "limit", slipBps: 100 })); });
    await page.goto("/");
    await expect(page.getByTestId("swap-panel")).toBeVisible();
    await expect(page.getByTestId("order-tabs")).toHaveCount(0);
    await expect(page.getByTestId("orders-form")).toHaveCount(0);
    await expect(page.getByTestId("swap-settings-value")).toHaveText("1% slippage"); // the slippage is still remembered
  });
});

// ── the swap card: tiers and a Solana wallet ─────────────────────────────────────────────────────────────
interface TiersState { num: bigint; den: bigint; mode: "ok" | "nofill" }
async function mockSwapTiers(page: Page, st: TiersState) {
  await page.route((url) => url.pathname === "/api/tiers", async (route) => {
    const u = new URL(route.request().url());
    const dir = u.searchParams.get("dir") ?? "AtoB";
    const inRaw = u.searchParams.get("amountIn"), outRaw = u.searchParams.get("amountOut");
    const exactIn = inRaw != null;
    const amountIn = exactIn ? BigInt(inRaw!) : (BigInt(outRaw!) * st.den) / st.num;
    const amountOut = exactIn ? (amountIn * st.num) / st.den : BigInt(outRaw!);
    const row = (tier: string, bps: number, best: boolean) => ({
      tier, bps, swapState: "x", spotPrice: Number(st.num) / Number(st.den),
      amountIn: st.mode === "nofill" ? null : amountIn.toString(), amountOut: st.mode === "nofill" ? null : amountOut.toString(),
      feePaid: ((amountIn * BigInt(bps)) / 10_000n).toString(), isBest: best,
    });
    await route.fulfill({ json: { pairId: "USDC-SOL", dir, mode: exactIn ? "exactIn" : "exactOut", bestTier: "0.30%", tiers: [row("0.05%", 5, false), row("0.30%", 30, true), row("1.00%", 100, false)], decimalsA: 6, decimalsB: 9 } });
  });
}
interface SolState { tokens: Record<string, string>; landed: boolean }
async function mockSwapRpc(page: Page, st: SolState) {
  await page.route((url) => url.pathname === "/rpc", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { id: number; method: string; params: unknown[] };
    const ok = (result: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result }) });
    switch (body.method) {
      case "getBalance": return ok({ context: { slot: 1 }, value: 1_000_000_000 });
      case "getTokenAccountBalance": {
        const amount = st.tokens[String(body.params[0])];
        if (amount === undefined) return route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32602, message: "Invalid param: could not find account" } }) });
        return ok({ context: { slot: 1 }, value: { amount, decimals: 6, uiAmount: 0, uiAmountString: "0" } });
      }
      case "getMultipleAccounts": return ok({ context: { slot: 1 }, value: (body.params[0] as string[]).map(() => null) });
      case "getAccountInfo": return ok({ context: { slot: 1 }, value: null });
      case "getLatestBlockhash": return ok({ context: { slot: 1 }, value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1_000 } });
      case "simulateTransaction": return ok({ context: { slot: 1 }, value: { err: null, unitsConsumed: 30_000, logs: [] } });
      case "getRecentPrioritizationFees": return ok([]);
      case "getBlockHeight": return ok(900);
      case "sendTransaction": {
        const bytes = Buffer.from((body.params as string[])[0], "base64");
        st.landed = true;
        return ok(getBase58Decoder().decode(bytes.subarray(bytes.length - 64)));
      }
      case "getSignatureStatuses": return ok({ context: { slot: 1 }, value: [st.landed ? { slot: 2, confirmations: null, err: null, confirmationStatus: "confirmed" } : null] });
      default: return ok(null);
    }
  });
}
async function usdcAta(request: APIRequestContext, owner: PublicKey): Promise<string> {
  const chains = (await (await request.get("/api/chains", { maxRetries: 3 })).json()) as { chainId: string; dex: { tiers: { pairId: string; mintA: string }[] } }[];
  const t = chains.find((x) => x.chainId === "200010")!.dex.tiers.find((x) => x.pairId === "USDC-SOL")!;
  return getAssociatedTokenAddressSync(new PublicKey(t.mintA), owner, true).toBase58();
}

/** A connected Solana wallet with 100 USDC, 10 USDC typed in, and the review open: the pool then moves 2% against the buyer. */
async function stoppedSwap(page: Page, request: APIRequestContext, polish = true, o: { theme?: "light" | "dark"; listed?: boolean } = {}) {
  const kp = Keypair.generate();
  const tiers: TiersState = { num: 1000n, den: 1000n, mode: "ok" };
  const sol: SolState = { tokens: { [await usdcAta(request, kp.publicKey)]: "100000000" }, landed: false };
  await noOraclePrices(page);
  await serve(page, { polish: o.listed ? { wallets: [kp.publicKey.toBase58()] } : polish, theme: o.theme });
  await injectSolWallet(page, kp);
  await mockSwapTiers(page, tiers);
  await mockSwapRpc(page, sol);
  await page.goto("/");
  await expect(page.getByTestId("swap-panel")).toBeVisible();
  await connectWallet(page, "solana");
  await page.getByTestId("swap-input").fill("10");
  await expect(page.getByTestId("swap-output")).toHaveValue("0.01", { timeout: 15_000 });
  await expect(page.getByTestId("swap-btn")).toHaveText("Swap USDC → SOL");
  const stop = async () => {
    tiers.num = 980n; // 2% against the buyer, before the click
    await page.getByTestId("swap-btn").click();
    await page.getByTestId("confirm-swap-btn").click();
    await expect(page.getByTestId("swap-status")).toHaveText("The price moved. Review the new quote.", { timeout: 15_000 });
  };
  return { stop, tiers };
}

// ── 4. "Slippage X% · Change" ────────────────────────────────────────────────────────────────────────────
test.describe("Slippage fact on a stopped swap", () => {
  test("a swap stopped by a price move says the slippage and 'Change' opens the settings", async ({ page, request }) => {
    const { stop } = await stoppedSwap(page, request);
    await expect(page.getByTestId("slippage-fact")).toHaveCount(0); // nothing before a stop
    await stop();
    await expect(page.getByTestId("slippage-fact")).toHaveText("Slippage 0.5% · Change");
    await expect(page.getByTestId("swap-settings-popover")).toHaveCount(0);
    await page.getByTestId("slippage-change").click();
    await expect(page.getByTestId("swap-settings-popover")).toBeVisible();
    // keyboard focus moves into the popover (the slippage that is set), so a keyboard or screen-reader user lands in the settings
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[data-testid="swap-settings-popover"]'))).toBe(true);
    await expect(page.getByTestId("slippage-0.5")).toBeFocused();
    await expect(page.getByTestId("slippage-0.5")).toHaveAttribute("aria-pressed", "true");
    // the person sets a looser one: the status line goes (the stop is over) and the chip shows the new value
    await page.getByTestId("slippage-1").click();
    await expect(page.getByTestId("swap-settings-value")).toHaveText("1% slippage");
    await expect(page.getByTestId("slippage-fact")).toHaveCount(0);
  });

  test("the link names the slippage that is set, and can open the settings again", async ({ page, request }) => {
    const { stop } = await stoppedSwap(page, request);
    await page.getByTestId("swap-settings-toggle").click();
    await page.getByTestId("slippage-0.1").click();
    await page.keyboard.press("Escape");
    await stop();
    await expect(page.getByTestId("slippage-fact")).toHaveText("Slippage 0.1% · Change");
    await page.getByTestId("slippage-change").click();
    await expect(page.getByTestId("swap-settings-popover")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("swap-settings-popover")).toHaveCount(0);
    await expect(page.getByTestId("swap-settings-toggle")).toBeFocused(); // focus returns to the control, not <body>
    await page.getByTestId("slippage-change").click(); // again
    await expect(page.getByTestId("swap-settings-popover")).toBeVisible();
  });

  test("the settings do not open by themselves when the switch is a wallet list and the wallet disconnects and reconnects", async ({ page, request }) => {
    const { stop } = await stoppedSwap(page, request, true, { listed: true });
    await stop();
    await page.getByTestId("slippage-change").click();
    await expect(page.getByTestId("swap-settings-popover")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("swap-settings-popover")).toHaveCount(0);
    // the switch goes off for a moment (no wallet) and on again: that is not a press of Change
    await page.getByTestId("wallet-account").click();
    await page.getByTestId("wallet-disconnect").click();
    await connectWallet(page, "solana");
    await expect(page.getByTestId("swap-settings-popover")).toHaveCount(0);
    await expect(page.getByTestId("swap-settings-toggle")).not.toBeFocused();
  });

  test("switch off: no fact and no link on the same stopped swap", async ({ page, request }) => {
    const { stop } = await stoppedSwap(page, request, false);
    await stop();
    await expect(page.getByTestId("slippage-fact")).toHaveCount(0);
    await expect(page.getByTestId("slippage-change")).toHaveCount(0);
  });
});

// ── 5. screen-reader announcements ───────────────────────────────────────────────────────────────────────
test.describe("Screen-reader announcements", () => {
  test("swap: one polite live region says the stop reason, then the result", async ({ page, request }) => {
    const { stop } = await stoppedSwap(page, request);
    const live = page.getByTestId("swap-live");
    await expect(live).toHaveCount(1);
    await expect(live).toHaveAttribute("role", "status");
    await expect(live).toHaveAttribute("aria-live", "polite");
    await expect(page.locator('[data-testid="swap-panel"] [aria-live]')).toHaveCount(1); // one live region per card
    await expect(live).toHaveText("");
    await stop();
    await expect(live).toHaveText("The price moved. Review the new quote.");
    await page.getByTestId("swap-btn").click();
    await page.getByTestId("confirm-swap-btn").click();
    await expect(page.getByTestId("swap-status")).toContainText("Swapped", { timeout: 30_000 });
    const onScreen = (await page.getByTestId("swap-status").textContent()) ?? "";
    await expect(live).toHaveText(/^Swapped 10 USDC for about /);
    expect(onScreen).toContain((await live.textContent()) ?? "x"); // the same words, nothing new
  });

  test("swap: the quote note is announced (no pool can fill)", async ({ page, request }) => {
    const tiers: TiersState = { num: 1000n, den: 1000n, mode: "nofill" };
    await noOraclePrices(page);
    await serve(page);
    await mockSwapTiers(page, tiers);
    await mockSwapRpc(page, { tokens: {}, landed: false });
    await page.goto("/");
    await expect(page.getByTestId("swap-panel")).toBeVisible();
    await page.getByTestId("swap-input").fill("10");
    await expect(page.getByTestId("quote-note")).toHaveText("No pool can fill this amount.", { timeout: 15_000 });
    await expect(page.getByTestId("swap-live")).toHaveText("No pool can fill this amount.");
    void request;
  });

  test("order: placed is announced, and so is a send that was refused", async ({ page }) => {
    await mockOrderTiers(page);
    await serve(page);
    await injectSolWallet(page, Keypair.generate());
    await mockRpc(page);
    await openLimit(page);
    await connectWallet(page, "solana");
    const live = page.getByTestId("orders-live");
    await expect(live).toHaveCount(1);
    await expect(live).toHaveAttribute("aria-live", "polite");
    await expect(page.locator('[data-testid="orders-form"] [aria-live]')).toHaveCount(1);
    await expect(live).toHaveText("");
    await page.getByTestId("orders-amount").fill("10");
    await expect(page.getByTestId("orders-place-btn")).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId("orders-place-btn").click();
    await expect(page.getByTestId("ordflow-done")).toBeVisible({ timeout: 30_000 });
    await expect(live).toHaveText("Order placed. It fills at your price.");
    await expect(page.getByTestId("orders-flow")).toContainText("Order placed. It fills at your price.");
  });

  test("order: a send that fails announces the reason the form shows", async ({ page }) => {
    await mockOrderTiers(page);
    await serve(page);
    await injectSolWallet(page, Keypair.generate());
    await mockRpc(page, { sendError: "Transaction simulation failed: Blockhash not found" });
    await openLimit(page);
    await connectWallet(page, "solana");
    await page.getByTestId("orders-amount").fill("10");
    await expect(page.getByTestId("orders-place-btn")).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId("orders-place-btn").click();
    await expect(page.getByTestId("ordflow-failed")).toBeVisible({ timeout: 30_000 });
    const said = ((await page.getByTestId("orders-live").textContent()) ?? "").trim();
    expect(said.length).toBeGreaterThan(10);
    await expect(page.getByTestId("orders-flow")).toContainText(said);
  });

  test("order: a cancelled order is announced on the open-orders card", async ({ page }) => {
    const kp = Keypair.generate();
    const owner = kp.publicKey.toBase58();
    const acc = new PublicKey(Buffer.alloc(32, 21)).toBase58();
    const b = Buffer.alloc(230);
    b[0] = 1;
    new PublicKey(owner).toBuffer().copy(b, 3);
    new PublicKey(POOL_030.swapState).toBuffer().copy(b, 35);
    new PublicKey(Buffer.alloc(32, 7)).toBuffer().copy(b, 67);
    b.writeBigUInt64LE(1n, 163);
    b[171] = 1;
    b.writeBigUInt64LE(40_000_000n, 172); b.writeBigUInt64LE(40_000_000n, 180); b.writeBigUInt64LE(40_000_000n, 188); b.writeBigUInt64LE(276_000n, 196);
    b.writeBigInt64LE(BigInt(Math.floor(Date.now() / 1000) + DAY), 220);
    b.writeUInt16LE(10, 228);
    await mockOrderTiers(page);
    await serve(page);
    await page.route((url) => url.pathname === "/api/orders", (route) => route.fulfill({ json: { pdas: [acc] } }));
    const sent = await mockRpc(page, {
      handlers: { getMultipleAccounts: (p) => ({ context: { slot: 1 }, value: (p[0] as string[]).map((k) => (k === acc ? { lamports: 1, owner: ORDERS_PROGRAM, data: [b.toString("base64"), "base64"], executable: false, rentEpoch: 0, space: 230 } : null)) }) },
    });
    await injectSolWallet(page, kp);
    await page.goto("/positions");
    await connectWallet(page, "solana");
    await expect(page.getByTestId(`order-row-${acc}`)).toBeVisible({ timeout: 15_000 });
    const live = page.getByTestId("open-orders-live");
    await expect(live).toHaveCount(1);
    await expect(live).toHaveAttribute("aria-live", "polite");
    await expect(live).toHaveText("");
    await page.getByTestId(`order-cancel-${acc}`).click();
    await expect.poll(() => sent.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(1);
    await expect(page.getByTestId("open-orders-status")).toHaveText("Order cancelled and your input refunded.", { timeout: 20_000 });
    await expect(live).toHaveText("Order cancelled and your input refunded.");
  });
});

// ── switch off: today's card ─────────────────────────────────────────────────────────────────────────────
test.describe("trade-polish off", () => {
  test("none of the new controls render, nothing is stored, and the order keeps its 7 days", async ({ page }) => {
    await mockOrderTiers(page);
    await noOraclePrices(page);
    await serve(page, { polish: false });
    await injectSolWallet(page, Keypair.generate());
    const sent = await mockRpc(page);
    await openLimit(page);
    await expect(page.getByTestId("orders-price")).toHaveValue("0.0069");
    await expect(page.getByTestId("orders-price-chips")).toHaveCount(0);
    await expect(page.locator('[data-testid^="orders-chip-"]')).toHaveCount(0);
    await expect(page.getByTestId("orders-expiry")).toHaveCount(0);
    await expect(page.locator('[data-testid^="orders-expiry-"]')).toHaveCount(0);
    await expect(page.getByTestId("orders-summary")).toContainText("Expires");
    await expect(page.getByTestId("orders-summary")).toContainText("in 7 days");
    await expect(page.getByTestId("orders-live")).toHaveCount(0);
    await page.getByTestId("order-tab-dca").click();
    await expect(page.getByTestId("orders-expiry")).toHaveCount(0);
    await expect(page.getByTestId("orders-summary")).toContainText("in 7 days");
    await page.getByTestId("order-tab-market").click();
    await expect(page.getByTestId("swap-live")).toHaveCount(0);
    await expect(page.getByTestId("slippage-fact")).toHaveCount(0);
    await page.getByTestId("swap-settings-toggle").click();
    await page.getByTestId("slippage-1").click();
    // nothing is remembered
    expect(await stored(page)).toBeNull();
    await page.reload();
    await expect(page.getByTestId("order-tab-market")).toHaveAttribute("aria-selected", "true");
    await page.getByTestId("order-tab-limit").click();
    await page.reload();
    await expect(page.getByTestId("order-tab-market")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("swap-settings-value")).toHaveText("0.5% slippage");
    expect(await stored(page)).toBeNull();
    // an order carries the 7 days it always has
    await openLimit(page);
    await connectWallet(page, "solana");
    await page.getByTestId("orders-amount").fill("10");
    await expect(page.getByTestId("orders-place-btn")).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId("orders-place-btn").click();
    await expect.poll(() => sent.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(1);
    const p = placeOf(sent[0]);
    expect(p.expiry).toBeGreaterThan(nowSecs() + BigInt(7 * DAY) - 120n);
    expect(p.expiry).toBeLessThanOrEqual(nowSecs() + BigInt(7 * DAY) + 5n);
  });

  test("a switch that is missing from /api/env is off too", async ({ page }) => {
    await mockOrderTiers(page);
    await page.route("**/api/env", (r) => r.fulfill({ json: { features: Object.fromEntries(FEATURES.map((n) => [n, "on"])) } }));
    await openLimit(page);
    await expect(page.getByTestId("orders-price-chips")).toHaveCount(0);
    await expect(page.getByTestId("orders-expiry")).toHaveCount(0);
    await expect(page.getByTestId("orders-live")).toHaveCount(0);
  });
});

// ── screenshots for review (TRADE_POLISH_SHOTS) ────────────────────────────────────────────────────────
const SIZES = [["1440", 1440, 900], ["390", 390, 844]] as const;
test.describe("screenshots", () => {
  test.skip(!SHOTS, "TRADE_POLISH_SHOTS is not set");
  for (const look of ["dark", "light"] as const) {
    for (const [tag, w, h] of SIZES) {
      test(`limit tab with chips and expiry, ${look} ${tag}`, async ({ page }) => {
        await page.setViewportSize({ width: w, height: h });
        await mockOrderTiers(page);
        await noOraclePrices(page);
        await serve(page, { theme: look });
        await openLimit(page);
        await page.getByTestId("orders-amount").fill("100");
        await page.getByTestId("orders-chip-5").click();
        await expect(page.getByTestId("orders-vs-market")).toHaveText("5.0% above market");
        await page.addStyleTag({ content: "*{animation:none!important;transition:none!important}" });
        fs.mkdirSync(SHOTS, { recursive: true });
        await page.screenshot({ path: path.join(SHOTS, `limit-chips-expiry-${look}-${tag}.png`), fullPage: true, animations: "disabled" });
      });
      test(`stopped swap with the slippage link, ${look} ${tag}`, async ({ page, request }) => {
        await page.setViewportSize({ width: w, height: h });
        const { stop } = await stoppedSwap(page, request, true, { theme: look });
        await stop();
        await expect(page.getByTestId("slippage-fact")).toHaveText("Slippage 0.5% · Change");
        await page.addStyleTag({ content: "*{animation:none!important;transition:none!important}" });
        fs.mkdirSync(SHOTS, { recursive: true });
        await page.screenshot({ path: path.join(SHOTS, `slippage-change-${look}-${tag}.png`), fullPage: true, animations: "disabled" });
      });
    }
  }
});
