/**
 * open-clmm.spec.ts: concentrated pools anyone created, on the screens (open-pools on), against the stub server with a stubbed pool book (/api/clmm-pools).
 *   - the Pools table: a listed open concentrated pool is a row (Open pool, TVL, Created by you); Show all appends the unlisted ones with their tags (Unlisted with the reason,
 *     Unverified, Look-alike); a pool whose tokens the indexer has not read yet says "Not supported"; My pools lists only the wallet's
 *   - the inline Trade and the range screen (/clmm?pool=...) are the existing panels pointed at THAT pool: a listed pool of verified tokens goes straight through, an unlisted or tagged
 *     one asks for "Swap anyway" / "Add anyway" with its facts; Withdraw is never asked to review
 *   - a pool made on this device that the book does not hold yet reads "Indexing…"
 *   - a pool the book does not serve (hidden by the operator, not indexed yet, made on another device) is read from the chain: Open pool + Unlisted, Add asks Add anyway, Withdraw never asks
 *   - Positions lists a position in a pool the wallet never opened on this device (the chain read finds it), with Manage linking to that pool, and a position in a pool the book does not
 *     serve is listed too; a book that fails to answer does not take the configured pools' positions with it
 *   - the create review (rent, no creation fee, tier, initial price, the oracle warning) and the link after the create
 *   - switch off: none of it, and no request asks for open concentrated pools
 * The stub chain serves the open pools' accounts (scripts/solana-stub.mjs openClmmAddress): clones of the chain's first CLMM pool at addresses the chains file does not name.
 * Screenshots (both looks, 1440 and 390 wide) go to $OPEN_CLMM_SHOTS when it is set; run with E2E_THEME=on for them.
 */
import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { Keypair, PublicKey } from "@solana/web3.js";
import { getBase58Decoder, getTransactionDecoder, getCompiledTransactionMessageDecoder } from "@solana/kit";
import { ethers } from "ethers";
import { connectWallet, mockEvmRpc, noOraclePrices, pickToken } from "./helpers";
import { injectSolWallet } from "./testWallets";

// The open pools the stub chain serves (scripts/solana-stub.mjs openClmmAddress, the same derivation: that file is an ES module the spec loader cannot import).
const openClmmAddress = (k: number) => new PublicKey(Buffer.alloc(32, 190 + k)).toBase58();
/** A Position account (lib/clmm-quote.ts decodePosition, 138 bytes) holding `liquidity` over [lower, upper], nothing collected yet (as the stub writes one). */
function positionBytes(pool: string, owner: string, lower: number, upper: number, liquidity: bigint): Buffer {
  const b = Buffer.alloc(138);
  b[0] = 1; b[1] = 255;
  new PublicKey(pool).toBuffer().copy(b, 2); new PublicKey(owner).toBuffer().copy(b, 34);
  b.writeInt32LE(lower, 66); b.writeInt32LE(upper, 70);
  b.writeBigUInt64LE(liquidity & 0xffff_ffff_ffff_ffffn, 74); b.writeBigUInt64LE(liquidity >> 64n, 82);
  return b;
}

/** The stub's pool at its REAL address (scripts/solana-stub.mjs openClmmFixtures): the PDA of the first pair at fee 500. The book never serves it; the site's chain read does. */
const realPool = (prog: string, m0: string, m1: string) => {
  const fee = Buffer.alloc(4); fee.writeUInt32LE(500);
  return PublicKey.findProgramAddressSync([Buffer.from("pool"), new PublicKey(m0).toBuffer(), new PublicKey(m1).toBuffer(), fee], new PublicKey(prog))[0].toBase58();
};

const SHOTS = process.env.OPEN_CLMM_SHOTS;
const CLASSIC = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const CREATOR = new PublicKey(Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? 99 : 9))).toBase58();

interface CfgClmm { pool: string; mint0: string; mint1: string; vault0: string; vault1: string; decimals0: number; decimals1: number; feePips: number; tickSpacing: number; tickArrays: Record<string, string> }
let base!: CfgClmm;
let program = "";
test.beforeAll(async ({ request }) => {
  const chains = (await (await request.get("/api/chains", { maxRetries: 3 })).json()) as { chainId: string; clmm: { program: string; pools: CfgClmm[] } }[];
  const c = chains.find((x) => x.chainId === "200010")!;
  base = c.clmm.pools[0];
  program = c.clmm.program;
});
test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: "ignoreErrors" }); });

const facts = (mint: string, symbol: string, over: Record<string, unknown> = {}) => ({
  mint, symbol, name: null, decimals: 6, verified: true, lookalikeOf: null, configured: false,
  tokenProgram:
    CLASSIC,
  ...over,
});
interface Row { pool: string; creator: string | null; listed: boolean; [k: string]: unknown }
/** An open concentrated pool the way /api/clmm-pools serves it. k picks its address (the stub serves a clone of the first CLMM pool there). */
function row(k: number, over: Record<string, unknown> = {}): Row {
  const pool = openClmmAddress(k);
  const listed = over.listed !== false;
  const sa = (over.symbolA as string) ?? "ZED", sb = (over.symbolB as string) ?? "QUX";
  return {
    kind: "clmm", source: "open", pool, swapState: pool, program, pairId: `${base.mint0}-${base.mint1}`, pairName: `${sa} / ${sb}`,
    mintA: base.mint0, mintB: base.mint1, vaultA: base.vault0, vaultB: base.vault1, decimalsA: base.decimals0, decimalsB: base.decimals1, symbolA: sa, symbolB: sb,
    tokenA: facts(base.mint0, sa), tokenB: facts(base.mint1, sb), feePips: base.feePips, tickSpacing: base.tickSpacing, bps: base.feePips / 100, tier: `${(base.feePips / 10_000).toFixed(2)}%`,
    listed, routable: true, creator: CREATOR,
    listing: { status: listed ? "listed" : "unlisted", reason: listed ? null : "token not verified", tvlUsd: listed ? 25000 : 300, floorUsd: 1000 },
    ...over,
  };
}

// A listed pool of verified tokens; an unlisted one with an unverified token; one whose tokens are not read yet; one the wallet made.
const LISTED = () => row(1);
const UNLISTED = () => row(2, { listed: false, symbolA: "FOO", symbolB: "QUX", tokenA: facts(base.mint0, "FOO", { verified: false }) });
const UNREAD = () => row(3, { listed: false, symbolA: "BAR", symbolB: "QUX", decimalsA: null, decimalsB: null, listing: { status: "unlisted", reason: "a token is not read yet", tvlUsd: null, floorUsd: 1000 } });
const MINE = (creator: string) => row(4, { creator, symbolA: "MIN", symbolB: "QUX" });

interface Book { listed: Row[]; unlisted: Row[] }
interface Seen { urls: string[] }
type Mode = "on" | "off";

async function serve(page: Page, mode: Mode, book: Book, opts: { positions?: { pool: string; lower: number; upper: number }[]; bookFails?: boolean; holdBook?: Promise<void> } = {}): Promise<Seen> {
  const seen: Seen = { urls: [] };
  await page.route((u) => u.pathname === "/api/env", async (route) => {
    const res = await route.fetch({ maxRetries: 3 });
    const body = await res.json();
    body.features = { ...body.features, "open-pools": mode };
    await route.fulfill({ response: res, json: body });
  });
  await page.route((u) => u.pathname === "/api/clmm-pools", async (route) => {
    const u = new URL(route.request().url());
    seen.urls.push(u.search);
    if (opts.holdBook) await opts.holdBook; // the book's first answer is in flight until the test lets it go
    if (opts.bookFails) { await route.fulfill({ status: 429, json: { error: "Too many requests" } }); return; }
    const every = [...book.listed, ...book.unlisted];
    const creator = u.searchParams.get("creator");
    const asked = [...(u.searchParams.get("pools")?.split(",") ?? []), ...(u.searchParams.get("pool") ? [u.searchParams.get("pool")!] : [])].filter(Boolean);
    if (creator) { await route.fulfill({ json: { ok: true, pools: every.filter((r) => r.creator === creator) } }); return; }
    if (asked.length) { await route.fulfill({ json: { ok: true, pools: every.filter((r) => asked.includes(r.pool)) } }); return; }
    if (u.searchParams.get("all") === "1") {
      const limit = Math.min(200, Number(u.searchParams.get("limit") ?? 50)), offset = Number(u.searchParams.get("offset") ?? 0);
      const page2 = book.unlisted.slice(offset, offset + limit);
      await route.fulfill({ json: { ok: true, pools: [...book.listed, ...page2], unlisted: { total: book.unlisted.length, limit, offset, returned: page2.length } } });
      return;
    }
    await route.fulfill({ json: { ok: true, pools: book.listed } });
  });
  await page.route((u) => u.pathname === "/api/clmm-positions", (route) => route.fulfill({ json: { bands: opts.positions ?? [] } }));
  // Tokens the stub chain does not know: no identity, no logo, and no call to an outside list.
  await page.route((u) => u.pathname === "/api/token" || u.pathname === "/api/token/logo", (route) => route.fulfill({ status: 404, json: { error: "not a token" } }));
  await noOraclePrices(page);
  return seen;
}

interface Sent { txs: string[]; landed: boolean }
/** The wallet's reads and the send path; `accounts` answers getAccountInfo for those addresses (everything else goes on to the stub). */
async function mockWallet(page: Page, st: Sent, accounts: Record<string, { owner: string; data: Buffer }> = {}) {
  await page.route((u) => u.pathname === "/rpc", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { id: number; method: string; params: unknown[] };
    const ok = (result: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result }) });
    switch (body.method) {
      case "getBalance": return ok({ context: { slot: 1 }, value: 5_000_000_000 });
      case "getTokenAccountBalance": return ok({ context: { slot: 1 }, value: { amount: "100000000000", decimals: 9, uiAmount: 100, uiAmountString: "100" } });
      case "getAccountInfo": {
        const a = accounts[String(body.params[0])];
        if (!a) return route.fallback();
        return ok({ context: { slot: 1 }, value: { data: [a.data.toString("base64"), "base64"], executable: false, lamports: 1_000_000, owner: a.owner, rentEpoch: 0, space: a.data.length } });
      }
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

async function openCreateFlow(page: Page, plain: number) {
  await page.route((u) => u.pathname === "/api/price", (route) => route.fulfill({ json: { prices: { SOL: { price: 94, decimals: 8, updatedAt: Math.floor(Date.now() / 1000), stale: false, source: "pyth" }, USDC: { price: 1, decimals: 8, updatedAt: Math.floor(Date.now() / 1000), stale: false, source: "pyth" } } } }));
  await injectSolWallet(page, Keypair.generate());
  await page.route((u) => u.pathname === "/rpc", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { id: number; method: string };
    if (body.method === "getBalance") return route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { context: { slot: 1 }, value: plain } }) });
    return route.fallback();
  });
  await page.goto("/pools");
  await connectWallet(page, "solana");
  await page.getByTestId("create-pool-toggle").click();
  await page.getByTestId("choose-concentrated").click();
  await expect(page.getByTestId("create-clmm-panel")).toBeVisible();
  await pickToken(page, "clmm-token-a", "USDC");
  await pickToken(page, "clmm-token-b", "SOL");
}


const rowOf = (page: Page, text: string) => page.locator('[data-clmm-open="yes"]').filter({ hasText: text });
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const BOOK = (wallet = CREATOR): Book => ({ listed: [LISTED(), MINE(wallet)], unlisted: [UNLISTED(), UNREAD()] });

test.describe("open-pools on: the Pools table", () => {
  test.setTimeout(90_000);

  test("a listed open concentrated pool is a row: Open pool, TVL, no review tags; its page and Provide are the range screen with that pool", async ({ page }) => {
    const seen = await serve(page, "on", BOOK());
    await page.goto("/pools");
    const zed = rowOf(page, "ZED");
    await expect(zed).toBeVisible();
    await expect(zed.getByTestId("open-pool-marker")).toHaveText("Open pool");
    await expect(zed.getByTestId("clmm-row-tvl")).toHaveText("$25.0K");
    await expect(zed.locator('[data-testid^="row-tag"]')).toHaveCount(0);
    await expect(zed.getByTestId("unlisted-badge")).toHaveCount(0);
    await expect(zed.getByTestId("clmm-open-manage")).toHaveAttribute("href", `/clmm?pool=${openClmmAddress(1)}`);
    await expect(page.getByTestId("unlisted-row")).toHaveCount(0);
    expect(seen.urls.some((s) => s.includes("open=1"))).toBe(true);
    expect(seen.urls.filter((s) => s.includes("all=1"))).toEqual([]);
    await look(page, "clmm-pools-default");
  });

  test("on a phone the row offers Provide only: there is no trade on the range screen it opens", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await serve(page, "on", BOOK());
    await page.goto("/pools");
    const zed = rowOf(page, "ZED");
    await expect(zed.getByTestId("clmm-open-manage")).toBeVisible();
    await expect(zed.getByTestId("clmm-open-trade-link")).toHaveCount(0);
    await expect(zed.getByTestId("clmm-open-trade")).toBeHidden();
  });

  test("Show all appends the unlisted concentrated pools with their tags and the listing reason; a pool whose tokens are not read yet says Not supported", async ({ page }) => {
    const seen = await serve(page, "on", BOOK());
    await page.goto("/pools");
    await expect(rowOf(page, "ZED")).toBeVisible();
    await page.getByTestId("pools-show-all").click();
    const foo = page.getByTestId("unlisted-row").filter({ hasText: "FOO" });
    await expect(foo).toBeVisible();
    await expect(foo.getByTestId("open-pool-marker")).toHaveText("Open pool");
    await expect(foo.getByTestId("unlisted-badge")).toHaveText("Unlisted");
    await expect(foo.getByTestId("row-tag-unverified")).toHaveText("Unverified");
    await expect(foo.getByTestId("unlisted-row-tvl")).toContainText("$300");
    await foo.getByTestId("unlisted-badge").hover();
    await expect(page.getByText(/priced · \$1,000 to list|Token not verified: FOO/).first()).toBeVisible();
    const bar = page.getByTestId("unlisted-row").filter({ hasText: "BAR" });
    await expect(bar.getByTestId("clmm-open-no-trade")).toHaveText("Not supported");
    await expect(bar.getByTestId("clmm-open-trade")).toHaveCount(0);
    expect(page.url()).toContain("all=1");
    expect(seen.urls.some((s) => s.includes("all=1"))).toBe(true);
    await look(page, "clmm-pools-show-all");
  });

  test("Created by you marks the wallet's pool, and My pools lists only the wallet's concentrated pools, listed and unlisted", async ({ page }) => {
    const kp = Keypair.generate();
    const wallet = kp.publicKey.toBase58();
    const book: Book = { listed: [LISTED(), MINE(wallet)], unlisted: [UNLISTED(), row(5, { listed: false, creator: wallet, symbolA: "NEW", symbolB: "QUX" })] };
    await serve(page, "on", book);
    await injectSolWallet(page, kp);
    await page.goto("/pools");
    await connectWallet(page, "solana");
    await expect(rowOf(page, "MIN").getByTestId("created-by-you")).toBeVisible();
    await expect(rowOf(page, "ZED").getByTestId("created-by-you")).toHaveCount(0);
    await page.getByTestId("pools-mine").click();
    await expect(rowOf(page, "MIN")).toBeVisible();
    await expect(rowOf(page, "ZED")).toHaveCount(0);
    await expect(page.getByTestId("unlisted-row").filter({ hasText: "NEW" })).toBeVisible();
    await expect(page.getByTestId("unlisted-row").filter({ hasText: "FOO" })).toHaveCount(0);
    await look(page, "clmm-pools-mine");
  });

  test("the inline Trade is the existing panel on THAT pool: a listed pool of verified tokens goes straight on; an unlisted one asks for Swap anyway with its facts", async ({ page }) => {
    await serve(page, "on", BOOK());
    const st: Sent = { txs: [], landed: false };
    await injectSolWallet(page, Keypair.generate());
    await mockWallet(page, st);
    await page.goto("/pools");
    await connectWallet(page, "solana");
    await rowOf(page, "ZED").getByTestId("clmm-open-trade").click();
    await page.getByTestId("trade-amount").fill("0.01");
    await expect(page.getByTestId("trade-quote")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("trade-btn")).toBeEnabled({ timeout: 20_000 });
    await page.getByTestId("trade-btn").click(); // a listed pool of verified tokens: no review
    await expect(page.getByTestId("trade-review")).toHaveCount(0);
    await expect.poll(() => st.txs.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);

    await page.getByTestId("pools-show-all").click();
    const foo = page.getByTestId("unlisted-row").filter({ hasText: "FOO" });
    await foo.getByTestId("clmm-open-trade").click();
    await page.getByTestId("trade-amount").last().fill("0.01");
    await expect(page.getByTestId("trade-quote").last()).toBeVisible({ timeout: 20_000 });
    const sentBefore = st.txs.length;
    await page.getByTestId("trade-btn").last().click();
    await expect(page.getByTestId("trade-review")).toBeVisible();
    await expect(page.getByTestId("trade-review-pool")).toContainText(short(openClmmAddress(2))); // THAT pool
    await expect(page.getByTestId("review-token-in")).toContainText("FOO");
    expect(st.txs.length).toBe(sentBefore); // nothing is sent before the confirm
    await look(page, "clmm-inline-review");
    await page.getByTestId("trade-review-cancel").click();
    await expect(page.getByTestId("trade-review")).toHaveCount(0);
  });
});

test.describe("open-pools on: the range screen of an open pool", () => {
  test.setTimeout(120_000);

  test("an unlisted pool with an unverified mint (a FOO): marked, pinned, and Add goes through Add anyway with the pool's facts; Back sends nothing", async ({ page }) => {
    await serve(page, "on", BOOK());
    const st: Sent = { txs: [], landed: false };
    await injectSolWallet(page, Keypair.generate());
    await mockWallet(page, st);
    await page.goto(`/clmm?pool=${openClmmAddress(2)}`);
    await connectWallet(page, "solana");
    await expect(page.getByTestId("clmm-open-marks")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("clmm-open-marks").getByTestId("open-pool-marker")).toHaveText("Open pool");
    await expect(page.getByTestId("clmm-open-marks").getByTestId("unlisted-badge")).toHaveText("Unlisted");
    await expect(page.getByTestId("clmm-open-marks").getByTestId("row-tag-unverified")).toBeVisible();
    await expect(page.getByTestId("clmm-form-pair")).toContainText("FOO");
    await expect(page.getByTestId("clmm-price")).not.toHaveText("—", { timeout: 20_000 });
    await page.getByTestId("clmm-amount").fill("0.01");
    await expect(page.getByTestId("clmm-preview")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("clmm-open-btn")).toBeEnabled();
    await page.getByTestId("clmm-open-btn").click();
    const review = page.getByTestId("clmm-review");
    await expect(review).toBeVisible();
    await expect(page.getByTestId("clmm-review-pool")).toContainText(short(openClmmAddress(2)));
    await expect(page.getByTestId("clmm-review-facts")).toContainText("Not listed.");
    await expect(page.getByTestId("clmm-review-facts")).toContainText("FOO is unverified");
    await expect(page.getByTestId("clmm-review-mint-a")).toBeVisible();
    await expect(page.getByTestId("clmm-confirm")).toHaveText("Add anyway");
    expect(st.txs).toEqual([]);
    await look(page, "clmm-add-review");
    await page.getByTestId("clmm-review-cancel").click();
    await expect(review).toHaveCount(0);
    expect(st.txs).toEqual([]);
    await page.getByTestId("clmm-open-btn").click();
    await page.getByTestId("clmm-confirm").click(); // Add anyway sends
    await expect.poll(() => st.txs.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
  });

  test("a listed pool of verified tokens opens a position with no review", async ({ page }) => {
    await serve(page, "on", BOOK());
    const st: Sent = { txs: [], landed: false };
    await injectSolWallet(page, Keypair.generate());
    await mockWallet(page, st);
    await page.goto(`/clmm?pool=${openClmmAddress(1)}`);
    await connectWallet(page, "solana");
    await expect(page.getByTestId("clmm-open-marks").getByTestId("open-pool-marker")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("clmm-open-marks").getByTestId("unlisted-badge")).toHaveCount(0);
    await expect(page.getByTestId("clmm-price")).not.toHaveText("—", { timeout: 20_000 });
    await page.getByTestId("clmm-amount").fill("0.01");
    await expect(page.getByTestId("clmm-preview")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("clmm-open-btn").click();
    await expect(page.getByTestId("clmm-review")).toHaveCount(0);
    await expect.poll(() => st.txs.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
  });

  test("Withdraw is never asked to review, even on an unlisted pool", async ({ page }) => {
    const kp = Keypair.generate();
    const starts = Object.keys(base.tickArrays).map(Number).sort((a, b) => a - b);
    const tick = starts[Math.floor(starts.length / 2)] + 44 * base.tickSpacing;
    const lower = tick - 5 * base.tickSpacing, upper = tick + 5 * base.tickSpacing;
    const i32 = (v: number) => { const b = Buffer.alloc(4); b.writeInt32LE(v); return b; };
    const pool = openClmmAddress(2);
    const [pda] = PublicKey.findProgramAddressSync([Buffer.from("position"), new PublicKey(pool).toBuffer(), kp.publicKey.toBuffer(), i32(lower), i32(upper)], new PublicKey(program));
    await serve(page, "on", BOOK(), { positions: [{ pool, lower, upper }] });
    const st: Sent = { txs: [], landed: false };
    await injectSolWallet(page, kp);
    await mockWallet(page, st, { [pda.toBase58()]: { owner: program, data: positionBytes(pool, kp.publicKey.toBase58(), lower, upper, 10n ** 9n) } });
    await page.goto(`/clmm?pool=${pool}`);
    await connectWallet(page, "solana");
    const part = page.getByTestId(`clmm-part-50-${lower}-${upper}`);
    await expect(part).toBeVisible({ timeout: 30_000 });
    await part.click();
    await expect(page.getByTestId("clmm-review")).toHaveCount(0);
    await expect.poll(() => st.txs.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
  });

  test("a pool made on this device that the book does not hold yet reads Indexing…, and is reviewed as not listed", async ({ page }) => {
    await serve(page, "on", { listed: [], unlisted: [] });
    const pool = openClmmAddress(4);
    const entry = { kind: "clmm", pool, program, mintA: base.mint0, mintB: base.mint1, symbolA: "NEW", symbolB: "QUX", decimalsA: base.decimals0, decimalsB: base.decimals1, vaultA: base.vault0, vaultB: base.vault1, feeBps: base.feePips / 100, tier: "0.30%", createdSig: "", createdAt: 1 };
    await page.addInitScript((e) => { window.localStorage.setItem("rome-dex:my-pools", JSON.stringify([e])); }, entry);
    await injectSolWallet(page, Keypair.generate());
    await mockWallet(page, { txs: [], landed: false });
    await page.goto(`/clmm?pool=${pool}`);
    await expect(page.getByTestId("indexing-badge")).toHaveText("Indexing…", { timeout: 30_000 });
    await expect(page.getByTestId("clmm-open-marks").getByTestId("open-pool-marker")).toBeVisible();
    await look(page, "clmm-indexing");
  });

  test("a device-saved pool while the book's first answer is in flight: the Add review is held as Reading pool…, never Not listed; it answers once the book does", async ({ page }) => {
    let release!: () => void;
    const hold = new Promise<void>((r) => { release = r; });
    await serve(page, "on", { listed: [], unlisted: [] }, { holdBook: hold });
    const pool = openClmmAddress(4);
    const entry = { kind: "clmm", pool, program, mintA: base.mint0, mintB: base.mint1, symbolA: "NEW", symbolB: "QUX", decimalsA: base.decimals0, decimalsB: base.decimals1, vaultA: base.vault0, vaultB: base.vault1, feeBps: base.feePips / 100, tier: "0.30%", createdSig: "", createdAt: 1 };
    await page.addInitScript((e) => { window.localStorage.setItem("rome-dex:my-pools", JSON.stringify([e])); }, entry);
    const st: Sent = { txs: [], landed: false };
    await injectSolWallet(page, Keypair.generate());
    await mockWallet(page, st);
    await page.goto(`/clmm?pool=${pool}`);
    await connectWallet(page, "solana");
    await expect(page.getByTestId("clmm-price")).not.toHaveText("—", { timeout: 30_000 });
    await page.getByTestId("clmm-amount").fill("0.01");
    await expect(page.getByTestId("clmm-preview")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("clmm-open-btn")).toHaveText("Reading pool…");
    await expect(page.getByTestId("clmm-open-btn")).toBeDisabled();
    await expect(page.getByTestId("clmm-review")).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText("Not listed");
    release(); // the book answers without the pool
    await expect(page.getByTestId("clmm-open-btn")).toHaveText("Open position", { timeout: 30_000 });
    await page.getByTestId("clmm-open-btn").click();
    await expect(page.getByTestId("clmm-review-facts")).toContainText("Not listed.");
    expect(st.txs).toEqual([]);
  });
});

// A pool whose create stopped after the pool existed has no price-range account at its price. The range screen offers to make it (InitTickArray: permissionless, the payer funds it),
// on both lanes, and the pool is usable at once. The stub serves the open pool's five price-range accounts; they are hidden here until the preparing transaction has gone through.
test.describe("open-pools on: a pool with no price-range account at its price", () => {
  test.setTimeout(120_000);
  const EVM_ADDR = "0x1111222233334444555566667777888899990000";
  const evmScript = `(() => { window.__sentTxs = []; window.ethereum = { isMetaMask: true, request: async ({ method, params }) => {
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return ['${EVM_ADDR}'];
    if (method === 'eth_chainId') return '0x30D4A';
    if (method === 'net_version') return '200010';
    if (method === 'eth_maxPriorityFeePerGas' || method === 'eth_gasPrice') return '0x0';
    if (method === 'eth_blockNumber') return '0x10';
    if (method === 'eth_getTransactionCount') return '0x0';
    if (method === 'eth_sendTransaction') { window.__sentTxs.push(params[0]); return '0x' + 'ab'.repeat(32); }
    return null; }, on: () => {}, removeListener: () => {} }; })();`;
  const i32 = (v: number) => { const b = Buffer.alloc(4); b.writeInt32LE(v); return b; };
  /** The stub's five price-range accounts of an open pool, centre first (scripts/solana-stub.mjs openClmmFixtures: the same derivation). */
  const rangeAccounts = (pool: string) => {
    const starts = Object.keys(base.tickArrays).map(Number).sort((a, b) => a - b);
    const tick = starts[Math.floor(starts.length / 2)] + 44 * base.tickSpacing;
    const span = 88 * base.tickSpacing, centre = Math.floor(tick / span) * span;
    return [centre, centre - 2 * span, centre - span, centre + span, centre + 2 * span].map((s) => ({
      start: s,
      key: PublicKey.findProgramAddressSync([Buffer.from("tick_array"), new PublicKey(pool).toBuffer(), i32(s)], new PublicKey(program))[0].toBase58(),
    }));
  };
  /** Answers "no such account" for `hidden` until `landed()` says the preparing transaction went through. */
  async function hide(page: Page, hidden: string[], landed: () => Promise<boolean>) {
    const gone = new Set(hidden);
    await page.route((u) => u.pathname === "/rpc", async (route) => {
      const body = JSON.parse(route.request().postData() ?? "{}") as { method: string; params: unknown[] };
      if ((body.method !== "getAccountInfo" && body.method !== "getMultipleAccounts") || (await landed())) return route.fallback();
      const res = await route.fetch({ maxRetries: 3 });
      const json = await res.json();
      if (body.method === "getAccountInfo") { if (gone.has(String(body.params[0]))) json.result.value = null; }
      else (body.params[0] as string[]).forEach((k, i) => { if (gone.has(k)) json.result.value[i] = null; });
      return route.fulfill({ response: res, json });
    });
  }
  const balance = (page: Page, lamports: number) => page.route((u) => u.pathname === "/rpc", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { id: number; method: string };
    if (body.method !== "getBalance") return route.fallback();
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { context: { slot: 1 }, value: lamports } }) });
  });
  const sentEvm = (page: Page) => page.evaluate(() => (window as unknown as { __sentTxs: { to: string; data: string }[] }).__sentTxs);
  const CPI = "0xff00000000000000000000000000000000000008", HELPER = "0xff00000000000000000000000000000000000009";

  test("Solana lane: the form says the account is missing, one transaction makes it (InitTickArray, the wallet pays), and the pool takes a position at once", async ({ page }) => {
    const pool = openClmmAddress(1);
    const all = rangeAccounts(pool);
    await serve(page, "on", BOOK());
    const st: Sent = { txs: [], landed: false };
    await injectSolWallet(page, Keypair.generate());
    await mockWallet(page, st);
    await hide(page, all.map((a) => a.key), async () => st.landed);
    await page.goto(`/clmm?pool=${pool}`);
    await connectWallet(page, "solana");
    await expect(page.getByTestId("clmm-prepare")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("clmm-prepare-note")).toHaveText("This pool has no price-range account at its price. Create it to add liquidity.");
    await expect(page.getByTestId("clmm-prepare-rent")).toHaveText("Needs about 0.0404 SOL of rent for the price-range account; you have 5 SOL.");
    await expect(page.getByTestId("clmm-prepare-network")).toHaveText("Network fees up to about 0.00011 SOL; your wallet keeps 0.0009 SOL.");
    await expect(page.getByTestId("clmm-band")).toHaveText("— – —"); // no providable band yet, never "Infinity"
    await expect(page.getByTestId("clmm-open-btn")).toHaveCount(0); // no position can open until it exists
    await expect(page.getByTestId("clmm-prepare-btn")).toHaveText("Create price range");
    expect(st.txs).toEqual([]);
    await look(page, "clmm-prepare");
    await page.getByTestId("clmm-prepare-btn").click();
    await expect.poll(() => st.txs.length, { timeout: 30_000 }).toBe(1);
    const tx = getTransactionDecoder().decode(Buffer.from(st.txs[0], "base64"));
    const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes) as unknown as { staticAccounts: string[]; instructionHeaders: { programAccountIndex: number }[]; instructionPayloads: { instructionAccountIndices: number[]; instructionData: Uint8Array }[] };
    const ixs = msg.instructionPayloads.map((p, i) => ({ prog: msg.staticAccounts[msg.instructionHeaders[i].programAccountIndex], data: Array.from(p.instructionData), keys: p.instructionAccountIndices.map((x) => msg.staticAccounts[x]) }));
    const init = ixs.filter((x) => x.prog === program);
    expect(init).toHaveLength(1);
    expect(init[0].data[0]).toBe(1); // InitTickArray
    expect(Buffer.from(init[0].data).readInt32LE(1)).toBe(all[0].start); // the array that holds the pool's price
    expect(init[0].keys[0]).toBe(pool);
    expect(init[0].keys[1]).toBe(all[0].key);
    await expect(page.getByTestId("clmm-prepare")).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByTestId("clmm-open-btn")).toBeVisible();
    await page.getByTestId("clmm-amount").fill("0.01");
    await expect(page.getByTestId("clmm-preview")).toBeVisible({ timeout: 20_000 });
  });

  test("Solana lane: a wallet short of the rent, the fee bound and its own minimum gets Insufficient SOL and sends nothing", async ({ page }) => {
    const pool = openClmmAddress(1);
    await serve(page, "on", BOOK());
    const st: Sent = { txs: [], landed: false };
    await injectSolWallet(page, Keypair.generate());
    await mockWallet(page, st);
    await balance(page, 40_354_080 + 105_000 + 890_879); // one lamport under rent + fees + its minimum (the stub's 6,960 per byte)
    await hide(page, rangeAccounts(pool).map((a) => a.key), async () => st.landed);
    await page.goto(`/clmm?pool=${pool}`);
    await connectWallet(page, "solana");
    await expect(page.getByTestId("clmm-prepare-btn")).toHaveText("Insufficient SOL", { timeout: 30_000 });
    await expect(page.getByTestId("clmm-prepare-btn")).toBeDisabled();
    await expect(page.getByTestId("clmm-prepare-rent")).toContainText("you have 0.0413 SOL");
    expect(st.txs).toEqual([]);
  });

  test("Solana lane: the wallet with exactly rent + fees + its minimum can make it", async ({ page }) => {
    const pool = openClmmAddress(1);
    await serve(page, "on", BOOK());
    const st: Sent = { txs: [], landed: false };
    await injectSolWallet(page, Keypair.generate());
    await mockWallet(page, st);
    await balance(page, 40_354_080 + 105_000 + 890_880);
    await hide(page, rangeAccounts(pool).map((a) => a.key), async () => st.landed);
    await page.goto(`/clmm?pool=${pool}`);
    await connectWallet(page, "solana");
    await expect(page.getByTestId("clmm-prepare-btn")).toHaveText("Create price range", { timeout: 30_000 });
    await expect(page.getByTestId("clmm-prepare-btn")).toBeEnabled();
  });

  test("EVM lane: the account's rent is topped up from gas when the account holds less, then InitTickArray goes through the CPI precompile; the pool takes a position at once", async ({ page }) => {
    const pool = openClmmAddress(1);
    const all = rangeAccounts(pool);
    await serve(page, "on", BOOK());
    await page.addInitScript(evmScript);
    await mockEvmRpc(page, { gasBalanceWei: 10n * 10n ** 18n, baseFeeWei: 10n * 10n ** 9n });
    await mockWallet(page, { txs: [], landed: false });
    await balance(page, 1_000_000); // the wallet's Rome account holds 0.001 SOL: far under the rent
    await hide(page, [all[0].key], async () => (await sentEvm(page)).length >= 2);
    await page.goto(`/clmm?pool=${pool}`);
    await connectWallet(page, "evm");
    await expect(page.getByTestId("clmm-prepare")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("clmm-prepare-rent")).toContainText("of rent for the price-range account, moved in from gas.", { timeout: 30_000 });
    await page.getByTestId("clmm-prepare-btn").click();
    await expect.poll(async () => (await sentEvm(page)).length, { timeout: 30_000 }).toBe(2);
    const sent = await sentEvm(page);
    expect(sent.map((t) => t.to.toLowerCase())).toEqual([HELPER, CPI]);
    expect(sent[0].data.slice(0, 10)).toBe(new ethers.Interface(["function swap_gas_to_lamports(uint64 lamports)"]).getFunction("swap_gas_to_lamports")!.selector);
    const invoke = new ethers.Interface(["function invoke(bytes32 program_id, (bytes32 pubkey, bool is_signer, bool is_writable)[] accounts, bytes data)"]).decodeFunctionData("invoke", sent[1].data);
    expect(ethers.getBytes(invoke[2])[0]).toBe(1); // InitTickArray
    expect(Buffer.from(ethers.getBytes(invoke[2])).readInt32LE(1)).toBe(all[0].start);
    await expect(page.getByTestId("clmm-prepare")).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByTestId("clmm-open-btn")).toBeVisible();
  });

  test("EVM lane: an account that already holds the rent needs no top-up: one transaction", async ({ page }) => {
    const pool = openClmmAddress(1);
    await serve(page, "on", BOOK());
    await page.addInitScript(evmScript);
    await mockEvmRpc(page, { gasBalanceWei: 10n * 10n ** 18n, baseFeeWei: 10n * 10n ** 9n });
    await mockWallet(page, { txs: [], landed: false }); // getBalance answers 5 SOL
    await hide(page, [rangeAccounts(pool)[0].key], async () => (await sentEvm(page)).length >= 1);
    await page.goto(`/clmm?pool=${pool}`);
    await connectWallet(page, "evm");
    await expect(page.getByTestId("clmm-prepare")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("clmm-prepare-btn")).toBeEnabled({ timeout: 30_000 });
    await expect(page.getByTestId("clmm-prepare-rent")).toHaveCount(0); // nothing is moved in from gas, so the card says nothing of it
    await page.getByTestId("clmm-prepare-btn").click();
    await expect(page.getByTestId("clmm-prepare")).toHaveCount(0, { timeout: 30_000 });
    expect((await sentEvm(page)).map((t) => t.to.toLowerCase())).toEqual([CPI]);
  });

  /** Every price-range account of the chain's first configured pool, as its config names it and as the program derives it: the config says they exist, the chain does not (until `landed`). */
  const configuredArrays = () => Object.entries(base.tickArrays).flatMap(([start, addr]) => [
    addr,
    PublicKey.findProgramAddressSync([Buffer.from("tick_array"), new PublicKey(base.pool).toBuffer(), i32(Number(start))], new PublicKey(program))[0].toBase58(),
  ]);

  test("a configured pool: the card is decided from the chain, not the config; one transaction makes the account and the card clears", async ({ page }) => {
    await serve(page, "on", BOOK());
    const st: Sent = { txs: [], landed: false };
    await injectSolWallet(page, Keypair.generate());
    await mockWallet(page, st);
    await hide(page, configuredArrays(), async () => st.landed);
    await page.goto("/clmm");
    await connectWallet(page, "solana");
    await expect(page.getByTestId("clmm-prepare")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("clmm-open-btn")).toHaveCount(0);
    expect(st.txs).toEqual([]);
    await page.getByTestId("clmm-prepare-btn").click();
    await expect.poll(() => st.txs.length, { timeout: 30_000 }).toBe(1);
    await expect(page.getByTestId("clmm-prepare")).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByTestId("clmm-open-btn")).toBeVisible();
  });

  test("a configured pool whose price-range account exists on the chain never shows the card", async ({ page }) => {
    await serve(page, "on", BOOK());
    await injectSolWallet(page, Keypair.generate());
    await mockWallet(page, { txs: [], landed: false });
    await page.goto("/clmm");
    await connectWallet(page, "solana");
    await expect(page.getByTestId("clmm-price")).not.toHaveText("—", { timeout: 20_000 });
    await expect(page.getByTestId("clmm-open-btn")).toBeVisible();
    await expect(page.getByTestId("clmm-prepare")).toHaveCount(0);
  });

  test("a pool that has its price-range account never shows the card", async ({ page }) => {
    await serve(page, "on", BOOK());
    await injectSolWallet(page, Keypair.generate());
    await mockWallet(page, { txs: [], landed: false });
    await page.goto(`/clmm?pool=${openClmmAddress(1)}`);
    await connectWallet(page, "solana");
    await expect(page.getByTestId("clmm-price")).not.toHaveText("—", { timeout: 20_000 });
    await expect(page.getByTestId("clmm-open-btn")).toBeVisible();
    await expect(page.getByTestId("clmm-prepare")).toHaveCount(0);
  });
});

test.describe("open-pools on: a pool the book does not serve", () => {
  test.setTimeout(120_000);
  const spot = () => {
    const starts = Object.keys(base.tickArrays).map(Number).sort((a, b) => a - b);
    const tick = starts[Math.floor(starts.length / 2)] + 44 * base.tickSpacing;
    return { lower: tick - 5 * 8, upper: tick + 5 * 8 };
  };
  const i32 = (v: number) => { const b = Buffer.alloc(4); b.writeInt32LE(v); return b; };
  const positionOf = (pool: string, owner: Keypair, lower: number, upper: number) => {
    const [pda] = PublicKey.findProgramAddressSync([Buffer.from("position"), new PublicKey(pool).toBuffer(), owner.publicKey.toBuffer(), i32(lower), i32(upper)], new PublicKey(program));
    return { [pda.toBase58()]: { owner: program, data: positionBytes(pool, owner.publicKey.toBase58(), lower, upper, 10n ** 9n) } };
  };

  test("the range screen reads the pool from the chain: Open pool + Unlisted, Add asks Add anyway, Withdraw is never asked and sends", async ({ page }) => {
    const kp = Keypair.generate();
    const pool = realPool(program, base.mint0, base.mint1);
    const { lower, upper } = spot();
    const seen = await serve(page, "on", { listed: [], unlisted: [] }, { positions: [{ pool, lower, upper }] });
    const st: Sent = { txs: [], landed: false };
    await injectSolWallet(page, kp);
    await mockWallet(page, st, positionOf(pool, kp, lower, upper));
    await page.goto(`/clmm?pool=${pool}`);
    await connectWallet(page, "solana");
    const marks = page.getByTestId("clmm-open-marks");
    await expect(marks).toBeVisible({ timeout: 30_000 });
    await expect(marks.getByTestId("open-pool-marker")).toHaveText("Open pool");
    await expect(marks.getByTestId("unlisted-badge")).toHaveText("Unlisted"); // the book ANSWERED without the pool: Unlisted
    await expect(marks.getByTestId("listing-unknown-badge")).toHaveCount(0);
    await expect(page.getByTestId("indexing-badge")).toHaveCount(0);
    await expect(page.getByTestId("clmm-unknown-pool")).toHaveCount(0);
    await expect(page.getByTestId("clmm-pool-picker")).toContainText("open pool");
    expect(seen.urls.some((x) => x.includes(`pools=${pool}`))).toBe(true);
    await expect(page.getByTestId("clmm-price")).not.toHaveText("—", { timeout: 20_000 });
    await look(page, "clmm-chain-read");
    await page.getByTestId("clmm-amount").fill("0.01");
    await expect(page.getByTestId("clmm-preview")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("clmm-open-btn").click();
    await expect(page.getByTestId("clmm-review")).toBeVisible();
    await expect(page.getByTestId("clmm-review-facts")).toContainText("Not listed.");
    await expect(page.getByTestId("clmm-confirm")).toHaveText("Add anyway");
    expect(st.txs).toEqual([]);
    await page.getByTestId("clmm-review-cancel").click();
    const part = page.getByTestId(`clmm-part-50-${lower}-${upper}`);
    await expect(part).toBeVisible({ timeout: 30_000 });
    await part.click();
    await expect(page.getByTestId("clmm-review")).toHaveCount(0);
    await expect.poll(() => st.txs.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
  });

  test("the book is down (429): the pool is still reached from the chain, its listing is unknown (never Unlisted), the Add review does not say Not listed, Withdraw is never asked", async ({ page }) => {
    const kp = Keypair.generate();
    const pool = realPool(program, base.mint0, base.mint1);
    const { lower, upper } = spot();
    await serve(page, "on", { listed: [], unlisted: [] }, { bookFails: true, positions: [{ pool, lower, upper }] });
    const st: Sent = { txs: [], landed: false };
    await injectSolWallet(page, kp);
    await mockWallet(page, st, positionOf(pool, kp, lower, upper));
    await page.goto(`/clmm?pool=${pool}`);
    await connectWallet(page, "solana");
    const marks = page.getByTestId("clmm-open-marks");
    await expect(marks).toBeVisible({ timeout: 30_000 });
    await expect(marks.getByTestId("open-pool-marker")).toHaveText("Open pool");
    await expect(marks.getByTestId("listing-unknown-badge")).toHaveText("Listing unknown");
    await expect(marks.getByTestId("unlisted-badge")).toHaveCount(0);
    await expect(page.getByTestId("clmm-unknown-pool")).toHaveCount(0);
    await expect(page.getByTestId("clmm-price")).not.toHaveText("—", { timeout: 20_000 });
    await page.getByTestId("clmm-amount").fill("0.01");
    await expect(page.getByTestId("clmm-preview")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("clmm-open-btn").click();
    await expect(page.getByTestId("clmm-review")).toBeVisible();
    await expect(page.getByTestId("clmm-review-facts")).toContainText("Couldn't check the listing.");
    await expect(page.getByTestId("clmm-review-facts")).not.toContainText("Not listed");
    await expect(page.getByTestId("clmm-confirm")).toHaveText("Add anyway");
    expect(st.txs).toEqual([]);
    await page.getByTestId("clmm-review-cancel").click();
    const part = page.getByTestId(`clmm-part-50-${lower}-${upper}`);
    await expect(part).toBeVisible({ timeout: 30_000 });
    await part.click();
    await expect(page.getByTestId("clmm-review")).toHaveCount(0);
    await expect.poll(() => st.txs.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
  });

  test("an address that is not a pool of the program is still not found", async ({ page }) => {
    await serve(page, "on", { listed: [], unlisted: [] });
    await page.goto(`/clmm?pool=${openClmmAddress(3)}`); // an account at a non-canonical address: not a pool of the program
    await expect(page.getByTestId("clmm-unknown-pool")).toBeVisible({ timeout: 30_000 });
  });

  test("Positions lists a position in a pool the book does not serve, marked Open pool, and Manage opens it", async ({ page }) => {
    const kp = Keypair.generate();
    const pool = realPool(program, base.mint0, base.mint1);
    const { lower, upper } = spot();
    await serve(page, "on", { listed: [], unlisted: [] }, { positions: [{ pool, lower, upper }] });
    await injectSolWallet(page, kp);
    await mockWallet(page, { txs: [], landed: false }, positionOf(pool, kp, lower, upper));
    await page.goto("/positions");
    await connectWallet(page, "solana");
    const card = page.getByTestId(`clmm-portfolio-${lower}-${upper}`);
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card.getByTestId("clmm-portfolio-open")).toHaveText("Open pool");
    await expect(card.getByTestId("clmm-portfolio-manage")).toHaveAttribute("href", `/clmm?pool=${pool}`);
    await look(page, "clmm-positions-chain-read");
  });

  test("the book fails to answer for the extra pools: the positions in the configured pools still show, with the note", async ({ page }) => {
    const kp = Keypair.generate();
    const { lower, upper } = spot();
    const cfgLower = lower - 64 * 3, cfgUpper = upper + 64 * 3;
    const cfgPos = (() => {
      const [pda] = PublicKey.findProgramAddressSync([Buffer.from("position"), new PublicKey(base.pool).toBuffer(), kp.publicKey.toBuffer(), i32(cfgLower), i32(cfgUpper)], new PublicKey(program));
      return { [pda.toBase58()]: { owner: program, data: positionBytes(base.pool, kp.publicKey.toBase58(), cfgLower, cfgUpper, 10n ** 9n) } };
    })();
    await serve(page, "on", BOOK(), { positions: [{ pool: base.pool, lower: cfgLower, upper: cfgUpper }, { pool: openClmmAddress(1), lower, upper }], bookFails: true });
    await injectSolWallet(page, kp);
    await mockWallet(page, { txs: [], landed: false }, { ...cfgPos, ...positionOf(openClmmAddress(1), kp, lower, upper) });
    await page.goto("/positions");
    await connectWallet(page, "solana");
    await expect(page.getByTestId(`clmm-portfolio-${cfgLower}-${cfgUpper}`)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("clmm-positions-read-failed")).toBeVisible();
  });
});

test.describe("open-pools on: Positions", () => {
  test.setTimeout(120_000);

  test("a position in a pool the wallet never opened on this device is listed, marked Open pool, and Manage opens that pool", async ({ page }) => {
    const kp = Keypair.generate();
    const starts = Object.keys(base.tickArrays).map(Number).sort((a, b) => a - b);
    const tick = starts[Math.floor(starts.length / 2)] + 44 * base.tickSpacing;
    const lower = tick - 5 * base.tickSpacing, upper = tick + 5 * base.tickSpacing;
    const i32 = (v: number) => { const b = Buffer.alloc(4); b.writeInt32LE(v); return b; };
    const pool = openClmmAddress(1);
    const [pda] = PublicKey.findProgramAddressSync([Buffer.from("position"), new PublicKey(pool).toBuffer(), kp.publicKey.toBuffer(), i32(lower), i32(upper)], new PublicKey(program));
    const seen = await serve(page, "on", BOOK(), { positions: [{ pool, lower, upper }] });
    await injectSolWallet(page, kp);
    await mockWallet(page, { txs: [], landed: false }, { [pda.toBase58()]: { owner: program, data: positionBytes(pool, kp.publicKey.toBase58(), lower, upper, 10n ** 9n) } });
    await page.goto("/positions");
    await connectWallet(page, "solana");
    const card = page.getByTestId(`clmm-portfolio-${lower}-${upper}`);
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card.getByTestId("clmm-portfolio-open")).toHaveText("Open pool");
    await expect(card.getByTestId("clmm-portfolio-manage")).toHaveAttribute("href", `/clmm?pool=${pool}`);
    expect(seen.urls.some((s) => s.includes(`pools=${pool}`))).toBe(true);
    await look(page, "clmm-positions");
  });

  test("a position in a pool the book does not know is not listed, and says nothing false", async ({ page }) => {
    const kp = Keypair.generate();
    await serve(page, "on", { listed: [], unlisted: [] }, { positions: [{ pool: openClmmAddress(3), lower: 0, upper: 64 }] });
    await injectSolWallet(page, kp);
    await mockWallet(page, { txs: [], landed: false });
    await page.goto("/positions");
    await connectWallet(page, "solana");
    await expect(page.getByTestId("clmm-portfolio-open")).toHaveCount(0);
  });
});

test.describe("open-pools on: creating a concentrated pool", () => {
  test.setTimeout(120_000);

  const openCreate = openCreateFlow;

  test("the review names the pair, tier and initial price, the rent and no creation fee; a price far from the oracle warns; nothing is sent before the confirm", async ({ page }) => {
    await serve(page, "on", { listed: [], unlisted: [] });
    await openCreate(page, 2_000_000_000);
    await page.getByTestId("clmm-tier-1.00%").click(); // the stub chain already has this pair at 0.30%
    await page.getByTestId("clmm-price").fill("0.005");
    await expect(page.getByTestId("create-clmm-btn")).toHaveText("Create pool");
    await page.getByTestId("create-clmm-btn").click();
    const review = page.getByTestId("create-review");
    await expect(review).toBeVisible();
    await expect(page.getByTestId("create-review-pair")).toContainText("1.00% · concentrated");
    await expect(page.getByTestId("create-review-price")).toContainText("Initial price 1 ");
    await expect(page.getByTestId("create-review-rent")).toHaveText(/^About 0\.\d{4} SOL of rent for the pool, 2 vaults and \d price-range accounts? \(0\.\d{4} SOL( each)?\)$/);
    await expect(page.getByTestId("create-review-network")).toHaveText(/^Network fees up to about 0\.000\d+ SOL; your wallet keeps 0\.000\d+ SOL$/);
    await expect(page.getByTestId("create-review-fee")).toHaveText("No creation fee");
    await expect(page.getByTestId("create-review-warning")).toContainText("oracle");
    await expect(page.getByTestId("create-review-warning")).toContainText("below");
    const oracle = ((await page.getByTestId("create-review-warning").textContent()) ?? "").match(/oracle ([\d,.]+)/)![1].replace(/,/g, ""); // token 1 per token 0 at the oracle, whichever way the mints sort
    await look(page, "clmm-create-review");
    await page.getByTestId("create-review-back").click();
    await expect(review).toHaveCount(0);
    await page.getByTestId("create-clmm-btn").click();
    await page.getByTestId("clmm-price").fill(oracle); // a changed price closes the review
    await expect(review).toHaveCount(0);
    await page.getByTestId("create-clmm-btn").click();
    await expect(page.getByTestId("create-review-warning")).toHaveCount(0); // within 5% of the oracle's price
  });
});

test.describe("open-pools off: nothing changes", () => {
  test.setTimeout(120_000);

  test("create-clmm on, open-pools off: the concentrated create still goes through the review (rent, no creation fee, the oracle warning)", async ({ page }) => {
    await serve(page, "off", { listed: [], unlisted: [] });
    await openCreateFlow(page, 2_000_000_000);
    await page.getByTestId("clmm-tier-1.00%").click();
    await page.getByTestId("clmm-price").fill("0.005");
    await page.getByTestId("create-clmm-btn").click();
    await expect(page.getByTestId("create-review")).toBeVisible();
    await expect(page.getByTestId("create-review-fee")).toHaveText("No creation fee");
    await expect(page.getByTestId("create-review-warning")).toContainText("oracle");
  });

  test("no open concentrated row, no request for them, and an open pool's address is not found", async ({ page }) => {
    const seen = await serve(page, "off", BOOK());
    await page.goto("/pools");
    await expect(page.getByTestId("pool-row").first()).toBeVisible();
    await expect(page.locator('[data-clmm-open="yes"]')).toHaveCount(0);
    await expect(page.getByTestId("pools-show-all")).toHaveCount(0);
    await page.goto(`/clmm?pool=${openClmmAddress(1)}`);
    await expect(page.getByTestId("clmm-unknown-pool")).toBeVisible({ timeout: 20_000 });
    expect(seen.urls).toEqual([]);
  });
});
