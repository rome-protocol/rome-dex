/**
 * open-pools-swap.spec.ts — open pools on the swap card, against the stub server with a stubbed pool book.
 *   - the switch on: a listed open pool is a market of the card and quotes; Show all adds an unlisted pool with its "Unverified" label; a look-alike shows its
 *     "Look-alike" tag with a short address; the review shows the token's address and its facts, and its button reads "Swap anyway"; a Token-2022 pool is
 *     listed as not tradeable, with its reason, and cannot be picked
 *   - the switch off: none of it, and no request asks for open pools
 * /api/env, /api/pools, /api/tiers, /api/token and the wallet reads of /rpc are answered here; an unlisted pool is quoted from its (stub) accounts: the book
 * names the accounts of two configured pools under other tokens, so the live read of the card finds real fixtures.
 * Screenshots (both looks, 1440 and 390 wide) go to $OPEN_POOLS_SHOTS when it is set; run with E2E_THEME=on for them.
 */
import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { guardContext, HERMETIC } from "./hermetic";
import { Keypair, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ethers } from "ethers";
import { connectWallet } from "./helpers";
import { injectSolWallet } from "./testWallets";
import { hashWallet } from "../lib/features.mjs";

const SHOTS = process.env.OPEN_POOLS_SHOTS;
const CLASSIC = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const T22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const pk = (n: number) => new PublicKey(Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? n : 9))).toBase58();
const short = (m: string) => `${m.slice(0, 4)}…${m.slice(-4)}`;

const ZED = pk(11), FOO = pk(12), LOOK = pk(13), WEIRD = pk(14), BAR = pk(15);
interface CfgTier { tier: string; swapState: string; vaultA: string; vaultB: string; mintA: string; mintB: string; program: string; authority: string; poolMint: string }
let usdc = "", sol = "", t005!: CfgTier, t030!: CfgTier, t100!: CfgTier, evmRpcHost = "";

const facts = (mint: string, symbol: string, over: Record<string, unknown> = {}) => ({ mint, symbol, name: null, decimals: 6, tokenProgram: CLASSIC, verified: false, lookalikeOf: null, configured: false, ...over });
const row = (over: Record<string, unknown>) => ({
  pairName: "", poolId: -1, tier: "0.30%", bps: 30, program: t030.program, reserveA: "1000000", reserveB: "1000000000", lpSupply: "1", feesAccruedA: "0", feesAccruedB: "0",
  decimalsA: 6, decimalsB: 9, source: "open", listed: true, routable: true, authority: t030.authority, poolMint: t030.poolMint,
  feeTradeNum: 25, feeTradeDen: 10000, feeOwnerNum: 5, feeOwnerDen: 10000, creator: pk(99), ...over,
});
const solFacts = () => facts(sol, "SOL", { decimals: 9, verified: true, configured: true });

// The pool book the stub serves. Listed: ZED / SOL (both verified, quoted by the stubbed /api/tiers). Unlisted: FOO / SOL (FOO unverified), a look-alike of USDC,
// and a Token-2022 pool. The two quotable unlisted pools carry the accounts of the configured 0.30% and 0.05% pools, which the stub chain serves.
function book(twin = false) {
  const listed = row({
    pairId: `${ZED}-${sol}`, pairName: "ZED / SOL", swapState: pk(21), mintA: ZED, mintB: sol, vaultA: pk(31), vaultB: pk(32), symbolA: "ZED", symbolB: "SOL", symbols: { A: "ZED", B: "SOL" },
    tokenA: facts(ZED, "ZED", { verified: true }), tokenB: solFacts(), listing: { status: "listed", reason: null, tvlUsd: 125000 },
  });
  const unverified = row({
    pairId: `${FOO}-${sol}`, pairName: "FOO / SOL", listed: false, swapState: t030.swapState, mintA: FOO, mintB: sol, vaultA: t030.vaultA, vaultB: t030.vaultB, symbolA: "FOO", symbolB: "SOL",
    tokenA: facts(FOO, "FOO"), tokenB: solFacts(), listing: { status: "unlisted", reason: "token not verified", tvlUsd: null },
  });
  // Unlisted, yet both tokens are verified (BAR is, SOL is configured): the pool is shown only under Show all.
  const verifiedUnlisted = row({
    pairId: `${BAR}-${sol}`, pairName: "BAR / SOL", listed: false, tier: "1.00%", bps: 100, swapState: t100.swapState, mintA: BAR, mintB: sol, vaultA: t100.vaultA, vaultB: t100.vaultB, poolMint: t100.poolMint, authority: t100.authority, symbolA: "BAR", symbolB: "SOL",
    tokenA: facts(BAR, "BAR", { verified: true }), tokenB: solFacts(), listing: { status: "unlisted", reason: "TVL below the floor", tvlUsd: 10 },
  });
  const lookSym = `USDC (${short(LOOK)})`;
  const look = row({
    pairId: `${LOOK}-${sol}`, pairName: `${lookSym} / SOL`, listed: false, tier: "0.05%", bps: 5, swapState: t005.swapState, mintA: LOOK, mintB: sol, vaultA: t005.vaultA, vaultB: t005.vaultB,
    symbolA: lookSym, symbolB: "SOL", tokenA: facts(LOOK, lookSym, { lookalikeOf: usdc }), tokenB: solFacts(), listing: { status: "unlisted", reason: "token not verified", tvlUsd: null },
  });
  const t22 = row({
    pairId: `${WEIRD}-${sol}`, pairName: "WEIRD / SOL", listed: false, routable: false, swapState: pk(23), mintA: WEIRD, mintB: sol, vaultA: null, vaultB: null, symbolA: "WEIRD", symbolB: "SOL",
    tokenA: facts(WEIRD, "WEIRD", { tokenProgram: T22 }), tokenB: solFacts(), listing: { status: "unlisted", reason: "token not verified", tvlUsd: null },
  });
  // The 0.05% pool of the same market (a second open pool for the pair, so the card has a fee tier to pick).
  const zedTwin = row({
    pairId: `${ZED}-${sol}`, pairName: "ZED / SOL", tier: "0.05%", bps: 5, swapState: pk(22), mintA: ZED, mintB: sol, vaultA: pk(33), vaultB: pk(34), symbolA: "ZED", symbolB: "SOL", symbols: { A: "ZED", B: "SOL" },
    tokenA: facts(ZED, "ZED", { verified: true }), tokenB: solFacts(), listing: { status: "listed", reason: null, tvlUsd: 90000 },
  });
  return { listed: twin ? [listed, zedTwin] : [listed], unlisted: [unverified, look, t22, verifiedUnlisted] };
}

interface Seen { pools: string[]; tiers: string[] }

// `mode` is the open-pools switch as /api/env says it: "on", "off", or the team list. The stub book answers what the request asks for (open=1, all=1); whether the
// client asks is what the tests check.
type Mode = "on" | "off" | { wallets: string[] };

// `scene` (optional, changed by the test while it runs): twin = the book has the 0.05% pool of ZED / SOL; namesTwin = /api/tiers lists that tier; best = the tier it names as best.
interface Scene { twin: boolean; namesTwin: boolean; best: string }
async function serve(page: Page, mode: Mode, opts: { leakOpenWhenOff?: boolean; gone?: { v: boolean }; scene?: Scene } = {}): Promise<Seen> {
  const seen: Seen = { pools: [], tiers: [] };
  await page.route((u) => u.pathname === "/api/env", async (route) => {
    const res = await route.fetch({ maxRetries: 3 });
    const body = await res.json();
    body.features = { ...body.features, "open-pools": mode };
    await route.fulfill({ response: res, json: body });
  });
  await page.route((u) => u.pathname === "/api/pools", async (route) => {
    const u = new URL(route.request().url());
    seen.pools.push(u.search);
    const res = await route.fetch({ maxRetries: 3 });
    const body = await res.json();
    const b = book(opts.scene?.twin ?? false);
    for (const r of [...b.listed, ...b.unlisted] as unknown as { listing: { tvlUsd: number | null } }[]) if (r.listing.tvlUsd != null) r.listing.tvlUsd += seen.pools.length; // TVL moves with every read, as it does on the site
    const wantListed = mode !== "off" ? u.searchParams.get("open") === "1" || u.searchParams.get("all") === "1" : !!opts.leakOpenWhenOff;
    const wantAll = mode !== "off" ? u.searchParams.get("all") === "1" : !!opts.leakOpenWhenOff;
    if (wantListed && !opts.gone?.v) body.pools = [...body.pools, ...b.listed]; // gone.v: the listed open pool has left the book
    if (wantAll) { body.pools = [...body.pools, ...b.unlisted]; body.unlisted = { total: b.unlisted.length, limit: 200, offset: 0, returned: b.unlisted.length }; }
    await route.fulfill({ response: res, json: body });
  });
  await page.route((u) => u.pathname === "/api/tiers", async (route) => {
    const u = new URL(route.request().url());
    seen.tiers.push(u.search);
    if (u.searchParams.get("pairId") !== `${ZED}-${sol}`) return route.fallback();
    const dir = u.searchParams.get("dir") ?? "AtoB";
    const inRaw = u.searchParams.get("amountIn"), outRaw = u.searchParams.get("amountOut");
    const spot = dir === "AtoB" ? 1000 : 1 / 1000;
    const amountIn = inRaw != null ? BigInt(inRaw) : BigInt(Math.ceil(Number(outRaw) / spot));
    const amountOut = inRaw != null ? BigInt(Math.floor(Number(inRaw) * spot)) : BigInt(outRaw!);
    const sc = opts.scene;
    const best = sc?.best ?? "0.30%";
    const tierRow = (tier: string, bps: number, swapState: string) => ({ tier, bps, swapState, spotPrice: spot, amountIn: amountIn.toString(), amountOut: amountOut.toString(), feePaid: ((amountIn * BigInt(bps)) / 10_000n).toString(), isBest: tier === best, source: "open" });
    const rows = [tierRow("0.30%", 30, pk(21)), ...(sc?.namesTwin ? [tierRow("0.05%", 5, pk(22))] : [])];
    await route.fulfill({
      json: {
        pairId: `${ZED}-${sol}`, dir, mode: inRaw != null ? "exactIn" : "exactOut", bestTier: best, bestSwapState: best === "0.05%" ? pk(22) : pk(21),
        tiers: best === "0.05%" && !sc?.namesTwin ? [tierRow("0.05%", 5, pk(22))] : rows,
        decimalsA: 6, decimalsB: 9, symbolA: "ZED", symbolB: "SOL",
      },
    });
  });
  // Tokens the stub chain does not know: no identity, no logo, and no call to an outside list.
  await page.route((u) => u.pathname === "/api/token" || u.pathname === "/api/token/logo", (route) => route.fulfill({ status: 404, json: { error: "not a token" } }));
  return seen;
}

async function mockWalletReads(page: Page, usdcAta: string) {
  await page.route((u) => u.pathname === "/rpc", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { id: number; method: string; params: unknown[] };
    if (body.method !== "getBalance" && body.method !== "getTokenAccountBalance") return route.fallback(); // the pools' accounts come from the stub chain
    const ok = (result: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result }) });
    if (body.method === "getBalance") return ok({ context: { slot: 1 }, value: 5_000_000_000 });
    if (String(body.params[0]) === usdcAta) return ok({ context: { slot: 1 }, value: { amount: "1000000000000", decimals: 6, uiAmount: 0, uiAmountString: "0" } });
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32602, message: "Invalid param: could not find account" } }) });
  });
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
  const chains = (await (await request.get("/api/chains", { maxRetries: 3 })).json()) as { chainId: string; dex: { tiers: (CfgTier & { pairId: string })[] } }[];
  const tiers = chains.find((c) => c.chainId === "200010")!.dex.tiers.filter((t) => t.pairId === "USDC-SOL");
  t005 = tiers.find((t) => t.tier === "0.05%")!;
  t030 = tiers.find((t) => t.tier === "0.30%")!;
  t100 = tiers.find((t) => t.tier === "1.00%")!;
  usdc = t030.mintA; sol = t030.mintB;
  evmRpcHost = new URL((chains.find((c) => c.chainId === "200010") as unknown as { evmRpc: string }).evmRpc).hostname;
});

// A read of the pool book can still be in flight when a test ends: its stub answer is not awaited.
test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: "ignoreErrors" }); });

async function open(page: Page, mode: Mode, opts: { leakOpenWhenOff?: boolean; wallet?: boolean; gone?: { v: boolean } } = {}) {
  const seen = await serve(page, mode, opts);
  if (opts.wallet) {
    const kp = Keypair.generate();
    await injectSolWallet(page, kp);
    await mockWalletReads(page, getAssociatedTokenAddressSync(new PublicKey(usdc), kp.publicKey, true).toBase58());
  }
  await page.goto("/");
  await expect(page.getByTestId("swap-panel")).toBeVisible();
  if (opts.wallet) await connectWallet(page, "solana");
  return seen;
}

// The send path of both lanes, answered here (nothing leaves the machine): the Solana lane's simulation is recorded, and so is every EVM gas estimate.
const ETH_SCRIPT = `window.ethereum = { isMetaMask: true, request: async ({ method }) => {
  if (method === 'eth_requestAccounts' || method === 'eth_accounts') return ['0x1111222233334444555566667777888899990000'];
  if (method === 'eth_chainId') return '0x30D2A'; if (method === 'net_version') return '200010';
  if (method === 'eth_maxPriorityFeePerGas' || method === 'eth_gasPrice') return '0x0'; return null; }, on: () => {}, removeListener: () => {} };`;

async function mockSendPath(page: Page) {
  const sent = { simulated: [] as string[], estimates: [] as string[] };
  await page.route((u) => u.pathname === "/rpc", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { id: number; method: string; params: unknown[] };
    const ok = (result: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result }) });
    const acct = { data: [Buffer.alloc(165).toString("base64"), "base64"], executable: false, lamports: 2039280, owner: CLASSIC, rentEpoch: 0, space: 165 };
    switch (body.method) {
      case "getBalance": return ok({ context: { slot: 1 }, value: 5_000_000_000 });
      case "getTokenAccountBalance": return ok({ context: { slot: 1 }, value: { amount: "1000000000000", decimals: 6, uiAmount: 0, uiAmountString: "0" } });
      case "getMultipleAccounts": return ok({ context: { slot: 1 }, value: (body.params[0] as string[]).map(() => acct) });
      case "getLatestBlockhash": return ok({ context: { slot: 1 }, value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1000 } });
      case "simulateTransaction": sent.simulated.push(String(body.params[0])); return ok({ context: { slot: 1 }, value: { err: null, unitsConsumed: 100000, logs: [] } });
      case "getRecentPrioritizationFees": return ok([]);
      case "getBlockHeight": return ok(900);
      case "sendTransaction": return route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32002, message: "stop here" } }) });
      case "getSignatureStatuses": return ok({ context: { slot: 1 }, value: [{ slot: 1, confirmations: null, err: null, confirmationStatus: "confirmed" }] });
      default: return route.fallback();
    }
  });
  await page.route((u) => u.hostname === evmRpcHost, async (route) => {
    const b = route.request().postDataJSON() as { id?: number; method: string; params: { data: string }[] };
    const id = b?.id ?? 1;
    const r = (result: unknown) => route.fulfill({ json: { jsonrpc: "2.0", id, result } });
    switch (b?.method) {
      case "eth_estimateGas": sent.estimates.push(b.params[0].data); return r("0x186a0");
      case "eth_getBalance": return r("0x" + (10n * 10n ** 18n).toString(16));
      case "eth_getBlockByNumber": return r({ baseFeePerGas: "0x3e8" });
      case "eth_chainId": return r("0x30d2a");
      case "eth_maxPriorityFeePerGas": case "eth_gasPrice": return r("0x0");
      case "eth_blockNumber": return r("0x10");
      default: return route.fulfill({ json: { jsonrpc: "2.0", id, error: { code: -32601, message: "stubbed" } } });
    }
  });
  return sent;
}

const invokeIface = new ethers.Interface(["function invoke(bytes32 program,(bytes32,bool,bool)[] accounts,bytes data)"]);
const b58 = (hex: string) => new PublicKey(Buffer.from(hex.slice(2), "hex")).toBase58();

const openMarketList = async (page: Page) => { await page.getByTestId("market-select").click(); await expect(page.getByTestId("pair-modal")).toBeVisible(); };

test.describe("open-pools switch on", () => {
  test.setTimeout(90_000);

  test("a listed open pool is a market of the card and quotes", async ({ page }) => {
    const seen = await open(page, "on");
    await openMarketList(page);
    const option = page.getByTestId(`pair-option-${ZED}-${sol}`);
    await expect(option).toBeVisible();
    await expect(option).toContainText("ZED / SOL");
    await expect(page.getByTestId(`pair-source-${ZED}-${sol}`)).toHaveText(`Open pool · ${short(pk(21))}`);
    await expect(page.getByTestId(`pair-tag-a-${ZED}-${sol}`)).toHaveCount(0); // both tokens verified: no tag
    await page.setViewportSize({ width: 390, height: 844 }); // phone: the short address stays on one line
    const addrLines = await page.getByTestId(`pair-source-${ZED}-${sol}`).locator("span").evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size; });
    expect(addrLines).toBe(1);
    await page.setViewportSize({ width: 1280, height: 800 });
    await look(page, "market-list");
    await option.click();
    await expect(page.getByTestId("market-select")).toContainText("ZED / SOL");
    await expect(page.getByTestId("market-open")).toHaveText("Open pool"); // a twin of a configured market has the same name: the card says it is an open pool
    await expect(page.getByTestId("market-tag")).toHaveCount(0); // both tokens verified
    await page.getByTestId("swap-input").fill("1");
    await expect(page.getByTestId("quote-breakdown")).toBeVisible();
    await expect(page.getByTestId("swap-output")).toHaveValue("1"); // 1 ZED (6 dec) at the stubbed rate of 1000 raw out per raw in is 1 SOL (9 dec)
    expect(seen.pools.some((s) => s.includes("open=1"))).toBe(true);
    expect(seen.tiers.some((s) => s.includes("open=1") && s.includes("pairId="))).toBe(true);
  });

  test("Show all reveals an unlisted pool with its Unverified label; the default list does not have it", async ({ page }) => {
    await open(page, "on");
    await openMarketList(page);
    await expect(page.getByTestId(`pair-option-${FOO}-${sol}`)).toHaveCount(0);
    await expect(page.getByTestId("show-all-toggle")).toHaveAttribute("aria-pressed", "false");
    await page.getByTestId("show-all-toggle").click();
    const foo = page.getByTestId(`pair-option-${FOO}-${sol}`);
    await expect(foo).toBeVisible();
    await expect(page.getByTestId(`pair-tag-a-${FOO}-${sol}`)).toHaveText("Unverified");
    await expect(page.getByTestId(`pair-tag-b-${FOO}-${sol}`)).toHaveCount(0); // SOL is configured
    await expect(page.getByTestId(`pair-source-${FOO}-${sol}`)).toContainText("Open pool · Unlisted");
    await expect(page.getByTestId("show-all-toggle")).toHaveAttribute("aria-pressed", "true");
    await look(page, "show-all");
    // Show all off again: the unlisted pool is gone
    await page.getByTestId("show-all-toggle").click();
    await expect(page.getByTestId(`pair-option-${FOO}-${sol}`)).toHaveCount(0);
  });

  test("a look-alike shows its tag, and its short address", async ({ page }) => {
    await open(page, "on");
    await openMarketList(page);
    await page.getByTestId("show-all-toggle").click();
    const id = `${LOOK}-${sol}`;
    await expect(page.getByTestId(`pair-tag-a-${id}`)).toHaveText("Look-alike");
    await expect(page.getByTestId(`pair-option-${id}`)).toContainText(`USDC (${short(LOOK)})`);
    // the token picker names it too
    await page.getByTestId(`pair-option-${id}`).click();
    await page.getByTestId("token-in").click();
    await expect(page.getByTestId(`token-tag-USDC (${short(LOOK)})`)).toHaveText("Look-alike");
    await expect(page.getByTestId(`token-tag-SOL`)).toHaveCount(0);
  });

  test("the token picker tags a token that is not verified; a configured token has no tag", async ({ page }) => {
    await open(page, "on");
    await openMarketList(page);
    await page.getByTestId("show-all-toggle").click();
    await page.getByTestId(`pair-option-${FOO}-${sol}`).click();
    await page.getByTestId("token-in").click();
    await expect(page.getByTestId("token-tag-FOO")).toHaveText("Unverified");
    await expect(page.getByTestId("token-tag-USDC")).toHaveCount(0);
    await expect(page.getByTestId("token-tag-SOL")).toHaveCount(0);
  });

  test("the review shows the token's address and facts, and its button reads Swap anyway", async ({ page }) => {
    await open(page, "on", { wallet: true });
    await openMarketList(page);
    await page.getByTestId("show-all-toggle").click();
    await page.getByTestId(`pair-option-${FOO}-${sol}`).click();
    await expect(page.getByTestId("pill-tag-in")).toHaveText("Unverified"); // under the token pill
    await page.getByTestId("flip-btn").click(); // pay SOL: the wallet holds SOL
    await page.getByTestId("swap-input").fill("0.001");
    await expect(page.getByTestId("quote-breakdown")).toBeVisible({ timeout: 20_000 });
    await look(page, "card-unverified");
    await page.getByTestId("swap-btn").click();
    await expect(page.getByTestId("confirm-modal")).toBeVisible();
    await expect(page.getByTestId("review-token-out")).toBeVisible();
    await expect(page.getByTestId("review-token-out-address")).toHaveText(FOO);
    await expect(page.getByTestId("review-token-out-tag")).toHaveText("Unverified");
    await expect(page.getByTestId("review-token-out-fact").first()).toHaveText("No USD price");
    await expect(page.getByTestId("review-token-in")).toHaveCount(0); // SOL is configured: no facts block
    await expect(page.getByTestId("review-token-out-copy")).toHaveAttribute("aria-label", "Copy FOO address");
    await expect(page.getByTestId("review-token-out-explorer")).toHaveAttribute("href", new RegExp(`/address/${FOO}`));
    await expect(page.getByTestId("confirm-swap-btn")).toHaveText("Swap anyway");
    await expect(page.getByTestId("review-pool")).toHaveText(`Open pool · ${short(t030.swapState)}`);
    // phone: the button label stays on one line
    await page.setViewportSize({ width: 390, height: 844 });
    const lines = await page.getByTestId("confirm-swap-btn").evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size; });
    expect(lines).toBe(1);
    await page.setViewportSize({ width: 1280, height: 800 });
    await look(page, "review-unverified");
  });

  test("the review does not change under the person: a book that moves in TVL only causes no new quote", async ({ page }) => {
    test.setTimeout(120_000);
    const seen = await open(page, "on", { wallet: true });
    await openMarketList(page);
    await page.getByTestId(`pair-option-${ZED}-${sol}`).click();
    await page.getByTestId("flip-btn").click(); // pay SOL: the wallet holds SOL
    await page.getByTestId("swap-input").fill("0.001");
    await expect(page.getByTestId("quote-breakdown")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("swap-btn").click();
    await expect(page.getByTestId("confirm-modal")).toBeVisible();
    const reads = seen.pools.length, quotes = seen.tiers.length;
    await expect.poll(() => seen.pools.length, { timeout: 30_000 }).toBeGreaterThan(reads); // the book is read again (20 s), with another TVL
    await page.waitForTimeout(1000);
    expect(seen.tiers.length).toBe(quotes);
    await expect(page.getByTestId("confirm-modal")).toBeVisible();
  });

  test("a look-alike's review says it has the same symbol as the listed token", async ({ page }) => {
    await open(page, "on", { wallet: true });
    await openMarketList(page);
    await page.getByTestId("show-all-toggle").click();
    await page.getByTestId(`pair-option-${LOOK}-${sol}`).click();
    await page.getByTestId("flip-btn").click();
    await page.getByTestId("swap-input").fill("0.001");
    await expect(page.getByTestId("quote-breakdown")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("swap-btn").click();
    await expect(page.getByTestId("review-token-out-tag")).toHaveText("Look-alike");
    await expect(page.getByTestId("review-token-out-fact").first()).toHaveText("Same symbol as listed USDC. Different token.");
    await expect(page.getByTestId("review-token-out-address")).toHaveText(LOOK);
    await expect(page.getByTestId("confirm-swap-btn")).toHaveText("Swap anyway");
    await look(page, "review-lookalike");
  });


  test("every pool shown only under Show all gets the Swap anyway review with the facts, even when both tokens are verified", async ({ page }) => {
    await open(page, "on", { wallet: true });
    await openMarketList(page);
    await page.getByTestId("show-all-toggle").click();
    await page.getByTestId(`pair-option-${BAR}-${sol}`).click();
    await expect(page.getByTestId("market-select")).toContainText("BAR / SOL");
    await expect(page.getByTestId("market-tag")).toHaveCount(0); // both tokens verified: no token tag
    await page.getByTestId("flip-btn").click();
    await page.getByTestId("swap-input").fill("0.001");
    await expect(page.getByTestId("quote-breakdown")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("swap-btn").click();
    await expect(page.getByTestId("confirm-modal")).toBeVisible();
    await expect(page.getByTestId("confirm-swap-btn")).toHaveText("Swap anyway");
    await expect(page.getByTestId("review-token-out")).toBeVisible(); // BAR: its facts block, with its address
    await expect(page.getByTestId("review-token-out-address")).toHaveText(BAR);
    await expect(page.getByTestId("review-token-out-tag")).toHaveCount(0);
    await expect(page.getByTestId("review-token-in")).toHaveCount(0); // SOL is configured
    await expect(page.getByTestId("review-pool")).toHaveText(`Open pool · ${short(t100.swapState)}`);
    await look(page, "review-unlisted-verified");
  });

  test("the market button's accessible name says it is an open pool and names the token tag", async ({ page }) => {
    await open(page, "on");
    await openMarketList(page);
    await page.getByTestId("show-all-toggle").click();
    await page.getByTestId(`pair-option-${FOO}-${sol}`).click();
    await expect(page.getByTestId("market-select")).toHaveAttribute("aria-label", "Choose the market, now FOO / SOL, open pool, Unverified");
    await openMarketList(page);
    await page.getByTestId(`pair-option-${ZED}-${sol}`).click();
    await expect(page.getByTestId("market-select")).toHaveAttribute("aria-label", "Choose the market, now ZED / SOL, open pool");
    await openMarketList(page);
    await page.getByTestId("pair-option-USDC-SOL").click();
    await expect(page.getByTestId("market-select")).toHaveAttribute("aria-label", "Choose the market, now USDC / SOL");
  });

  test("a listed pool and a configured pool: the review is unchanged (Confirm, no facts)", async ({ page }) => {
    await open(page, "on", { wallet: true });
    await page.getByTestId("swap-input").fill("1");
    await expect(page.getByTestId("quote-breakdown")).toBeVisible();
    await page.getByTestId("swap-btn").click();
    await expect(page.getByTestId("confirm-swap-btn")).toHaveText("Confirm");
    await expect(page.getByTestId("review-token-in")).toHaveCount(0);
    await expect(page.getByTestId("review-token-out")).toHaveCount(0);
  });

  test("a Token-2022 pool shows as not tradeable, with its reason, and cannot be picked", async ({ page }) => {
    await open(page, "on");
    await openMarketList(page);
    await page.getByTestId("show-all-toggle").click();
    const blocked = page.getByTestId(`pair-blocked-${pk(23)}`);
    await expect(blocked).toBeVisible();
    await expect(blocked).toBeDisabled();
    await expect(page.getByTestId(`pair-blocked-why-${pk(23)}`)).toHaveText("Not tradeable · Token-2022 mint");
    await expect(page.getByTestId(`blocked-tag-a-${pk(23)}`)).toHaveText("Unverified");
    await expect(page.getByTestId(`pair-option-${WEIRD}-${sol}`)).toHaveCount(0);
    await look(page, "not-tradeable");
  });
});

test.describe("open-pools switch off", () => {
  test("none of it: no open pool, no Show all, no label, and no request asks for open pools", async ({ page }) => {
    // the stub answers with open pools whatever is asked, to show that the card does not use them
    const seen = await open(page, "off", { leakOpenWhenOff: true });
    await page.getByTestId("swap-input").fill("1");
    await expect(page.getByTestId("quote-breakdown")).toBeVisible();
    await openMarketList(page);
    await expect(page.locator('[data-testid^="pair-option-"]').first()).toBeVisible();
    await expect(page.getByTestId(`pair-option-${ZED}-${sol}`)).toHaveCount(0);
    await expect(page.getByTestId(`pair-option-${FOO}-${sol}`)).toHaveCount(0);
    await expect(page.locator('[data-testid^="pair-blocked-"]')).toHaveCount(0);
    await expect(page.getByTestId("show-all-toggle")).toHaveCount(0);
    await expect(page.locator(".ttag")).toHaveCount(0);
    await expect(page.getByTestId("market-open")).toHaveCount(0);
    await page.getByTestId("pair-modal-close").click();
    await page.getByTestId("token-in").click();
    await expect(page.locator(".ttag")).toHaveCount(0);
    await expect(page.getByTestId(`token-row-FOO`)).toHaveCount(0);
    expect(seen.pools.filter((s) => s.includes("open=1") || s.includes("all=1"))).toEqual([]);
    expect(seen.tiers.filter((s) => s.includes("open=1"))).toEqual([]);
  });

  test("the review stays Confirm", async ({ page }) => {
    await open(page, "off", { wallet: true });
    await page.getByTestId("swap-input").fill("1");
    await expect(page.getByTestId("quote-breakdown")).toBeVisible();
    await page.getByTestId("swap-btn").click();
    await expect(page.getByTestId("confirm-swap-btn")).toHaveText("Confirm");
    await expect(page.locator('[data-testid^="review-token-"]')).toHaveCount(0);
  });
});

test.describe("open-pools: each lane's builder goes to the open pool", () => {
  test.setTimeout(90_000);

  test("EVM lane: the swap invoke() targets the DEX program with the open pool's state as account 0, and carries its vaults", async ({ page }) => {
    await serve(page, "on");
    const sent = await mockSendPath(page);
    await page.addInitScript(ETH_SCRIPT);
    await page.goto("/");
    await expect(page.getByTestId("swap-panel")).toBeVisible();
    await connectWallet(page, "evm");
    await openMarketList(page);
    await page.getByTestId(`pair-option-${ZED}-${sol}`).click();
    await page.getByTestId("swap-input").fill("1");
    await expect(page.getByTestId("quote-breakdown")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("swap-btn").click();
    await expect(page.getByTestId("confirm-swap-btn")).toHaveText("Confirm");
    await page.getByTestId("confirm-swap-btn").click();
    await expect.poll(() => sent.estimates.length, { timeout: 20_000 }).toBeGreaterThan(0);
    const calls = sent.estimates.map((d) => { try { return invokeIface.decodeFunctionData("invoke", d); } catch { return null; } }).filter(Boolean) as ethers.Result[];
    const swap = calls.find((c) => (c[2] as string).startsWith("0x01"));
    expect(swap, "a swap invoke was estimated").toBeTruthy();
    expect(b58(swap![0])).toBe(t030.program);
    const keys = (swap![1] as ethers.Result[]).map((a) => b58(a[0]));
    expect(keys[0]).toBe(pk(21));
    for (const k of [pk(31), pk(32), t030.poolMint]) expect(keys).toContain(k);
  });

  test("Solana lane: the simulated transaction carries the open pool's state, vaults and the DEX program", async ({ page }) => {
    await serve(page, "on");
    const sent = await mockSendPath(page);
    await injectSolWallet(page, Keypair.generate());
    await page.goto("/");
    await expect(page.getByTestId("swap-panel")).toBeVisible();
    await connectWallet(page, "solana");
    await openMarketList(page);
    await page.getByTestId(`pair-option-${ZED}-${sol}`).click();
    await page.getByTestId("swap-input").fill("1");
    await expect(page.getByTestId("quote-breakdown")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("swap-btn").click();
    await page.getByTestId("confirm-swap-btn").click();
    await expect.poll(() => sent.simulated.length, { timeout: 20_000 }).toBeGreaterThan(0);
    const wire = Buffer.from(sent.simulated[0], "base64");
    for (const k of [pk(21), pk(31), pk(32), t030.program]) expect(wire.includes(Buffer.from(new PublicKey(k).toBytes())), k).toBe(true);
  });
});

test.describe("open-pools: the review is for the route that was reviewed", () => {
  test.setTimeout(120_000);

  for (const lane of ["solana", "evm"] as const) {
    test(`${lane} lane: the pool leaves the book while the review is open: the review closes, the boxes clear, and nothing is sent`, async ({ page }) => {
      const gone = { v: false };
      const seen = await serve(page, "on", { gone });
      const sent = await mockSendPath(page);
      if (lane === "evm") await page.addInitScript(ETH_SCRIPT); else await injectSolWallet(page, Keypair.generate());
      await page.goto("/");
      await expect(page.getByTestId("swap-panel")).toBeVisible();
      await connectWallet(page, lane);
      await openMarketList(page);
      await page.getByTestId(`pair-option-${ZED}-${sol}`).click();
      await page.getByTestId("swap-input").fill("1");
      await expect(page.getByTestId("quote-breakdown")).toBeVisible({ timeout: 20_000 });
      await page.getByTestId("swap-btn").click();
      await expect(page.getByTestId("confirm-modal")).toBeVisible();
      await expect(page.getByTestId("review-pay")).toContainText("ZED");
      const reads = seen.pools.length;
      gone.v = true; // the next read of the book no longer has the pool
      await expect.poll(() => seen.pools.length, { timeout: 40_000 }).toBeGreaterThan(reads);
      await expect(page.getByTestId("confirm-modal")).toHaveCount(0);
      await expect(page.getByTestId("swap-panel")).toContainText("ZED / SOL left the list. Nothing was sent.");
      await expect(page.getByTestId("swap-input")).toHaveValue(""); // the typed 1 ZED does not become 1 of another token
      await expect(page.getByTestId("swap-output")).toHaveValue("");
      await expect(page.getByTestId("quote-breakdown")).toHaveCount(0);
      await page.waitForTimeout(1500);
      expect(sent.simulated.length).toBe(0);
      expect(sent.estimates.length).toBe(0);
    });
  }
});

// A wallet that holds plenty of every token (so "Insufficient" never takes the place of the quote state on the button); the pools' accounts still come from the stub chain.
async function fundWallet(page: Page) {
  await page.route((u) => u.pathname === "/rpc", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { id: number; method: string };
    const ok = (result: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result }) });
    if (body.method === "getBalance") return ok({ context: { slot: 1 }, value: 50_000_000_000 });
    if (body.method === "getTokenAccountBalance") return ok({ context: { slot: 1 }, value: { amount: "1000000000000000", decimals: 6, uiAmount: 1e9, uiAmountString: "1000000000" } });
    return route.fallback();
  });
}

test.describe("open-pools: the fee tier of the card follows the book", () => {
  test.setTimeout(120_000);

  // Guards SwapPanel's activeTierPool: /api/tiers can name a best tier up to 20 s before the browser's book has that pool. The card is then not ready (never the first tier's
  // pool) and reads the book again. With the call gone the card quotes and enables the swap through the 0.30% pool while the quote is for the 0.05% one.
  test("a best tier the book does not have yet: Fetching quote, no quote shown, and the book is read again", async ({ page }) => {
    const scene: Scene = { twin: false, namesTwin: false, best: "0.05%" };
    const seen = await serve(page, "on", { scene });
    await injectSolWallet(page, Keypair.generate());
    await fundWallet(page);
    await page.goto("/");
    await expect(page.getByTestId("swap-panel")).toBeVisible();
    await connectWallet(page, "solana");
    await openMarketList(page);
    await page.getByTestId(`pair-option-${ZED}-${sol}`).click();
    const reads = seen.pools.length;
    await page.getByTestId("swap-input").fill("1");
    await expect.poll(() => seen.tiers.filter((q) => q.includes("pairId=")).length, { timeout: 20_000 }).toBeGreaterThan(0);
    await expect(page.getByTestId("swap-btn")).toHaveText("Fetching quote…");
    await expect(page.getByTestId("swap-btn")).toBeDisabled();
    await expect(page.getByTestId("quote-breakdown")).toHaveCount(0);
    await expect.poll(() => seen.pools.length, { timeout: 20_000 }).toBeGreaterThan(reads); // the book is read again for the pool it lacks
    await expect(page.getByTestId("quote-breakdown")).toHaveCount(0);
  });

  test("a hand-picked fee tier whose pool leaves the book falls back to Auto, says so, and stops reading the book for it", async ({ page }) => {
    const scene: Scene = { twin: true, namesTwin: true, best: "0.30%" };
    const seen = await serve(page, "on", { scene });
    await injectSolWallet(page, Keypair.generate());
    await fundWallet(page);
    await page.goto("/");
    await expect(page.getByTestId("swap-panel")).toBeVisible();
    await connectWallet(page, "solana");
    await openMarketList(page);
    await page.getByTestId(`pair-option-${ZED}-${sol}`).click();
    await page.getByTestId("swap-input").fill("1");
    await expect(page.getByTestId("quote-breakdown")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("tier-option-0.05%").click();
    await expect(page.getByTestId("selected-tier")).toHaveText("0.05%");
    await expect(page.getByTestId("quote-breakdown")).toBeVisible();
    // the 0.05% pool leaves the book (and the server's tiers) while it is picked
    const reads = seen.pools.length;
    scene.twin = false; scene.namesTwin = false;
    await expect.poll(() => seen.pools.length, { timeout: 40_000 }).toBeGreaterThan(reads);
    await expect(page.getByTestId("swap-status")).toHaveText("That pool left the list. Showing the best pool.", { timeout: 20_000 });
    await expect(page.getByTestId("swap-btn")).not.toHaveText("Fetching quote…");
    await expect(page.getByTestId("quote-breakdown")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("swap-panel")).not.toContainText("Fetching quote…");
    // it does not read the book in a loop for the pool that cannot come back
    await page.waitForTimeout(1500);
    const settled = seen.pools.length;
    await page.waitForTimeout(3000);
    expect(seen.pools.length - settled).toBeLessThanOrEqual(1);
  });
});

test.describe("open-pools switch in team mode", () => {
  test.setTimeout(90_000);

  test("a listed wallet asks for open pools and sees them; another wallet asks for nothing and sees none", async ({ page, browser }) => {
    const kp = Keypair.generate();
    const seen = await serve(page, { wallets: [await hashWallet(kp.publicKey.toBase58())] });
    await injectSolWallet(page, kp);
    await page.goto("/");
    await expect(page.getByTestId("swap-panel")).toBeVisible();
    await page.waitForTimeout(1500);
    expect(seen.pools.filter((s) => s.includes("open=1"))).toEqual([]); // no wallet yet: the switch is off for everyone
    await connectWallet(page, "solana");
    await expect.poll(() => seen.pools.filter((s) => s.includes("open=1")).length, { timeout: 15_000 }).toBeGreaterThan(0);
    await openMarketList(page);
    await expect(page.getByTestId(`pair-option-${ZED}-${sol}`)).toBeVisible();
    await expect(page.getByTestId("show-all-toggle")).toBeVisible();

    const otherContext = await browser.newContext(); // a second visitor with its own storage; the guard of fixtures.ts is put on it here
    const guard = HERMETIC ? guardContext(otherContext, "second visitor") : { outside: [] as string[], detail: [] as string[], stop: async () => {} };
    const other = await otherContext.newPage();
    try {
      const seen2 = await serve(other, { wallets: [await hashWallet(Keypair.generate().publicKey.toBase58())] });
      await injectSolWallet(other, kp);
      await other.goto("/");
      await expect(other.getByTestId("swap-panel")).toBeVisible();
      await connectWallet(other, "solana");
      await other.getByTestId("swap-input").fill("1");
      await expect(other.getByTestId("quote-breakdown")).toBeVisible();
      await other.getByTestId("market-select").click();
      await expect(other.locator('[data-testid^="pair-option-"]').first()).toBeVisible();
      await expect(other.getByTestId(`pair-option-${ZED}-${sol}`)).toHaveCount(0);
      await expect(other.getByTestId("show-all-toggle")).toHaveCount(0);
      expect(seen2.pools.filter((s) => s.includes("open=1") || s.includes("all=1"))).toEqual([]);
      expect(seen2.tiers.filter((s) => s.includes("open=1"))).toEqual([]);
      expect(guard.outside).toEqual([]);
    } finally { await guard.stop(); await otherContext.close(); }
  });
});
