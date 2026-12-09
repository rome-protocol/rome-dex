/**
 * open-pools-pages.spec.ts: open pools on the Pools pages, against the stub server with a stubbed pool book.
 *   - the switch on: listed open pools are rows of /pools with an "Open pool" marker; Show all appends the unlisted pools a page at a time (best TVL first) with their
 *     labels and the listing reason on hover; the headline tiles do not move; an open pool has a page of its own (/pools/<address>) with its labels, creator,
 *     reserves, TVL, fee tier, no history, and the inline trade, which asks an unlisted pool for "Swap anyway"; a Token-2022 pool is not tradeable
 *   - the switch off: none of it, and no request asks for open pools
 *   - a listed pool with a look-alike token asks for "Swap anyway" too (as the swap card does); a Token-2022 row says "Not tradeable" up front; on a phone Trade opens the page
 *   - the EVM builder takes the pinned pool: a pool that takes the reviewed pool's place is refused (lib/poolBook.mjs pickTier)
 * /api/env and /api/pools are answered here (the page, limit and offset are honoured); the pools' accounts come from the stub chain: the two quotable unlisted pools carry the
 * accounts of configured pools under other tokens. Screenshots (both looks, 1440 and 390 wide) go to $OPEN_POOLS_SHOTS when it is set; run with E2E_THEME=on for them.
 */
import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { Keypair, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, NATIVE_MINT } from "@solana/spl-token";
import { getBase58Decoder, getTransactionDecoder, getCompiledTransactionMessageDecoder } from "@solana/kit";
import { connectWallet, mockEvmRpc } from "./helpers";
import { injectSolWallet } from "./testWallets";
import { evmSwapCalldata, evmPdaFor, POOL_NOT_FOUND_TEXT } from "../lib/walletActions";
import { missingAtas } from "../lib/directPath";
import { precheckEvmSwap } from "../lib/swapPrecheck";
import { setBook, resetBook } from "../lib/poolBookStore";

const SHOTS = process.env.OPEN_POOLS_SHOTS;
const CLASSIC = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const T22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const pk = (n: number, m = 9) => new PublicKey(Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? n : i === 1 ? m : 9))).toBase58();
const short = (m: string) => `${m.slice(0, 4)}…${m.slice(-4)}`;

const ZED = pk(11), FOO = pk(12), LOOK = pk(13), WEIRD = pk(14), BAR = pk(15), CREATOR = pk(99);
const ZED_POOL = pk(21);
interface CfgTier { tier: string; swapState: string; vaultA: string; vaultB: string; mintA: string; mintB: string; program: string; authority: string; poolMint: string }
let usdc = "", sol = "", t005!: CfgTier, t030!: CfgTier, t100!: CfgTier;
let chainCfg: unknown;
interface CfgClmm { pool: string; mint0: string; mint1: string; vault0: string; vault1: string; decimals0: number; decimals1: number; program?: string }
let clmmCfg!: CfgClmm & { program: string };
const sol0 = "So11111111111111111111111111111111111111112";

const facts = (mint: string, symbol: string, over: Record<string, unknown> = {}) => ({ mint, symbol, name: null, decimals: 6, tokenProgram: CLASSIC, verified: false, lookalikeOf: null, configured: false, ...over });
const solFacts = () => facts(sol, "SOL", { decimals: 9, verified: true, configured: true });
const row = (over: Record<string, unknown>) => ({
  pairName: "", poolId: -1, tier: "0.30%", bps: 30, program: t030.program, reserveA: null, reserveB: null, lpSupply: null, feesAccruedA: null, feesAccruedB: null,
  decimalsA: 6, decimalsB: 9, source: "open", listed: false, routable: true, authority: t030.authority, poolMint: t030.poolMint,
  feeTradeNum: null, feeTradeDen: null, feeOwnerNum: null, feeOwnerDen: null, creator: CREATOR, ...over,
});

const FILLER = 116;
// Listed: ZED / SOL. Unlisted (best TVL first, no priced pool last): FOO / SOL (FOO unverified), a look-alike of USDC, BAR / SOL (both tokens verified, TVL below the floor),
// a Token-2022 pool, then 100 priced and 16 unpriced pools of other tokens: 120 in all, so Show all takes three pages of 50.
function book(opts: { lookListed?: boolean } = {}) {
  const listed = row({
    pairId: `${ZED}-${sol}`, pairName: "ZED / SOL", poolId: -2, listed: true, swapState: ZED_POOL, mintA: ZED, mintB: sol, vaultA: pk(31), vaultB: pk(32), symbolA: "ZED", symbolB: "SOL",
    reserveA: "1000000", reserveB: "1000000000", lpSupply: "1", feesAccruedA: "0", feesAccruedB: "0", feeTradeNum: 25, feeTradeDen: 10000, feeOwnerNum: 5, feeOwnerDen: 10000,
    tokenA: facts(ZED, "ZED", { verified: true }), tokenB: solFacts(), listing: { status: "listed", reason: null, tvlUsd: 125000 },
  });
  const foo = row({
    pairId: `${FOO}-${sol}`, pairName: "FOO / SOL", poolId: -3, swapState: t030.swapState, mintA: FOO, mintB: sol, vaultA: t030.vaultA, vaultB: t030.vaultB, symbolA: "FOO", symbolB: "SOL",
    tokenA: facts(FOO, "FOO"), tokenB: solFacts(), listing: { status: "unlisted", reason: "token not verified", tvlUsd: 4000 },
  });
  const lookSym = `USDC (${short(LOOK)})`;
  const look = row({
    pairId: `${LOOK}-${sol}`, pairName: `${lookSym} / SOL`, poolId: -4, tier: "0.05%", bps: 5, swapState: t005.swapState, mintA: LOOK, mintB: sol, vaultA: t005.vaultA, vaultB: t005.vaultB,
    symbolA: lookSym, symbolB: "SOL", tokenA: facts(LOOK, lookSym, { lookalikeOf: usdc }), tokenB: solFacts(), listing: { status: "unlisted", reason: "token not verified", tvlUsd: 3000 },
  });
  const bar = row({
    pairId: `${BAR}-${sol}`, pairName: "BAR / SOL", poolId: -5, tier: "1.00%", bps: 100, swapState: t100.swapState, mintA: BAR, mintB: sol, vaultA: t100.vaultA, vaultB: t100.vaultB, poolMint: t100.poolMint, authority: t100.authority,
    symbolA: "BAR", symbolB: "SOL", tokenA: facts(BAR, "BAR", { verified: true }), tokenB: solFacts(), listing: { status: "unlisted", reason: "TVL below the floor", tvlUsd: 2000 },
  });
  const t22 = row({
    pairId: `${WEIRD}-${sol}`, pairName: "WEIRD / SOL", poolId: -6, routable: false, swapState: pk(23), mintA: WEIRD, mintB: sol, vaultA: pk(24), vaultB: pk(25), symbolA: "WEIRD", symbolB: "SOL",
    tokenA: facts(WEIRD, "WEIRD", { tokenProgram: T22 }), tokenB: solFacts(), listing: { status: "unlisted", reason: "token not verified", tvlUsd: 1500 },
  });
  const filler = Array.from({ length: FILLER }, (_, i) => row({
    pairId: `${pk(60, i)}-${sol}`, pairName: `T${i} / SOL`, poolId: -100 - i, swapState: pk(61, i), mintA: pk(60, i), mintB: sol, vaultA: pk(62, i), vaultB: pk(63, i), symbolA: `T${i}`, symbolB: "SOL",
    tokenA: facts(pk(60, i), `T${i}`), tokenB: solFacts(), listing: { status: "unlisted", reason: "token not verified", tvlUsd: i < 100 ? 1000 - i * 8 : null },
  }));
  // lookListed: the look-alike pool is a LISTED one (a verified token that copies a configured symbol is not stopped by the listing), with its reserves in the list.
  const lookListed = { ...look, listed: true, reserveA: "1000000", reserveB: "1000000000", lpSupply: "1", feesAccruedA: "0", feesAccruedB: "0", feeTradeNum: 25, feeTradeDen: 10000, feeOwnerNum: 5, feeOwnerDen: 10000, listing: { status: "listed", reason: null, tvlUsd: 90000 } };
  if (opts.lookListed) return { listed: [listed, lookListed], unlisted: [foo, bar, t22, ...filler] };
  return { listed: [listed], unlisted: [foo, look, bar, t22, ...filler] };
}

interface Seen { pools: string[] }
type Mode = "on" | "off";

// The stub book answers what the request asks for: ?open=1 the listed pool, ?all=1 a page (limit, offset) of the unlisted ones after it.
async function serve(page: Page, mode: Mode, opts: { lookListed?: boolean; failLookup?: { v: boolean }; hideConfigured?: string[] } = {}): Promise<Seen> {
  const seen: Seen = { pools: [] };
  await page.route((u) => u.pathname === "/api/env", async (route) => {
    const res = await route.fetch({ maxRetries: 3 });
    const body = await res.json();
    body.features = { ...body.features, "open-pools": mode };
    await route.fulfill({ response: res, json: body });
  });
  await page.route((u) => u.pathname === "/api/pools", async (route) => {
    const u = new URL(route.request().url());
    seen.pools.push(u.search);
    if (opts.failLookup?.v && u.searchParams.get("pool")) { await route.fulfill({ status: 500, json: { error: "down" } }); return; } // the by-address lookup fails
    if (u.searchParams.get("creator")) { await route.fulfill({ json: { ok: true, pools: [], snapshotAgeMs: null, creator: { address: u.searchParams.get("creator"), found: 0 } } }); return; } // a wallet that made no pool
    const res = await route.fetch({ maxRetries: 3 });
    const body = await res.json();
    const b = book(opts);
    // The stub book names the accounts of configured pools under other tokens; a test that puts such a pool on the device list asks for the configured row of that address to be left out.
    if (opts.hideConfigured) body.pools = body.pools.filter((r: { swapState?: string }) => !opts.hideConfigured!.includes(String(r.swapState)));
    const wantListed = mode === "on" && (u.searchParams.get("open") === "1" || u.searchParams.get("all") === "1");
    const wantAll = mode === "on" && u.searchParams.get("all") === "1";
    const wantOne = mode === "on" && u.searchParams.get("open") === "1" ? u.searchParams.get("pool") : null;
    if (wantListed) body.pools = [...body.pools, ...b.listed];
    if (wantOne) { // one unlisted pool by its address (the pool page's lookup)
      const one = b.unlisted.filter((r) => (r as { swapState?: string }).swapState === wantOne);
      body.pools = [...body.pools, ...one];
      body.unlisted = { total: one.length, limit: 1, offset: 0, returned: one.length };
    } else if (wantAll) {
      const limit = Math.min(200, Number(u.searchParams.get("limit") ?? 50)), offset = Number(u.searchParams.get("offset") ?? 0);
      const page2 = b.unlisted.slice(offset, offset + limit);
      body.pools = [...body.pools, ...page2];
      body.unlisted = { total: b.unlisted.length, limit, offset, returned: page2.length };
    }
    await route.fulfill({ response: res, json: body });
  });
  // Tokens the stub chain does not know: no identity, no logo, and no call to an outside list.
  await page.route((u) => u.pathname === "/api/token" || u.pathname === "/api/token/logo", (route) => route.fulfill({ status: 404, json: { error: "not a token" } }));
  return seen;
}

async function look(page: Page, name: string) {
  if (!SHOTS) return;
  await page.addStyleTag({ content: "*{animation:none!important;transition:none!important}" });
  for (const l of ["light", "dark"] as const) {
    await page.evaluate((v) => {
      const root = document.documentElement;
      root.setAttribute("data-rome-theme", v); root.setAttribute("data-theme", v); root.classList.toggle("dark", v === "dark"); root.style.colorScheme = v;
    }, l);
    for (const [w, h] of [[1440, 900], [390, 844]] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(250);
      await page.screenshot({ path: `${SHOTS}/${name}-${l}-${w}.png`, fullPage: false });
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

test.beforeAll(async ({ request }) => {
  const chains = (await (await request.get("/api/chains", { maxRetries: 3 })).json()) as { chainId: string; dex: { tiers: (CfgTier & { pairId: string })[] }; clmm: { program: string; pools: CfgClmm[] } }[];
  chainCfg = chains.find((c) => c.chainId === "200010")!;
  const cl = chains.find((c) => c.chainId === "200010")!.clmm;
  clmmCfg = { ...cl.pools.find((p) => p.mint0 !== sol0 && p.mint1 !== sol0)!, program: cl.program };
  const tiers = chains.find((c) => c.chainId === "200010")!.dex.tiers.filter((t) => t.pairId === "USDC-SOL");
  t005 = tiers.find((t) => t.tier === "0.05%")!;
  t030 = tiers.find((t) => t.tier === "0.30%")!;
  t100 = tiers.find((t) => t.tier === "1.00%")!;
  usdc = t030.mintA; sol = t030.mintB;
});

// A read of the pool book can still be in flight when a test ends: its stub answer is not awaited.
test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: "ignoreErrors" }); });

async function openPools(page: Page, mode: Mode, path = "/pools", opts: { wallet?: boolean; lookListed?: boolean; failLookup?: { v: boolean }; hideConfigured?: string[] } = {}) {
  const seen = await serve(page, mode, opts);
  if (opts.wallet) await injectSolWallet(page, Keypair.generate());
  await page.goto(path);
  if (opts.wallet) await connectWallet(page, "solana");
  return seen;
}

const rowOf = (page: Page, text: string) => page.getByTestId("pool-row").filter({ hasText: text });

test.describe("open-pools switch on: the Pools table", () => {
  test.setTimeout(90_000);

  test("a listed open pool is a row with an Open pool marker; no unlisted pool is there, and none was asked for", async ({ page }) => {
    const seen = await openPools(page, "on");
    const zed = rowOf(page, "ZED");
    await expect(zed).toBeVisible();
    await expect(zed.getByTestId("open-pool-marker")).toHaveText("Open pool");
    await expect(zed.locator('[data-testid^="row-tag"]')).toHaveCount(0); // both tokens verified
    await expect(page.getByTestId("pool-row").first()).toBeVisible();
    await expect(page.getByTestId("unlisted-row")).toHaveCount(0);
    await expect(page.getByTestId("pools-show-all")).toHaveAttribute("aria-pressed", "false");
    expect(seen.pools.some((s) => s.includes("open=1"))).toBe(true);
    expect(seen.pools.filter((s) => s.includes("all=1"))).toEqual([]);
    await expect(zed.getByTestId("pool-row-add")).toBeVisible(); // Add and Remove of an open pool are on its page (e2e/open-pools-liquidity.spec.ts)
    await expect(zed.getByTestId("pool-row-swap")).toBeVisible();
    await look(page, "pools-default");
  });

  test("Show all appends the unlisted pools 50 at a time, best TVL first, and keeps the choice in the address", async ({ page }) => {
    const seen = await openPools(page, "on");
    await expect(rowOf(page, "ZED")).toBeVisible();
    await page.getByTestId("pools-show-all").click();
    await expect(page.getByTestId("pools-show-all")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("unlisted-row")).toHaveCount(50);
    await expect(page.getByTestId("unlisted-head")).toContainText("50 of 120");
    expect(page.url()).toContain("all=1");
    // best TVL first: FOO ($4,000) then the look-alike ($3,000)
    await expect(page.getByTestId("unlisted-row").nth(0)).toContainText("FOO");
    await expect(page.getByTestId("unlisted-row-tvl").nth(0)).toContainText("$4.0K"); // the listing's priced value, never an "≈" estimate
    await expect(page.getByTestId("unlisted-row-tvl").nth(0)).not.toContainText("≈");
    await expect(page.getByTestId("unlisted-row").nth(1)).toContainText("USDC (");
    await look(page, "pools-show-all");
    await page.getByTestId("unlisted-more").click();
    await expect(page.getByTestId("unlisted-row")).toHaveCount(100);
    await page.getByTestId("unlisted-more").click();
    await expect(page.getByTestId("unlisted-row")).toHaveCount(120);
    await expect(page.getByTestId("unlisted-more")).toHaveCount(0);
    await expect(page.getByTestId("unlisted-head")).toContainText("120 of 120");
    // the last 16 have no price: a dash
    await expect(page.getByTestId("unlisted-row-tvl").last()).toHaveText("—");
    const pages = seen.pools.filter((s) => s.includes("all=1")).map((s) => new URLSearchParams(s).get("offset"));
    expect(pages).toEqual(["0", "50", "100"]);
    expect(seen.pools.filter((s) => s.includes("all=1")).every((s) => new URLSearchParams(s).get("limit") === "50")).toBe(true);
    // Show all off again: the pools are gone and the address is clean
    await page.getByTestId("pools-show-all").click();
    await expect(page.getByTestId("unlisted-row")).toHaveCount(0);
    expect(page.url()).not.toContain("all=1");
  });

  test("a page opened with ?all=1 shows the unlisted pools", async ({ page }) => {
    await openPools(page, "on", "/pools?all=1");
    await expect(page.getByTestId("unlisted-row")).toHaveCount(50);
    await expect(page.getByTestId("pools-show-all")).toHaveAttribute("aria-pressed", "true");
  });

  test("labels: Unlisted with the listing reason on hover, Unverified, Look-alike with its short address; a verified pool has no token tag", async ({ page }) => {
    await openPools(page, "on", "/pools?all=1");
    const foo = page.getByTestId("unlisted-row").filter({ hasText: "FOO" }).first();
    await expect(foo.getByTestId("open-pool-marker")).toHaveText("Open pool");
    await expect(foo.getByTestId("unlisted-badge")).toHaveText("Unlisted");
    await expect(foo.getByTestId("row-tag-unverified")).toHaveText("Unverified");
    await expect(foo.getByTestId("row-tag-unverified")).toHaveCount(1); // ONE chip per kind; SOL is configured and carries none
    await foo.getByTestId("unlisted-badge").hover();
    await expect(page.getByTestId("tooltip")).toHaveText("Token not verified: FOO");
    const look2 = page.getByTestId("unlisted-row").filter({ hasText: `USDC (${short(LOOK)})` });
    await expect(look2.getByTestId("row-tag-lookalike")).toHaveText("Look-alike");
    const bar = page.getByTestId("unlisted-row").filter({ hasText: "BAR" });
    await expect(bar.locator('[data-testid^="row-tag"]')).toHaveCount(0);
    await bar.getByTestId("unlisted-badge").hover();
    await expect(page.getByTestId("tooltip")).toHaveText("TVL below the floor");
    await look(page, "pools-labels");
  });

  test("the headline tiles do not move when the unlisted pools are shown", async ({ page }) => {
    await openPools(page, "on");
    await expect(rowOf(page, "ZED")).toBeVisible();
    await expect(page.getByTestId("pools-tvl")).not.toHaveText("—");
    const read = async () => ({ tvl: await page.getByTestId("pools-tvl").innerText(), count: await page.getByTestId("pool-count").innerText(), tiles: await page.locator(".pools-stats").innerText() });
    // The tiles settle first: two equal reads one second apart (the pools poll lands and the prices arrive after the first paint), then they are compared.
    let before = await read();
    for (let i = 0; i < 10; i++) {
      await page.waitForTimeout(1000);
      const again = await read();
      if (JSON.stringify(again) === JSON.stringify(before)) break;
      before = again;
    }
    await page.getByTestId("pools-show-all").click();
    await expect(page.getByTestId("unlisted-row")).toHaveCount(50);
    await page.getByTestId("unlisted-more").click();
    await expect(page.getByTestId("unlisted-row")).toHaveCount(100);
    expect(await read()).toEqual(before);
  });

  test("an unlisted pool is traded from its row: Trade opens the inline panel, and the review asks for Swap anyway", async ({ page }) => {
    await openPools(page, "on", "/pools?all=1", { wallet: true });
    const foo = page.getByTestId("unlisted-row").filter({ hasText: "FOO" }).first();
    await foo.getByTestId("unlisted-trade").click();
    const panel = page.getByTestId("unlisted-trade-row").getByTestId("trade-my-pool");
    await expect(panel).toBeVisible();
    await panel.getByTestId("trade-amount").fill("1");
    await expect(panel.getByTestId("trade-quote")).toBeVisible({ timeout: 20_000 });
    await panel.getByTestId("trade-btn").click();
    await expect(panel.getByTestId("trade-review")).toBeVisible();
    await expect(panel.getByTestId("review-token-in-tag")).toHaveText("Unverified");
    await expect(panel.getByTestId("review-token-in-address")).toHaveText(FOO);
    await expect(panel.getByTestId("trade-confirm")).toHaveText("Swap anyway");
    await look(page, "pools-row-review");
  });

  test("a Token-2022 pool shows no trade control up front, and says why on hover", async ({ page }) => {
    await openPools(page, "on", "/pools?all=1", { wallet: true });
    const weird = page.getByTestId("unlisted-row").filter({ hasText: "WEIRD" });
    await expect(weird.getByTestId("unlisted-no-trade")).toHaveText("Not tradeable");
    await expect(weird.getByTestId("unlisted-trade")).toHaveCount(0);
    await expect(weird.getByTestId("unlisted-trade-link")).toHaveCount(0);
    await weird.getByTestId("unlisted-no-trade").hover();
    await expect(page.getByTestId("tooltip")).toHaveText("Token-2022 mint");
    await expect(page.getByTestId("trade-my-pool")).toHaveCount(0);
  });

  test("on a phone, Trade opens the pool's page (a panel does not fit a table row there)", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openPools(page, "on", "/pools?all=1", { wallet: true });
    const foo = page.getByTestId("unlisted-row").filter({ hasText: "FOO" }).first();
    await expect(foo.getByTestId("unlisted-trade")).toBeHidden();
    await foo.getByTestId("unlisted-trade-link").click();
    await expect(page).toHaveURL(new RegExp(`/pools/${t030.swapState}$`));
    await expect(page.getByTestId("open-pool-page")).toBeVisible({ timeout: 20_000 });
  });
});

test.describe("open-pools switch on: the page of an open pool", () => {
  test.setTimeout(90_000);

  test("a listed open pool: header, creator, fee, reserves, TVL, no history, and the inline trade without a review", async ({ page }) => {
    await openPools(page, "on", `/pools/${ZED_POOL}`, { wallet: true });
    await expect(page.getByTestId("open-pool-page")).toBeVisible();
    await expect(page.getByTestId("open-pool-title")).toHaveText("ZED / SOL");
    await expect(page.getByTestId("open-pool-fee")).toHaveText("0.30%");
    await expect(page.getByTestId("open-pool-marker")).toHaveText("Open pool");
    await expect(page.getByTestId("unlisted-badge")).toHaveCount(0);
    await expect(page.locator('[data-testid^="open-tag"]')).toHaveCount(0);
    await expect(page.getByTestId("open-pool-creator")).toContainText(short(CREATOR));
    const kv = page.locator(".kv");
    await expect(kv).toContainText("Reserve ZED");
    await expect(kv).toContainText("1"); // 1 ZED of reserve, from the list
    await expect(kv.locator(".c").filter({ hasText: "TVL" })).not.toContainText("—");
    await expect(page.getByTestId("pool-no-history")).toHaveText("No history yet");
    await expect(page.getByTestId("pool-chart").locator("canvas")).toHaveCount(0);
    await expect(page.getByTestId("pool-swap")).toBeVisible();
    await expect(page.getByTestId("trade-my-pool")).toBeVisible(); // the inline trade, with no review for a listed pool
    await look(page, "pool-page-listed");
  });

  test("an unlisted pool is found by its address: Unverified, Unlisted with its reason, live reserves, a dash for TVL it cannot price, and Swap anyway", async ({ page }) => {
    const seen = await openPools(page, "on", `/pools/${t030.swapState}`, { wallet: true });
    await expect(page.getByTestId("open-pool-page")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("open-pool-title")).toHaveText("FOO / SOL");
    // found by ONE lookup of its address, never by scanning the pages of the unlisted list
    expect(seen.pools.filter((q) => q.includes(`pool=${t030.swapState}`))).not.toEqual([]);
    expect(seen.pools.filter((q) => q.includes("all=1"))).toEqual([]);
    await expect(page.getByTestId("open-pool-page").locator(".kv .c").filter({ hasText: "TVL" })).toContainText("$4.0K");
    await expect(page.getByTestId("open-tag-unverified")).toHaveText("Unverified");
    await expect(page.locator('[data-testid^="open-tag"]')).toHaveCount(1);
    await page.getByTestId("unlisted-badge").hover();
    await expect(page.getByTestId("tooltip")).toHaveText("Token not verified: FOO");
    await expect(page.getByTestId("pool-swap")).toHaveCount(0); // not a market of the swap card
    await expect(page.getByTestId("pool-no-history")).toBeVisible();
    // the reserves are read from the chain (the list has none for an unlisted pool)
    const kv = page.locator(".kv");
    await expect(kv.locator(".c").filter({ hasText: "Reserve FOO" })).not.toContainText("—", { timeout: 20_000 });
    const panel = page.getByTestId("open-pool-trade");
    await panel.getByTestId("trade-amount").fill("1");
    await expect(panel.getByTestId("trade-quote")).toBeVisible({ timeout: 20_000 });
    await panel.getByTestId("trade-btn").click();
    await expect(panel.getByTestId("trade-review")).toBeVisible();
    await expect(panel.getByTestId("review-token-in")).toBeVisible();
    await expect(panel.getByTestId("trade-confirm")).toHaveText("Swap anyway");
    await look(page, "pool-page-review");
    // Back closes the review; changing the amount closes it too
    await panel.getByTestId("trade-review-cancel").click();
    await expect(panel.getByTestId("trade-review")).toHaveCount(0);
  });

  test("a look-alike pool's review says it is another token with the listed symbol", async ({ page }) => {
    await openPools(page, "on", `/pools/${t005.swapState}`, { wallet: true });
    await expect(page.getByTestId("open-tag-lookalike")).toHaveText("Look-alike", { timeout: 20_000 });
    const panel = page.getByTestId("open-pool-trade");
    await panel.getByTestId("trade-amount").fill("1");
    await expect(panel.getByTestId("trade-quote")).toBeVisible({ timeout: 20_000 });
    await panel.getByTestId("trade-btn").click();
    await expect(panel.getByTestId("review-token-in-fact").first()).toHaveText("Same symbol as listed USDC. Different token.");
  });

  test("a Token-2022 pool's page shows no trade control and says why", async ({ page }) => {
    await openPools(page, "on", `/pools/${pk(23)}`, { wallet: true });
    await expect(page.getByTestId("open-pool-page")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("open-pool-no-trade")).toHaveText("Not tradeable · Token-2022 mint");
    await expect(page.getByTestId("trade-my-pool")).toHaveCount(0);
    // the vaults are not read as classic SPL accounts: no "0" reserve for a pool that holds some, a dash
    const kv = page.locator(".kv");
    await expect(kv.locator(".c").filter({ hasText: "Reserve WEIRD" })).toContainText("—");
    await expect(kv.locator(".c").filter({ hasText: "Reserve SOL" })).toContainText("—");
  });

  test("a LISTED pool with a look-alike token asks for Swap anyway, as the swap card does", async ({ page }) => {
    await openPools(page, "on", `/pools/${t005.swapState}`, { wallet: true, lookListed: true });
    await expect(page.getByTestId("open-pool-page")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("unlisted-badge")).toHaveCount(0); // it is listed
    await expect(page.getByTestId("open-tag-lookalike")).toHaveText("Look-alike");
    const panel = page.getByTestId("open-pool-trade");
    await panel.getByTestId("trade-amount").fill("1");
    await expect(panel.getByTestId("trade-quote")).toBeVisible({ timeout: 20_000 });
    await panel.getByTestId("trade-btn").click();
    await expect(panel.getByTestId("trade-review")).toBeVisible();
    await expect(panel.getByTestId("review-token-in-fact").first()).toHaveText("Same symbol as listed USDC. Different token.");
    await expect(panel.getByTestId("trade-confirm")).toHaveText("Swap anyway");
    // SOL is configured and verified: no facts block for it
    await expect(panel.getByTestId("review-token-out")).toHaveCount(0);
  });

  test("an address that is no pool says so", async ({ page }) => {
    await openPools(page, "on", `/pools/${pk(200)}`);
    await expect(page.getByText("This pool does not exist.")).toBeVisible({ timeout: 20_000 });
  });

  test("a failed read of the pool is not a missing pool: it says so with Try again, and Try again finds the pool", async ({ page }) => {
    const failLookup = { v: true };
    await openPools(page, "on", `/pools/${t030.swapState}`, { failLookup });
    await expect(page.getByTestId("pool-read-failed")).toHaveText("Couldn't read this pool.", { timeout: 20_000 });
    await expect(page.getByText("This pool does not exist.")).toHaveCount(0);
    await look(page, "pool-page-read-failed");
    failLookup.v = false;
    await page.getByTestId("pool-read-retry").click();
    await expect(page.getByTestId("open-pool-page")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("open-pool-title")).toHaveText("FOO / SOL");
  });

  test("a configured pool's page is as it was", async ({ page }) => {
    await openPools(page, "on", "/pools/30");
    await expect(page.locator(".sc-head")).toContainText("USDC");
    await expect(page.getByTestId("liquidity-panel")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("open-pool-page")).toHaveCount(0);
  });
});

test.describe("open-pools switch on: the inline trade holds no quote for an amount it was not read for", () => {
  test.setTimeout(90_000);

  // Guards TradeMyPool: the quote counts only for the (pool, direction, raw amount) it was read for (lib/quoteBinding.mjs boundQuote). With the component back on the
  // held quote directly, the old quote and its minimum out stay usable through the debounce and a slow read of the new amount, and this fails.
  test("a changed amount or direction leaves the trade button off, with no quote, until its own read lands", async ({ page }) => {
    await openPools(page, "on", "/pools?all=1", { wallet: true });
    const foo = page.getByTestId("unlisted-row").filter({ hasText: "FOO" }).first();
    await foo.getByTestId("unlisted-trade").click();
    const panel = page.getByTestId("unlisted-trade-row").getByTestId("trade-my-pool");
    await panel.getByTestId("trade-amount").fill("1");
    await expect(panel.getByTestId("trade-quote")).toBeVisible({ timeout: 20_000 });
    await expect(panel.getByTestId("trade-btn")).toBeEnabled();
    const firstQuote = await panel.getByTestId("trade-quote").innerText();
    // Every later pool read is slow, so the window after a change is long.
    await page.route((u) => u.pathname === "/rpc", async (route) => { await new Promise((r) => setTimeout(r, 2500)); await route.continue().catch(() => {}); });
    await panel.getByTestId("trade-amount").fill("100");
    await expect(panel.getByTestId("trade-btn")).toBeDisabled({ timeout: 200 });
    await expect(panel.getByTestId("trade-btn")).toHaveText("Getting price…", { timeout: 200 });
    await expect(panel.getByTestId("trade-quote")).toHaveCount(0, { timeout: 200 });
    // still off through the debounce and the slow read
    await page.waitForTimeout(1200);
    await expect(panel.getByTestId("trade-btn")).toBeDisabled({ timeout: 50 });
    await expect(panel.getByTestId("trade-quote")).toHaveCount(0, { timeout: 50 });
    // the read for 100 lands: a quote for 100, and the button is on
    await expect(panel.getByTestId("trade-quote")).toBeVisible({ timeout: 20_000 });
    await expect(panel.getByTestId("trade-btn")).toBeEnabled();
    expect(await panel.getByTestId("trade-quote").innerText()).not.toEqual(firstQuote);
    // flipping the direction drops it too
    await panel.getByTestId("trade-flip").click();
    await expect(panel.getByTestId("trade-btn")).toBeDisabled({ timeout: 200 });
    await expect(panel.getByTestId("trade-quote")).toHaveCount(0, { timeout: 200 });
  });
});

// ---- call sites of the inline trade (lib/myPoolTrade.ts tradeMyPool): the pure helpers are unit tested; these fail if the call is taken out of the trade ----
const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const TOKEN_PROGRAM = CLASSIC;
const EVM_ADDR = "0x1111222233334444555566667777888899990000";
const EVM_SCRIPT = `(() => { window.__sentTxs = [];
  window.ethereum = { isMetaMask: true, request: async ({ method, params }) => {
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return ['${EVM_ADDR}'];
    if (method === 'eth_chainId') return '0x30D4A'; if (method === 'net_version') return '200010';
    if (method === 'eth_maxPriorityFeePerGas' || method === 'eth_gasPrice') return '0x0';
    if (method === 'eth_blockNumber') return '0x10'; if (method === 'eth_getTransactionCount') return '0x0';
    if (method === 'eth_sendTransaction') { window.__sentTxs.push(params[0]); return '0x' + 'ab'.repeat(32); }
    return null; }, on: () => {}, removeListener: () => {} }; })();`;

interface UserRpc { tokens: Record<string, string>; sent: string[]; landed: boolean }
// The wallet's own reads (balance, token accounts) and the send path are answered here; every read of the pool's accounts goes on to the stub chain.
async function mockUserRpc(page: Page, st: UserRpc) {
  await page.route((u) => u.pathname === "/rpc", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { id: number; method: string; params: unknown[] };
    const ok = (result: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result }) });
    switch (body.method) {
      case "getBalance": return ok({ context: { slot: 1 }, value: 5_000_000_000 });
      case "getTokenAccountBalance": {
        const amount = st.tokens[String(body.params[0])];
        if (amount === undefined) return route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32602, message: "Invalid param: could not find account" } }) });
        return ok({ context: { slot: 1 }, value: { amount, decimals: 6, uiAmount: 0, uiAmountString: "0" } });
      }
      case "getLatestBlockhash": return ok({ context: { slot: 1 }, value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1_000 } });
      case "simulateTransaction": return ok({ context: { slot: 1 }, value: { err: null, unitsConsumed: 30_000, logs: [] } });
      case "getRecentPrioritizationFees": return ok([]);
      case "getBlockHeight": return ok(900);
      case "sendTransaction": {
        const b64 = (body.params as string[])[0];
        st.sent.push(b64); st.landed = true;
        const bytes = Buffer.from(b64, "base64");
        return ok(getBase58Decoder().decode(bytes.subarray(bytes.length - 64)));
      }
      case "getSignatureStatuses": return ok({ context: { slot: 1 }, value: [st.landed ? { slot: 2, confirmations: null, err: null, confirmationStatus: "confirmed" } : null] });
      default: return route.fallback();
    }
  });
}

test.describe("open-pools: the inline trade runs the shared prep and the pre-prompt check", () => {
  test.setTimeout(120_000);

  // Guards tradeMyPool's call of swapPrepIxs: paying plain SOL needs the wSOL account, the exact wrap and SyncNative in the same transaction as the swap.
  test("Solana lane: paying SOL, the one transaction is ensure accounts, wrap exactly the amount, SyncNative, then the swap", async ({ page }) => {
    const kp = Keypair.generate();
    const st: UserRpc = { tokens: {}, sent: [], landed: false };
    await serve(page, "on");
    await mockUserRpc(page, st);
    await injectSolWallet(page, kp);
    await page.goto(`/pools/${t030.swapState}`);
    await connectWallet(page, "solana");
    const panel = page.getByTestId("open-pool-trade");
    await expect(panel).toBeVisible({ timeout: 20_000 });
    await panel.getByTestId("trade-flip").click(); // the pool is FOO / SOL: pay SOL, receive FOO
    await panel.getByTestId("trade-amount").fill("0.5");
    await expect(panel.getByTestId("trade-quote")).toBeVisible({ timeout: 20_000 });
    await panel.getByTestId("trade-btn").click();
    await panel.getByTestId("trade-confirm").click();
    await expect.poll(() => st.sent.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
    const tx = getTransactionDecoder().decode(Buffer.from(st.sent[0], "base64"));
    const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes) as unknown as {
      staticAccounts: string[]; instructionHeaders: { programAccountIndex: number }[]; instructionPayloads: { instructionData: Uint8Array }[];
    };
    const progs = msg.instructionHeaders.map((i) => msg.staticAccounts[i.programAccountIndex]);
    const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
    // [ensure wSOL account, ensure FOO account (ATA program), System transfer, SyncNative (Token), Swap (dex program), CloseAccount of the wSOL account (Token)]
    expect(progs).toEqual([ATA_PROGRAM, ATA_PROGRAM, SYSTEM_PROGRAM, TOKEN_PROGRAM, t030.program, TOKEN_PROGRAM]);
    expect(msg.staticAccounts).toContain(getAssociatedTokenAddressSync(NATIVE_MINT, kp.publicKey).toBase58());
    const transfer = Buffer.from(msg.instructionPayloads[2].instructionData);
    expect(transfer.readUInt32LE(0)).toBe(2); // SystemProgram.transfer
    expect(transfer.readBigUInt64LE(4)).toBe(500_000_000n); // exactly the 0.5 SOL paid, from plain SOL
    expect(Array.from(msg.instructionPayloads[3].instructionData)).toEqual([17]); // SyncNative
    expect(Array.from(msg.instructionPayloads[4].instructionData)[0]).toBe(1); // the swap
    expect(Array.from(msg.instructionPayloads[5].instructionData)).toEqual([9]); // CloseAccount, last: the leftover of the wrap comes back as plain SOL
  });

  // A small output reads in significant digits (fmtSig), never "0": 0.00001 FOO is a few thousand raw units of the 9-decimal SOL.
  test("a tiny output is shown in significant digits, not as 0", async ({ page }) => {
    const kp = Keypair.generate();
    const st: UserRpc = { tokens: {}, sent: [], landed: false };
    await serve(page, "on");
    await mockUserRpc(page, st);
    await injectSolWallet(page, kp);
    await page.goto(`/pools/${t030.swapState}`);
    await connectWallet(page, "solana");
    const panel = page.getByTestId("open-pool-trade");
    await expect(panel).toBeVisible({ timeout: 20_000 });
    st.tokens[getAssociatedTokenAddressSync(new PublicKey(FOO), kp.publicKey, true).toBase58()] = "5000000";
    await panel.getByTestId("trade-amount").fill("0.00001");
    const quote = panel.getByTestId("trade-quote");
    await expect(quote).toBeVisible({ timeout: 20_000 });
    const text = await quote.innerText();
    expect(text).not.toMatch(/≈ 0 SOL/);
    expect(text).not.toMatch(/min 0 /);
    expect(text).toMatch(/≈ 0\.0\d*[1-9]\d* SOL · min 0\.0\d*[1-9]\d* /);
    await panel.getByTestId("trade-btn").click();
    await panel.getByTestId("trade-confirm").click();
    await expect(panel.getByTestId("trade-status")).toContainText(/Swapped 0\.00001 FOO → ~0\.0\d*[1-9]\d* SOL/, { timeout: 30_000 });
  });

  // Guards tradeMyPool's call of precheckEvmCalls: an EVM wallet that cannot pay is stopped with the reason before the first wallet prompt; one that can pay is asked.
  test("EVM lane: a wallet short of the input token is stopped before any prompt; funded, the same trade prompts", async ({ page }) => {
    const cfg = chainCfg as { romeEvmProgramId: string };
    const st: UserRpc = { tokens: {}, sent: [], landed: false };
    await serve(page, "on");
    await mockEvmRpc(page, { gasBalanceWei: 10n ** 18n, baseFeeWei: 10n * 10n ** 9n });
    await mockUserRpc(page, st);
    await page.addInitScript(EVM_SCRIPT);
    await page.goto(`/pools/${t030.swapState}`);
    await connectWallet(page, "evm");
    const panel = page.getByTestId("open-pool-trade");
    await expect(panel).toBeVisible({ timeout: 20_000 });
    await panel.getByTestId("trade-amount").fill("1"); // 1 FOO; the wallet's account holds none
    await expect(panel.getByTestId("trade-quote")).toBeVisible({ timeout: 20_000 });
    const sentCount = () => page.evaluate(() => (window as unknown as { __sentTxs: unknown[] }).__sentTxs.length);
    await panel.getByTestId("trade-btn").click();
    await panel.getByTestId("trade-confirm").click();
    await expect(panel.getByTestId("trade-status")).toContainText("Not enough FOO", { timeout: 20_000 });
    expect(await sentCount()).toBe(0);
    // funded: the account holds 5 FOO (6 decimals), and the same trade reaches the wallet
    const pda = evmPdaFor(EVM_ADDR, cfg.romeEvmProgramId);
    st.tokens[getAssociatedTokenAddressSync(new PublicKey(FOO), pda, true).toBase58()] = "5000000";
    await panel.getByTestId("trade-btn").click();
    await panel.getByTestId("trade-confirm").click();
    await expect.poll(sentCount, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
  });
});

test.describe("open-pools switch off", () => {
  test.setTimeout(90_000);

  test("the Pools table has no open pool, no Show all, and no request asks for one", async ({ page }) => {
    const seen = await openPools(page, "off");
    await expect(page.getByTestId("pool-row").first()).toBeVisible();
    await expect(page.getByTestId("open-pool-marker")).toHaveCount(0);
    await expect(page.getByTestId("pools-show-all")).toHaveCount(0);
    await expect(rowOf(page, "ZED")).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(seen.pools.filter((s) => s.includes("open=1") || s.includes("all=1"))).toEqual([]);
  });

  test("?all=1 does nothing, and an open pool's address is not a pool", async ({ page }) => {
    const seen = await openPools(page, "off", "/pools?all=1");
    await expect(page.getByTestId("pool-row").first()).toBeVisible();
    await expect(page.getByTestId("unlisted-row")).toHaveCount(0);
    await page.goto(`/pools/${ZED_POOL}`);
    await expect(page.getByText("This pool does not exist.")).toBeVisible({ timeout: 20_000 });
    expect(seen.pools.filter((s) => s.includes("open=1") || s.includes("all=1"))).toEqual([]);
  });
});

test.describe("the EVM builder takes the pinned pool", () => {
  const evmRow = (swapState: string) => ({
    ...row({}), pairId: `${ZED}-${sol}`, pairName: "ZED / SOL", poolId: -2, listed: true, swapState, mintA: ZED, mintB: sol, vaultA: pk(31), vaultB: pk(32), symbolA: "ZED", symbolB: "SOL",
    reserveA: "1", reserveB: "1", tokenA: facts(ZED, "ZED", { verified: true }), tokenB: solFacts(), listing: { status: "listed", reason: null, tvlUsd: 1 },
  });
  const EOA = "0x1111222233334444555566667777888899990000";
  const params = (expectSwapState?: string) => ({ chain: chainCfg as never, eoa: EOA, dir: "AtoB" as const, mode: "exactIn" as const, tier: "0.30%", pairId: `${ZED}-${sol}`, amountIn: 1n, minOut: 0n, expectSwapState });

  test.afterEach(() => { resetBook(); });

  test("a pool that takes the reviewed pool's place after the review is refused by every lookup of the EVM flow; with no pin it was swapped through", async () => {
    const cfg = chainCfg as { chainId: string; dex: { dexProgram: string } };
    setBook(cfg.chainId, [evmRow(ZED_POOL)], null, cfg.dex.dexProgram);
    // the reviewed pool: found
    await expect(evmSwapCalldata(params(ZED_POOL))).resolves.toMatch(/^0x/);
    // the book moves: another pool is at the same (pair, tier)
    setBook(cfg.chainId, [evmRow(pk(22))], null, cfg.dex.dexProgram);
    await expect(evmSwapCalldata(params(undefined))).resolves.toMatch(/^0x/); // without the pin the builder would trade through pk(22)
    await expect(evmSwapCalldata(params(ZED_POOL))).rejects.toThrow(POOL_NOT_FOUND_TEXT);
    await expect(missingAtas(cfg as never, EOA, "swap", "AtoB", "0.30%", `${ZED}-${sol}`, ZED_POOL)).rejects.toThrow(POOL_NOT_FOUND_TEXT);
    await expect(precheckEvmSwap({ ...params(ZED_POOL), inputSymbol: "ZED", inputDecimals: 6 } as never)).rejects.toThrow(POOL_NOT_FOUND_TEXT);
  });
});

// A pool added to "Pools you created" (Find a pool) is not in the list the page shows, so its trade is the one under that section: it takes the same review as every open pool.
test.describe("Pools you created: the trade of a found pool is reviewed", () => {
  test.setTimeout(90_000);
  const entry = (t: CfgTier, symbolA: string, mintA: string) => ({
    kind: "simple", pool: t.swapState, program: t.program, mintA, mintB: sol, symbolA, symbolB: "SOL", decimalsA: 6, decimalsB: 9, vaultA: t.vaultA, vaultB: t.vaultB, feeBps: 30, tier: t.tier, createdSig: "", createdAt: 1,
  });
  const device = async (page: Page, e: object) => { await page.addInitScript((v) => { window.localStorage.setItem("rome-dex:my-pools", v); }, JSON.stringify([e])); };

  test("an unlisted pool with an unverified token shows its tag on the row and asks for Swap anyway before any send", async ({ page }) => {
    const sends: string[] = [];
    page.on("request", (r) => { if (new URL(r.url()).pathname === "/rpc") { const m = JSON.parse(r.postData() ?? "{}").method; if (m === "simulateTransaction" || m === "sendTransaction") sends.push(m); } });
    await device(page, entry(t030, "FOO", FOO));
    await openPools(page, "on", "/pools", { wallet: true, hideConfigured: [t030.swapState] });
    const mine = page.getByTestId("my-pool-row");
    await expect(mine).toHaveCount(1);
    await expect(mine.getByTestId("row-tag-unverified")).toHaveText("Unverified", { timeout: 20_000 });
    await mine.getByTestId("my-pool-trade").click();
    const panel = page.getByTestId("my-pool-trade-row").getByTestId("trade-my-pool");
    await expect(panel).toBeVisible({ timeout: 20_000 });
    await panel.getByTestId("trade-amount").fill("1");
    await expect(panel.getByTestId("trade-quote")).toBeVisible({ timeout: 20_000 });
    await panel.getByTestId("trade-btn").click();
    await expect(panel.getByTestId("trade-review")).toBeVisible();
    await expect(panel.getByTestId("review-token-in-tag")).toHaveText("Unverified");
    await expect(panel.getByTestId("review-token-in-address")).toHaveText(FOO);
    await expect(panel.getByTestId("trade-confirm")).toHaveText("Swap anyway");
    expect(sends).toEqual([]);
  });

  test("a configured pool on the device list keeps the plain trade (no review)", async ({ page }) => {
    await device(page, entry(t100, "USDC", usdc));
    await openPools(page, "on", "/pools", { wallet: true });
    const mine = page.getByTestId("my-pool-row");
    await expect(mine).toHaveCount(1);
    await mine.getByTestId("my-pool-trade").click();
    const panel = page.getByTestId("my-pool-trade-row").getByTestId("trade-my-pool");
    await expect(panel).toBeVisible({ timeout: 20_000 });
    await panel.getByTestId("trade-amount").fill("1");
    await expect(panel.getByTestId("trade-quote")).toBeVisible({ timeout: 20_000 });
    await expect(panel.getByTestId("trade-btn")).toBeEnabled();
    await expect(panel.getByTestId("trade-review")).toHaveCount(0);
    await expect(mine.locator('[data-testid^="row-tag"]')).toHaveCount(0);
  });
});

// A CONCENTRATED pool of the device list: anyone can create one, and Find a pool adds any initialized one at its canonical address, so only a pool the chain's config names keeps
// the plain path. Another is reviewed like a simple one: Swap anyway with each token's facts, tags on the row, before any send. The stub serves this pool on chain; the test
// has the chain list leave it out of the config (the app reads the list from /api/chains), which is what a pool a stranger created is.
test.describe("Pools you created: a concentrated pool the chain does not configure is reviewed", () => {
  test.setTimeout(90_000);
  const centry = () => ({
    kind: "clmm", pool: clmmCfg.pool, program: clmmCfg.program, mintA: clmmCfg.mint0, mintB: clmmCfg.mint1, symbolA: "tRDA", symbolB: "tRDB",
    decimalsA: clmmCfg.decimals0, decimalsB: clmmCfg.decimals1, vaultA: clmmCfg.vault0, vaultB: clmmCfg.vault1, feeBps: 30, tier: "0.30%", createdSig: "", createdAt: 1,
  });
  const device = async (page: Page, e: object) => { await page.addInitScript((v) => { window.localStorage.setItem("rome-dex:my-pools", v); }, JSON.stringify([e])); };
  const sendsOf = (page: Page) => {
    const sends: string[] = [];
    page.on("request", (r) => { if (new URL(r.url()).pathname === "/rpc") { const m = JSON.parse(r.postData() ?? "{}").method; if (m === "simulateTransaction" || m === "sendTransaction") sends.push(m); } });
    return sends;
  };
  const quote = async (page: Page) => {
    const mine = page.getByTestId("my-pool-row");
    await expect(mine).toHaveCount(1);
    await mine.getByTestId("my-pool-trade").click();
    const panel = page.getByTestId("my-pool-trade-row").getByTestId("trade-my-pool");
    await expect(panel).toBeVisible({ timeout: 20_000 });
    await panel.getByTestId("trade-amount").fill("1");
    await expect(panel.getByTestId("trade-quote")).toBeVisible({ timeout: 20_000 });
    return { mine, panel };
  };

  test("a found concentrated pool the config does not name shows its tags and asks Swap anyway before any send", async ({ page }) => {
    await page.route((u) => u.pathname === "/api/chains", async (route) => {
      const res = await route.fetch({ maxRetries: 3 });
      const body = await res.json();
      for (const c of body) if (c.chainId === "200010" && c.clmm) c.clmm.pools = [];
      await route.fulfill({ response: res, json: body });
    });
    const sends = sendsOf(page);
    await device(page, centry());
    await openPools(page, "on", "/pools", { wallet: true });
    const { mine, panel } = await quote(page);
    await expect(mine.getByTestId("row-tag-unverified")).toHaveText("Unverified", { timeout: 20_000 });
    await panel.getByTestId("trade-btn").click();
    await expect(panel.getByTestId("trade-review")).toBeVisible();
    await expect(panel.getByTestId("review-token-in-tag")).toHaveText("Unverified");
    await expect(panel.getByTestId("review-token-in-address")).toHaveText(clmmCfg.mint0);
    await expect(panel.getByTestId("trade-confirm")).toHaveText("Swap anyway");
    expect(sends).toEqual([]);
  });

  test("the same pool, named by the chain's config, keeps the plain trade (no review, no tags)", async ({ page }) => {
    await device(page, centry());
    await openPools(page, "on", "/pools", { wallet: true });
    const { mine, panel } = await quote(page);
    await expect(panel.getByTestId("trade-btn")).toBeEnabled();
    await expect(panel.getByTestId("trade-review")).toHaveCount(0);
    await expect(mine.locator('[data-testid^="row-tag"]')).toHaveCount(0);
  });
});
