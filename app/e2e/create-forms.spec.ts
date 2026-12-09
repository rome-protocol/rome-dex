/**
 * create-forms.spec.ts — the create-pool forms (simple and concentrated) and Find a pool, before anything is sent.
 *   - the opening price follows the market (the app's /api/price): the second amount, or the CLMM initial price, is
 *     prefilled; one fact line says how far the person's price is from the market; with no price it says so and never blocks
 *   - a pasted mint is named from the chain (configured token, Metaplex metadata, no metadata -> short mint, Token-2022 refused);
 *     a failed network read is told apart from "not a token mint"
 *   - every grey button says why; balances and Max (full decimals, no commas); "Insufficient X"; the amount box keeps one dot
 *   - plain SOL is wrapped in the same Solana transaction when a seed side is SOL
 *   - a pool in the OTHER mint order is found, and a create of a pair that already has one is refused (simple and concentrated)
 *   - EVM wallet: the whole sequence (tokens + fees of every step) is checked before the first prompt; step labels name each
 *     prompt; a failure after the setup landed says so, never "Nothing moved"
 * /api/price, the Solana RPC (/rpc) and the chain's EVM RPC are answered by this file, so the numbers are exact and nothing
 * reaches a chain. Screenshots go to $CREATE_SHOTS when it is set.
 */
import { type Page, type APIRequestContext } from "@playwright/test";
import { test, expect } from "./fixtures";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, NATIVE_MINT } from "@solana/spl-token";
import { getBase58Decoder, getTransactionDecoder, getCompiledTransactionMessageDecoder } from "@solana/kit";
import { connectWallet, mockEvmRpc, openTokenPicker, pickToken, pasteToken, clickCreateClmm } from "./helpers";
import { injectSolWallet } from "./testWallets";
import { evmPdaFor } from "../lib/walletActions";
import { fmtShort, fmtPlain } from "../lib/amounts.mjs";
import { resolveCreatePool, CREATE_FEE_TIERS, configPdaFor } from "../lib/createPool";
import { orderMints, poolPdaFor as clmmPoolPdaFor } from "../lib/clmm-create";
import { listedPoolHref } from "../lib/findPool";
import { metadataAddress, METADATA_PROGRAM, TOKEN_PROGRAM, TOKEN_2022_PROGRAM } from "../lib/tokenMeta.mjs";

const SHOTS = process.env.CREATE_SHOTS;
const EVM_ADDR = "0x1111222233334444555566667777888899990000";
const MOCK_HASH = "0x" + "ab".repeat(32);
const HELPER = "0xff00000000000000000000000000000000000009", CPI = "0xff00000000000000000000000000000000000008";
const SYSTEM = "11111111111111111111111111111111";

// ---- fixtures --------------------------------------------------------------------------------------------------
interface Hadrian { romeEvmProgramId: string; dexProgram: string; clmmProgram: string; usdc: PublicKey; wsol: PublicKey }
async function hadrian(request: APIRequestContext): Promise<Hadrian> {
  const chains = (await (await request.get("/api/chains", { maxRetries: 3 })).json()) as { chainId: string; romeEvmProgramId: string; dex: { dexProgram: string; tiers: { pairId: string; tier: string; mintA: string; mintB: string }[] }; clmm: { program: string } }[];
  const c = chains.find((x) => x.chainId === "200010")!;
  const t = c.dex.tiers.find((x) => x.pairId === "USDC-SOL" && x.tier === "0.30%")!;
  return { romeEvmProgramId: c.romeEvmProgramId, dexProgram: c.dex.dexProgram, clmmProgram: c.clmm.program, usdc: new PublicKey(t.mintA), wsol: new PublicKey(t.mintB) };
}
const ata = (owner: PublicKey, mint: PublicKey) => getAssociatedTokenAddressSync(mint, owner, true).toBase58();

const str = (s: string, pad = 0) => { const b = Buffer.from(s, "utf8"); const out = Buffer.alloc(4 + Math.max(b.length, pad)); out.writeUInt32LE(Math.max(b.length, pad)); b.copy(out, 4); return out; };
const mintBytes = (decimals: number, len = 82) => { const d = Buffer.alloc(len); d[44] = decimals; d[45] = 1; return d; };
const metaplexBytes = (mint: PublicKey, name: string, symbol: string) =>
  Buffer.concat([Buffer.from([4]), Buffer.alloc(32, 7), mint.toBuffer(), str(name, 32), str(symbol, 10), str("", 200), Buffer.alloc(3)]);
const acct = (owner: string, data: Buffer, lamports = 1_461_600) => ({ data: [data.toString("base64"), "base64"], executable: false, lamports, owner, rentEpoch: 0, space: data.length });

/** A SwapV2 pool account (program/src/state.rs layout) seeded in exactly the order (a, b), the derivation of (a, b, feeBps).
 *  exactOrder: Hadrian's USDC/SOL pools were made before CreatePool required mint A < mint B, so they sit at the USDC-first address. */
function poolBytes(program: PublicKey, a: PublicKey, b: PublicKey, feeBps: number) {
  const r = resolveCreatePool(program, a, b, feeBps, { exactOrder: true });
  const tier = CREATE_FEE_TIERS.find((t) => t.feeBps === feeBps)!;
  const d = Buffer.alloc(308);
  d[0] = 2; d[1] = 1; d[2] = PublicKey.findProgramAddressSync([r.pool.toBuffer()], program)[1];
  new PublicKey(TOKEN_PROGRAM).toBuffer().copy(d, 3); // the pool's token program (offset 3): the classic one, so the pool is routable
  r.vaultA.toBuffer().copy(d, 35); r.vaultB.toBuffer().copy(d, 67); r.lpMint.toBuffer().copy(d, 99);
  a.toBuffer().copy(d, 131); b.toBuffer().copy(d, 163);
  d.writeBigUInt64LE(tier.fees.tradeNum, 195); d.writeBigUInt64LE(tier.fees.tradeDen, 203); d.writeBigUInt64LE(tier.fees.ownerNum, 211); d.writeBigUInt64LE(tier.fees.ownerDen, 219);
  return { addr: r.pool.toBase58(), data: d };
}

/** The just-created pool is a classic-token pool: its page offers trade and Add (no "Not tradeable" / "Not supported"). */
async function expectTradeable(page: Page) {
  await expect(page.getByTestId("liquidity-panel")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("liq-tab-add")).toBeVisible();
  await expect(page.getByTestId("open-pool-no-trade")).toHaveCount(0);
  await expect(page.getByTestId("open-pool-no-liquidity")).toHaveCount(0);
  await expect(page.getByText(/Not tradeable/)).toHaveCount(0);
  await expect(page.getByText(/Not supported/)).toHaveCount(0);
}

/** The accounts of a just-created simple pool (USDC / SOL, 0.30%) on the stub chain, as the program leaves them: the state, both mints, the creator's LP account, both vaults and the LP mint. */
function seedCreatedPool(st: SolState, h: Hadrian, creator: PublicKey) {
  const program = new PublicKey(h.dexProgram);
  const r = resolveCreatePool(program, h.usdc, h.wsol, 30);
  const [a, b] = r.mints;
  const pool = poolBytes(program, a, b, 30);
  const dec = (m: PublicKey) => (m.equals(h.wsol) ? 9 : 6);
  const token = (mint: PublicKey, owner: PublicKey, amount: bigint) => { const d = Buffer.alloc(165); mint.toBuffer().copy(d, 0); owner.toBuffer().copy(d, 32); d.writeBigUInt64LE(amount, 64); d[108] = 1; return d; };
  const lp = mintBytes(6); lp.writeBigUInt64LE(1_000_000_000n, 36);
  st.accounts[pool.addr] = acct(h.dexProgram, pool.data);
  st.accounts[a.toBase58()] = acct(TOKEN_PROGRAM, mintBytes(dec(a)));
  st.accounts[b.toBase58()] = acct(TOKEN_PROGRAM, mintBytes(dec(b)));
  st.accounts[r.vaultA.toBase58()] = acct(TOKEN_PROGRAM, token(a, r.authority, 10_000_000n));
  st.accounts[r.vaultB.toBase58()] = acct(TOKEN_PROGRAM, token(b, r.authority, 500_000_000n));
  st.accounts[r.lpMint.toBase58()] = acct(TOKEN_PROGRAM, lp);
  st.accounts[r.destination.toBase58()] = acct(TOKEN_PROGRAM, token(r.lpMint, creator, 1_000_000_000n));
  return pool.addr;
}

// ---- /api/price -------------------------------------------------------------------------------------------------
async function mockPrices(page: Page, prices: Record<string, number | null> = { SOL: 94, USDC: 1 }, stale = false, sources: Record<string, string> = {}) {
  await page.route((url) => url.pathname === "/api/price", (route) => {
    const out: Record<string, unknown> = {};
    for (const [sym, price] of Object.entries(prices)) out[sym] = price == null ? null : { price, decimals: 8, updatedAt: Math.floor(Date.now() / 1000), stale, source: sources[sym] ?? "pyth" };
    return route.fulfill({ json: { prices: out } });
  });
}

// ---- the Solana RPC (/rpc) ---------------------------------------------------------------------------------------
interface SolState {
  plain: number; tokens: Record<string, string>; accounts: Record<string, ReturnType<typeof acct>>;
  sent: string[]; landed: boolean; netDown?: boolean; metaCalls: number; rentPerByte?: number;
}
const newSol = (): SolState => ({ plain: 0, tokens: {}, accounts: {}, sent: [], landed: false, metaCalls: 0 });
async function mockSolRpc(page: Page, st: SolState) {
  await page.route((url) => url.pathname === "/rpc", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { id: number; method: string; params: unknown[] };
    if (st.netDown) return route.fulfill({ status: 503, body: "down" });
    const ok = (result: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result }) });
    switch (body.method) {
      case "getBalance": return ok({ context: { slot: 1 }, value: st.plain });
      case "getTokenAccountBalance": {
        const amount = st.tokens[String(body.params[0])];
        if (amount === undefined) return route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32602, message: "Invalid param: could not find account" } }) });
        return ok({ context: { slot: 1 }, value: { amount, decimals: 6, uiAmount: 0, uiAmountString: "0" } });
      }
      case "getMultipleAccounts": {
        const keys = body.params[0] as string[];
        st.metaCalls += 1;
        return ok({ context: { slot: 1 }, value: keys.map((k) => st.accounts[k] ?? null) });
      }
      case "getAccountInfo": return ok({ context: { slot: 1 }, value: st.accounts[String(body.params[0])] ?? null });
      case "getMinimumBalanceForRentExemption": return ok(Math.round((Number(body.params[0]) + 128) * (st.rentPerByte ?? 6960)));
      case "getLatestBlockhash": return ok({ context: { slot: 1 }, value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1_000 } });
      case "simulateTransaction": return ok({ context: { slot: 1 }, value: { err: null, unitsConsumed: 30_000, logs: [] } });
      case "getRecentPrioritizationFees": return ok([]);
      case "getBlockHeight": return ok(900);
      case "sendTransaction": {
        const b64 = (body.params as string[])[0];
        const bytes = Buffer.from(b64, "base64");
        st.sent.push(b64);
        st.landed = true;
        return ok(getBase58Decoder().decode(bytes.subarray(bytes.length - 64)));
      }
      case "getSignatureStatuses": return ok({ context: { slot: 1 }, value: [st.landed ? { slot: 2, confirmations: null, err: null, confirmationStatus: "confirmed" } : null] });
      default: return ok(null);
    }
  });
}

async function shot(page: Page, testid: string, name: string) {
  if (!SHOTS) return;
  await page.setViewportSize({ width: 560, height: 1900 });
  await page.addStyleTag({ content: ".top { position: static !important; }" });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByTestId(testid).screenshot({ path: `${SHOTS}/${name}.png` });
}

/** Both looks at 1440 and 390 wide into $OPEN_POOLS_SHOTS (run with E2E_THEME=on); nothing when it is not set. */
async function lookShots(page: Page, name: string) {
  const dir = process.env.OPEN_POOLS_SHOTS;
  if (!dir) return;
  await page.addStyleTag({ content: "*{animation:none!important;transition:none!important}" });
  for (const l of ["light", "dark"] as const) {
    await page.evaluate((v) => {
      const root = document.documentElement;
      root.setAttribute("data-rome-theme", v); root.setAttribute("data-theme", v); root.classList.toggle("dark", v === "dark"); root.style.colorScheme = v;
    }, l);
    for (const [w, h] of [[1440, 900], [390, 844]] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(250);
      await page.screenshot({ path: `${dir}/${name}-${l}-${w}.png`, fullPage: true });
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

async function openSimple(page: Page) {
  await page.getByTestId("create-pool-toggle").click();
  await page.getByTestId("choose-simple").click();
  await expect(page.getByTestId("create-pool-panel")).toBeVisible();
}
async function openClmm(page: Page) {
  await page.getByTestId("create-pool-toggle").click();
  await page.getByTestId("choose-concentrated").click();
  await expect(page.getByTestId("create-clmm-panel")).toBeVisible();
}
const createBtn = (page: Page) => page.getByTestId("create-pool-btn");
const clmmBtn = (page: Page) => page.getByTestId("create-clmm-btn");

// ======================================================================================================
test.describe("Create a simple pool: the opening price follows the market", () => {
  test.beforeEach(async ({ page }) => { await mockSolRpc(page, newSol()); });

  test("the second amount is filled at the market ratio; editing it up or down shows how far from the market", async ({ page }) => {
    await mockPrices(page);
    await page.goto("/pools");
    await openSimple(page);
    await pickToken(page, "pool-token-a", "SOL");
    await pickToken(page, "pool-token-b", "USDC");
    const line = page.getByTestId("create-pool-price-line");
    await expect(line).toContainText("1 SOL = 94 USDC at the market");
    await page.getByTestId("seed-a").fill("2");
    await expect(page.getByTestId("seed-b")).toHaveValue("188");
    await expect(line).toContainText("1 SOL = 94 USDC · market 94 · 0.0% from market");
    await shot(page, "create-pool-panel", "simple-prefilled-market");
    // Up: the person's own price (the second box is theirs now).
    await page.getByTestId("seed-b").fill("200");
    await expect(line).toContainText("1 SOL = 100 USDC · market 94 · 6.4% above market");
    await page.getByTestId("seed-a").fill("4");
    await expect(page.getByTestId("seed-b")).toHaveValue("200"); // their price is not overwritten
    await expect(line).toContainText("1 SOL = 50 USDC · market 94 · 46.8% below market");
    await shot(page, "create-pool-panel", "simple-below-market");
    // Back to the market in one click.
    await page.getByTestId("create-pool-use-market").click();
    await expect(page.getByTestId("seed-b")).toHaveValue("376");
    await expect(line).toContainText("0.0% from market");
    // An own price, then both boxes cleared: typing again follows the market (no "Use market price" needed).
    await page.getByTestId("seed-b").fill("200");
    await page.getByTestId("seed-b").fill("");
    await page.getByTestId("seed-a").fill("");
    await page.getByTestId("seed-a").fill("1");
    await expect(page.getByTestId("seed-b")).toHaveValue("94");
  });

  test("typing the second amount first fills the first at the market; the box typed by hand leads", async ({ page }) => {
    await mockPrices(page);
    await page.goto("/pools");
    await openSimple(page);
    await pickToken(page, "pool-token-a", "SOL");
    await pickToken(page, "pool-token-b", "USDC");
    const line = page.getByTestId("create-pool-price-line");
    await page.getByTestId("seed-b").fill("188");
    await expect(page.getByTestId("seed-a")).toHaveValue("2");
    await expect(line).toContainText("1 SOL = 94 USDC · market 94 · 0.0% from market");
    await expect(page.getByTestId("create-pool-use-market")).toHaveCount(0);
    await page.getByTestId("seed-b").fill("94"); // the leading box changes: the other follows
    await expect(page.getByTestId("seed-a")).toHaveValue("1");
    await shot(page, "create-pool-panel", "simple-second-amount-leads");
    // Editing the following box makes the price the person's own.
    await page.getByTestId("seed-a").fill("2");
    await expect(page.getByTestId("seed-b")).toHaveValue("94");
    await expect(line).toContainText("1 SOL = 47 USDC · market 94 · 50.0% below market");
    await page.getByTestId("seed-b").fill("200"); // their price: the first box is not overwritten
    await expect(page.getByTestId("seed-a")).toHaveValue("2");
    // Back to the market: the first box follows the second again.
    await page.getByTestId("create-pool-use-market").click();
    await expect(page.getByTestId("seed-a")).toHaveValue("2.127659574");
    await expect(line).toContainText("0.0% from market");
  });

  test("the other order (USDC first) fills the ratio the other way", async ({ page }) => {
    await mockPrices(page);
    await page.goto("/pools");
    await openSimple(page);
    await pickToken(page, "pool-token-a", "USDC");
    await pickToken(page, "pool-token-b", "SOL");
    await page.getByTestId("seed-a").fill("94");
    await expect(page.getByTestId("seed-b")).toHaveValue("1");
    await expect(page.getByTestId("create-pool-price-line")).toContainText("market 0.01064 · 0.0% from market");
  });

  test("a stale price says so; no price for a token says the amounts set the opening price and never blocks", async ({ page, request }) => {
    const h = await hadrian(request);
    await mockPrices(page, { SOL: 94, USDC: 1 }, true);
    const st = newSol();
    const zed = Keypair.generate().publicKey;
    st.accounts[zed.toBase58()] = acct(TOKEN_PROGRAM, mintBytes(6));
    st.accounts[metadataAddress(zed.toBase58())] = acct(METADATA_PROGRAM, metaplexBytes(zed, "Zed Coin", "ZED"));
    await mockSolRpc(page, st);
    await page.goto("/pools");
    await openSimple(page);
    await pickToken(page, "pool-token-a", "SOL");
    await pickToken(page, "pool-token-b", "USDC");
    await page.getByTestId("seed-a").fill("1");
    await expect(page.getByTestId("create-pool-price-line")).toContainText("(price may be out of date)");
    // A custom token has no market price, even though its symbol could be anything.
    await pasteToken(page, "pool-token-b", zed.toBase58());
    await expect(page.getByTestId("pool-token-b-name")).toContainText("ZED");
    await expect(page.getByTestId("pool-token-b")).not.toContainText("decimals");
    await page.getByTestId("seed-a").fill("3");
    await expect(page.getByTestId("seed-b")).toHaveValue(""); // nothing to fill from
    await expect(page.getByTestId("create-pool-price-line")).toContainText("No market price for ZED; the amounts you enter set the opening price.");
    await page.getByTestId("seed-b").fill("12");
    await expect(page.getByTestId("create-pool-price-line")).toContainText("1 SOL = 4 ZED · no market price for ZED; your amounts set the opening price.");
    await shot(page, "create-pool-panel", "simple-no-market-price");
    void h;
  });

  test("a token whose on-chain symbol reads SOL is not priced as SOL", async ({ page }) => {
    await mockPrices(page);
    const st = newSol();
    const fake = Keypair.generate().publicKey;
    st.accounts[fake.toBase58()] = acct(TOKEN_PROGRAM, mintBytes(9));
    st.accounts[metadataAddress(fake.toBase58())] = acct(METADATA_PROGRAM, metaplexBytes(fake, "Fake Sol", "SOL"));
    await mockSolRpc(page, st);
    await page.goto("/pools");
    await openSimple(page);
    await pasteToken(page, "pool-token-a", fake.toBase58());
    await expect(page.getByTestId("pool-token-a-name")).toContainText("SOL");
    await pickToken(page, "pool-token-b", "USDC");
    await expect(page.getByTestId("create-pool-price-line")).toContainText("No market price for SOL");
  });
});

test.describe("Create a concentrated pool: the initial price follows the market", () => {
  test("the initial price is prefilled in the pool's own direction and the fact line follows edits", async ({ page }) => {
    await mockPrices(page);
    await mockSolRpc(page, newSol());
    await page.goto("/pools");
    await openClmm(page);
    await pickToken(page, "clmm-token-a", "USDC");
    await pickToken(page, "clmm-token-b", "SOL");
    const price = page.getByTestId("clmm-price");
    const line = page.getByTestId("create-clmm-price-line");
    // The pool quotes token1 per token0 in canonical mint order; the prefill and the line follow that direction.
    const usdc = new PublicKey("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"), sol = NATIVE_MINT;
    const flipped = orderMints(usdc, sol).flipped; // true: SOL is token0
    await expect(price).toHaveValue(flipped ? "94" : "0.0106383");
    await expect(line).toContainText(flipped ? "1 SOL = 94 USDC · market 94 · 0.0% from market" : "1 USDC = 0.01064 SOL · market 0.01064 · 0.0% from market");
    await shot(page, "create-clmm-panel", "clmm-prefilled-market");
    await price.fill(flipped ? "100" : "0.0125");
    await expect(line).toContainText(/above market/);
    await page.getByTestId("create-clmm-use-market").click();
    await expect(price).toHaveValue(flipped ? "94" : "0.0106383");
  });

  test("a new token with no market price takes the old pair's prefilled price away", async ({ page }) => {
    await mockPrices(page);
    const st = newSol();
    const zed = Keypair.generate().publicKey;
    st.accounts[zed.toBase58()] = acct(TOKEN_PROGRAM, mintBytes(6));
    await mockSolRpc(page, st);
    await page.goto("/pools");
    await openClmm(page);
    await pickToken(page, "clmm-token-a", "USDC");
    await pickToken(page, "clmm-token-b", "SOL");
    await expect(page.getByTestId("clmm-price")).not.toHaveValue("");
    await pasteToken(page, "clmm-token-b", zed.toBase58());
    await expect(page.getByTestId("clmm-token-b-name")).toContainText(`${zed.toBase58().slice(0, 4)}…${zed.toBase58().slice(-4)}`);
    await expect(page.getByTestId("clmm-price")).toHaveValue("");
    await expect(page.getByTestId("create-clmm-price-line")).toContainText(/No market price for/);
  });

  test("with no price the box stays empty, the button says so, and a typed price works", async ({ page }) => {
    await mockPrices(page, { SOL: null, USDC: null });
    await mockSolRpc(page, newSol());
    await injectSolWallet(page, Keypair.generate());
    await page.goto("/pools");
    await connectWallet(page, "solana");
    await openClmm(page);
    await pickToken(page, "clmm-token-a", "USDC");
    await pickToken(page, "clmm-token-b", "SOL");
    await expect(page.getByTestId("clmm-price")).toHaveValue("");
    await expect(page.getByTestId("create-clmm-price-line")).toContainText("No market price for SOL or USDC; the price you enter is the opening price.");
    await expect(clmmBtn(page)).toHaveText("Enter the opening price");
    await page.getByTestId("clmm-price").fill("94");
    await expect(clmmBtn(page)).not.toHaveText("Enter the opening price");
    await expect(page.getByTestId("create-clmm-price-line")).toContainText("1 SOL = 94 USDC · no market price for SOL or USDC; the price you entered is the opening price.");
  });
});

test.describe("Token names and read failures", () => {
  test("a configured token pasted by mint needs no read and keeps its symbol and decimals", async ({ page, request }) => {
    const h = await hadrian(request);
    await mockPrices(page);
    const st = newSol();
    await mockSolRpc(page, st);
    await page.goto("/pools");
    await openSimple(page);
    await pasteToken(page, "pool-token-a", h.usdc.toBase58());
    await expect(page.getByTestId("pool-token-a-name")).toContainText("USDC");
    await expect(page.getByTestId("create-pool-panel")).not.toContainText(/decimals/i);
    expect(st.metaCalls).toBe(0);
  });

  test("another mint is named from its on-chain metadata; with none it is the short mint; Token-2022 is refused", async ({ page }) => {
    await mockPrices(page);
    const st = newSol();
    const zed = Keypair.generate().publicKey, bare = Keypair.generate().publicKey, t22 = Keypair.generate().publicKey;
    st.accounts[zed.toBase58()] = acct(TOKEN_PROGRAM, mintBytes(6));
    st.accounts[metadataAddress(zed.toBase58())] = acct(METADATA_PROGRAM, metaplexBytes(zed, "Zed Coin", "ZED"));
    st.accounts[bare.toBase58()] = acct(TOKEN_PROGRAM, mintBytes(9));
    st.accounts[t22.toBase58()] = acct(TOKEN_2022_PROGRAM, mintBytes(9));
    await mockSolRpc(page, st);
    await page.goto("/pools");
    await openSimple(page);
    await pasteToken(page, "pool-token-a", zed.toBase58());
    await expect(page.getByTestId("pool-token-a-name")).toContainText("ZED");
    await expect(page.getByTestId("pool-token-a-name")).toContainText("Zed Coin");
    await expect(page.getByTestId("create-pool-panel")).not.toContainText(/decimals/i);
    await shot(page, "create-pool-panel", "token-named-from-chain");
    await pasteToken(page, "pool-token-a", bare.toBase58());
    await expect(page.getByTestId("pool-token-a-name")).toContainText(`${bare.toBase58().slice(0, 4)}…${bare.toBase58().slice(-4)}`);
    await pasteToken(page, "pool-token-a", t22.toBase58());
    await expect(page.getByTestId("token-paste-error")).toHaveText("Token-2022 tokens can't be used in this form yet.");
  });

  test("a pasted mint whose symbol is a configured token's symbol is told apart by its short mint", async ({ page, request }) => {
    const h = await hadrian(request);
    await mockPrices(page);
    // The registry is not needed: the chain's token list is answered here, with the full name of the configured USDC.
    await page.route((url) => url.pathname === "/api/tokens", (route) =>
      route.fulfill({ json: { tokens: [{ mint: h.usdc.toBase58(), symbol: "USDC", name: "USD Coin", logo: false }] } }));
    const st = newSol();
    const fake = Keypair.generate().publicKey;
    st.accounts[fake.toBase58()] = acct(TOKEN_PROGRAM, mintBytes(6));
    st.accounts[metadataAddress(fake.toBase58())] = acct(METADATA_PROGRAM, metaplexBytes(fake, "Fake Dollar", "USDC"));
    await mockSolRpc(page, st);
    await page.goto("/pools");
    await openSimple(page);
    await pasteToken(page, "pool-token-a", fake.toBase58());
    const short = `${fake.toBase58().slice(0, 4)}…${fake.toBase58().slice(-4)}`;
    await expect(page.getByTestId("pool-token-a-name")).toContainText(`USDC (${short})`);
    await expect(page.getByTestId("pool-token-a-name")).toContainText("Fake Dollar");
    await shot(page, "create-pool-panel", "token-same-symbol-told-apart");
    // the configured USDC itself, pasted by mint, stays plain USDC (no short mint beside it) and now also shows its full name
    await pasteToken(page, "pool-token-a", h.usdc.toBase58());
    await expect(page.getByTestId("pool-token-a-name")).toHaveText("USDC · USD Coin");
  });

  test("a mint typed by hand is read once, when the person pauses, and never flashes 'no token here' mid-word", async ({ page }) => {
    await mockPrices(page);
    const st = newSol();
    const zed = Keypair.generate().publicKey;
    st.accounts[zed.toBase58()] = acct(TOKEN_PROGRAM, mintBytes(6));
    st.accounts[metadataAddress(zed.toBase58())] = acct(METADATA_PROGRAM, metaplexBytes(zed, "Zed Coin", "ZED"));
    await mockSolRpc(page, st);
    await page.goto("/pools");
    await openSimple(page);
    await openTokenPicker(page, "pool-token-a");
    const input = page.getByTestId("token-search");
    await input.pressSequentially(zed.toBase58()); // 43-44 key presses, a few ms apart
    await page.getByTestId("token-row-pasted").click();
    await expect(page.getByTestId("pool-token-a-name")).toContainText("ZED");
    await expect(page.getByTestId("token-paste-error")).toHaveCount(0);
    expect(st.metaCalls).toBe(1);
  });

  test("a failed network read is not 'not a token mint'; a missing or foreign account is", async ({ page }) => {
    await mockPrices(page);
    const st = newSol();
    const gone = Keypair.generate().publicKey, notMint = Keypair.generate().publicKey;
    st.accounts[notMint.toBase58()] = acct(SYSTEM, Buffer.alloc(0), 1000);
    await mockSolRpc(page, st);
    await page.goto("/pools");
    await openSimple(page);
    await openTokenPicker(page, "pool-token-a");
    const input = page.getByTestId("token-search"), err = page.getByTestId("token-paste-error");
    st.netDown = true;
    await input.fill(gone.toBase58());
    await expect(err).toContainText("The network could not be read just now");
    await expect(err).not.toContainText("not a");
    await shot(page, "create-pool-panel", "token-read-failed");
    // The network is back: Try again reads it, and a mint with no account says so plainly.
    st.netDown = false;
    await page.getByTestId("token-paste-retry").click();
    await expect(err).toContainText("No token exists at this address on this chain.");
    await input.fill(notMint.toBase58());
    await expect(err).toContainText("That address is not a token mint.");
    await input.fill("notanaddressatallbutlongenoughtobetried1234567890");
    await expect(err).toContainText("That is not a valid token address.");
  });
});

test.describe("Reasons, balances and Max (Solana wallet)", () => {
  test.setTimeout(90_000);
  let kp: Keypair, h: Hadrian, st: SolState;
  test.beforeEach(async ({ page, request }) => {
    h = await hadrian(request);
    kp = Keypair.generate();
    st = newSol();
    await injectSolWallet(page, kp);
    await mockPrices(page, { SOL: null, USDC: null }); // amounts typed by hand
  });
  async function arrive(page: Page) {
    await mockSolRpc(page, st);
    await page.goto("/pools");
    await connectWallet(page, "solana");
    await openSimple(page);
  }

  test("every grey state says why; Insufficient names the token; the amount box keeps one dot", async ({ page }) => {
    st.tokens[ata(kp.publicKey, h.usdc)] = "1234567891"; // 1,234.567891 USDC
    st.plain = 3_000_000_000;
    await arrive(page);
    await expect(createBtn(page)).toHaveText("Pick the first token");
    await expect(createBtn(page)).toBeDisabled();
    await pickToken(page, "pool-token-a", "USDC");
    await expect(createBtn(page)).toHaveText("Pick the second token");
    await pickToken(page, "pool-token-b", "SOL");
    await expect(createBtn(page)).toHaveText("Enter USDC amount");
    await page.getByTestId("seed-a").fill("1.2");
    await page.getByTestId("seed-a").fill("1.2.3"); // a second dot is refused: the box keeps its text, nothing is rewritten
    await expect(page.getByTestId("seed-a")).toHaveValue("1.2");
    await page.getByTestId("seed-a").fill("0,5");    // one comma is the decimal mark, never dropped ("05" would be 10x)
    await expect(page.getByTestId("seed-a")).toHaveValue("0.5");
    await page.getByTestId("seed-a").fill("1,000.5"); // a dot with a comma is ambiguous: refused
    await expect(page.getByTestId("seed-a")).toHaveValue("0.5");
    await page.getByTestId("seed-a").fill("0");
    await expect(createBtn(page)).toHaveText("Enter USDC amount");
    await page.getByTestId("seed-a").fill("10");
    await expect(createBtn(page)).toHaveText("Enter SOL amount");
    await page.getByTestId("seed-b").fill("0.1");
    await expect(createBtn(page)).toHaveText("Create pool");
    await expect(createBtn(page)).toBeEnabled();
    await page.getByTestId("seed-a").fill("1234.567892"); // one unit over the balance
    await expect(createBtn(page)).toHaveText("Insufficient USDC");
    await expect(createBtn(page)).toBeDisabled();
    await shot(page, "create-pool-panel", "simple-insufficient-usdc");
    await page.getByTestId("seed-a").fill("10");
    await page.getByTestId("seed-b").fill("2.99"); // more SOL than 3 SOL minus the accounts the create makes
    await expect(createBtn(page)).toHaveText("Insufficient SOL");
    await page.getByTestId("seed-b").fill("2.9");
    await expect(createBtn(page)).toHaveText("Create pool");
  });

  test("balances are shown; Max puts the full decimals, no commas; SOL is net of the accounts the create makes", async ({ page }) => {
    st.tokens[ata(kp.publicKey, h.usdc)] = "1234567891";
    st.plain = 3_000_000_000;
    await arrive(page);
    await pickToken(page, "pool-token-a", "USDC");
    await pickToken(page, "pool-token-b", "SOL");
    await expect(page.getByTestId("create-balance-a")).toHaveText("Balance 1234.567891 USDC");
    // 3 SOL - pool (3,034,560) - LP mint (1,461,600) - 4 token accounts (dest, 2 vaults, wSOL) x 2,039,280 - 0.002 fee reserve = 2.986349...
    const spend = 3_000_000_000n - 3_034_560n - 1_461_600n - 4n * 2_039_280n - 2_000_000n;
    await expect(page.getByTestId("create-balance-b")).toHaveText(`Balance ${fmtShort(spend, 9)} SOL`);
    await page.getByTestId("create-max-a").click();
    await expect(page.getByTestId("seed-a")).toHaveValue("1234.567891");
    await page.getByTestId("create-max-b").click();
    await expect(page.getByTestId("seed-b")).toHaveValue(fmtPlain(spend, 9));
    await expect(createBtn(page)).toHaveText("Create pool");
    await shot(page, "create-pool-panel", "simple-balances-max");
  });

  test("a pair with no SOL side still needs plain SOL for the rent of the pool's accounts: Insufficient SOL before signing", async ({ page, request }) => {
    const chains = (await (await request.get("/api/chains", { maxRetries: 3 })).json()) as { chainId: string; clmm: { pools: { symbol1: string; mint1: string }[] } }[];
    const msol = new PublicKey(chains.find((x) => x.chainId === "200010")!.clmm.pools.find((p) => p.symbol1 === "mSOL")!.mint1);
    st.tokens[ata(kp.publicKey, h.usdc)] = "100000000"; // 100 USDC
    st.tokens[ata(kp.publicKey, msol)] = "5000000000"; // 5 mSOL
    st.plain = 5_000_000; // 0.005 SOL: the pool's accounts alone need about 0.0126
    await arrive(page);
    await pickToken(page, "pool-token-a", "USDC");
    await pickToken(page, "pool-token-b", "mSOL");
    await page.getByTestId("seed-a").fill("10");
    await page.getByTestId("seed-b").fill("0.1");
    await expect(page.getByTestId("create-balance-a")).toBeVisible();
    await expect(createBtn(page)).toHaveText("Insufficient SOL");
    await expect(createBtn(page)).toBeDisabled();
    await expect(page.getByTestId("create-pool-sol-short")).toContainText("Not enough SOL: you have 0.005, creating this pool needs about 0.0127 SOL");
    await shot(page, "create-pool-panel", "simple-no-sol-side-insufficient-sol");
  });

  test("a pair with no SOL side and enough SOL for the rent can go on", async ({ page, request }) => {
    const chains = (await (await request.get("/api/chains", { maxRetries: 3 })).json()) as { chainId: string; clmm: { pools: { symbol1: string; mint1: string }[] } }[];
    const msol = new PublicKey(chains.find((x) => x.chainId === "200010")!.clmm.pools.find((p) => p.symbol1 === "mSOL")!.mint1);
    st.tokens[ata(kp.publicKey, h.usdc)] = "100000000";
    st.tokens[ata(kp.publicKey, msol)] = "5000000000";
    st.plain = 20_000_000;
    await arrive(page);
    await pickToken(page, "pool-token-a", "USDC");
    await pickToken(page, "pool-token-b", "mSOL");
    await page.getByTestId("seed-a").fill("10");
    await page.getByTestId("seed-b").fill("0.1");
    await expect(page.getByTestId("create-balance-a")).toBeVisible();
    await expect(createBtn(page)).toHaveText("Create pool");
    await expect(page.getByTestId("create-pool-sol-short")).toHaveCount(0);
  });

  /** The config PDA as the upgraded program lays it out: version 1, admin, pending admin, treasury, mode 1, then the creation fee (u64 LE) at 98. */
  function withFee(fee: bigint, admin: PublicKey = Keypair.generate().publicKey) {
    const [config] = configPdaFor(new PublicKey(h.dexProgram));
    const data = Buffer.alloc(106);
    data[0] = 1; admin.toBuffer().copy(data, 1); Keypair.generate().publicKey.toBuffer().copy(data, 65); data[97] = 1;
    data.writeBigUInt64LE(fee, 98);
    st.accounts[config.toBase58()] = acct(h.dexProgram, data, 1_628_640);
  }
  async function fundAndFill(page: Page, seedB: string, sources: Record<string, string> = {}) {
    st.tokens[ata(kp.publicKey, h.usdc)] = "1000000000";
    st.plain = 10_000_000_000;
    await mockPrices(page, { SOL: 94, USDC: 1 }, false, sources); // both tokens have an oracle price (a later route wins over the beforeEach one)
    await arrive(page);
    await pickToken(page, "pool-token-a", "USDC");
    await pickToken(page, "pool-token-b", "SOL");
    await page.getByTestId("seed-a").fill("100");
    await page.getByTestId("seed-b").fill(seedB);
    await expect(createBtn(page)).toHaveText("Create pool", { timeout: 20_000 });
  }

  test("the create review before signing: pair, fee tier, opening price, seed amounts and the 1 SOL creation fee; a price far from the oracle's warns, and creating stays allowed", async ({ page }) => {
    withFee(1_000_000_000n);
    await fundAndFill(page, "0.5"); // 1 USDC = 0.005 SOL; the oracle says 0.01064
    await createBtn(page).click();
    const review = page.getByTestId("create-review");
    await expect(review).toBeVisible();
    await expect(page.getByTestId("create-review-pair")).toHaveText("USDC / SOL · 0.30%");
    await expect(page.getByTestId("create-review-price")).toHaveText("Initial price 1 USDC = 0.005 SOL");
    await expect(page.getByTestId("create-review-seeds")).toHaveText("Seed 100 USDC + 0.5 SOL");
    await expect(page.getByTestId("create-review-fee")).toHaveText("Creation fee 1 SOL");
    await expect(page.getByTestId("create-review-warning")).toHaveText("Your price 1 USDC = 0.005 SOL · oracle 0.01064 SOL · 53% below");
    expect(st.sent).toEqual([]); // nothing is sent before the confirm
    await shot(page, "create-pool-panel", "simple-create-review-warning");
    await lookShots(page, "create-review-warning");
    await page.getByTestId("create-review-back").click(); // Back closes it; the form is as it was
    await expect(review).toHaveCount(0);
    await createBtn(page).click();
    await page.getByTestId("seed-b").fill("1.0638"); // a changed amount closes the review
    await expect(review).toHaveCount(0);
    await createBtn(page).click();
    await expect(page.getByTestId("create-review-warning")).toHaveCount(0); // within 5% of the oracle's price
    await expect(page.getByTestId("create-confirm")).toHaveText("Create pool");
  });

  test("a price estimated from a pool is not an oracle price: the review does not warn, and never calls it the oracle's", async ({ page }) => {
    withFee(1_000_000_000n);
    await fundAndFill(page, "0.5", { SOL: "pool" }); // SOL's price here is a pool estimate; 1 USDC = 0.005 SOL would be 53% below it
    await createBtn(page).click();
    await expect(page.getByTestId("create-review")).toBeVisible();
    await expect(page.getByTestId("create-review-price")).toHaveText("Initial price 1 USDC = 0.005 SOL");
    await expect(page.getByTestId("create-review-warning")).toHaveCount(0);
    await expect(page.getByTestId("create-review")).not.toContainText("oracle");
  });

  test("the create review shows 0 for a wallet that owes no creation fee (the admin), and no warning without an oracle price for both tokens", async ({ page }) => {
    withFee(1_000_000_000n, kp.publicKey);
    st.tokens[ata(kp.publicKey, h.usdc)] = "1000000000";
    st.plain = 10_000_000_000;
    await arrive(page); // the beforeEach mocks no price for either token
    await pickToken(page, "pool-token-a", "USDC");
    await pickToken(page, "pool-token-b", "SOL");
    await page.getByTestId("seed-a").fill("100");
    await page.getByTestId("seed-b").fill("0.5");
    await expect(createBtn(page)).toHaveText("Create pool", { timeout: 20_000 });
    await createBtn(page).click();
    await expect(page.getByTestId("create-review-fee")).toHaveText("Creation fee 0 SOL");
    await expect(page.getByTestId("create-review-warning")).toHaveCount(0);
  });

  test("a failed balance read is said, never shown as zero", async ({ page }) => {
    await arrive(page);
    st.netDown = true; // the balance reads fail (they are retried on their own)
    await pickToken(page, "pool-token-a", "USDC");
    await pickToken(page, "pool-token-b", "SOL");
    await expect(page.getByTestId("create-balance-unreadable-a")).toContainText("Your balance could not be read right now");
    await expect(page.getByTestId("create-balance-a")).toHaveCount(0); // never "Balance 0"
    // An unread balance is not "insufficient": the person can still go on (the send re-reads and checks).
    await page.getByTestId("seed-a").fill("10");
    await page.getByTestId("seed-b").fill("1");
    await expect(createBtn(page)).toHaveText("Create pool");
    await shot(page, "create-pool-panel", "simple-balance-unreadable");
  });

  test("without a wallet the button is the connect control and opens the chooser", async ({ page }) => {
    await mockSolRpc(page, st);
    await page.goto("/pools");
    await openSimple(page);
    await expect(createBtn(page)).toHaveText("Connect wallet");
    await expect(createBtn(page)).toBeEnabled();
    await createBtn(page).click();
    await expect(page.getByTestId("wallet-account").or(page.getByTestId("wallet-chooser")).first()).toBeVisible({ timeout: 10_000 });
  });

  test("Find a pool: the button says what is missing", async ({ page }) => {
    await mockSolRpc(page, st);
    await page.goto("/pools");
    await page.getByTestId("find-pool-toggle").click();
    await expect(page.getByTestId("find-pool-btn")).toHaveText("Pick the first token");
    await pickToken(page, "find-token-a", "USDC");
    await expect(page.getByTestId("find-pool-btn")).toHaveText("Pick the second token");
    await pickToken(page, "find-token-b", "SOL");
    await expect(page.getByTestId("find-pool-btn")).toHaveText("Find pool");
  });
});

test.describe("Plain SOL is wrapped in the same transaction (Solana wallet)", () => {
  test.setTimeout(90_000);
  test("a SOL seed: wSOL account, the shortfall wrapped from plain SOL, then CreatePool, in ONE transaction", async ({ page, request }) => {
    const h = await hadrian(request);
    const kp = Keypair.generate();
    const st = newSol();
    st.plain = 5_000_000_000;
    st.tokens[ata(kp.publicKey, h.usdc)] = "100000000"; // 100 USDC; no wSOL account
    await injectSolWallet(page, kp);
    await mockPrices(page, { SOL: null, USDC: null });
    await mockSolRpc(page, st);
    await page.goto("/pools");
    await connectWallet(page, "solana");
    await openSimple(page);
    await pickToken(page, "pool-token-a", "USDC");
    await pickToken(page, "pool-token-b", "SOL");
    await page.getByTestId("seed-a").fill("10");
    await page.getByTestId("seed-b").fill("0.5");
    await expect(createBtn(page)).toHaveText("Create pool");
    await createBtn(page).click();
    await page.getByTestId("create-confirm").click();
    if (process.env.E2E_OPEN_POOLS === "on") {
      // With open pools on: the new pool's own page is one click away at once (it reads a pool the indexer has not recorded yet on chain), and the line says when it shows in Pools.
      await expect(page.getByTestId("create-pool-status")).toContainText("Pool live. Shows in Pools in about a minute.", { timeout: 30_000 });
      const link = page.getByTestId("create-pool-open-new");
      await expect(link).toHaveAttribute("href", /^\/pools\/[1-9A-HJ-NP-Za-km-z]{32,44}$/);
      // The indexer has not recorded the pool: its page reads it on chain and says "Indexing…" (never "does not exist").
      const made = seedCreatedPool(st, h, kp.publicKey);
      expect(await link.getAttribute("href")).toBe(`/pools/${made}`);
      await link.click();
      await expect(page.getByTestId("indexing-badge")).toHaveText("Indexing…", { timeout: 30_000 });
      await expect(page.getByTestId("open-pool-fee")).toHaveText("0.30%");
      await expect(page.getByTestId("open-pool-mine")).toHaveText("Created by you");
      await expect(page.getByText("This pool does not exist.")).toHaveCount(0);
      await expectTradeable(page);
      await lookShots(page, "pool-page-after-create");
    } else {
      await expect(page.getByTestId("create-pool-status")).toContainText("Your pool is live", { timeout: 30_000 });
      await expect(page.getByTestId("create-pool-open-new")).toHaveCount(0);
    }
    expect(st.sent).toHaveLength(1);
    const tx = getTransactionDecoder().decode(Buffer.from(st.sent[0], "base64"));
    // The v1 message keeps each instruction as a header (program index) and a payload (accounts, data).
    const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes) as unknown as {
      staticAccounts: string[]; instructionHeaders: { programAccountIndex: number }[]; instructionPayloads: { instructionData: Uint8Array }[];
    };
    const progs = msg.instructionHeaders.map((i) => msg.staticAccounts[i.programAccountIndex]);
    const wsolAta = getAssociatedTokenAddressSync(NATIVE_MINT, kp.publicKey).toBase58();
    expect(msg.staticAccounts).toContain(wsolAta);
    // [ensure wSOL account (ATA program), System transfer, SyncNative (Token), vault A, vault B (ATA program), CreatePool (dex), CloseAccount of the wSOL account (Token)]
    expect(progs).toEqual([
      "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", SYSTEM, TOKEN_PROGRAM,
      "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", h.dexProgram, TOKEN_PROGRAM,
    ]);
    const transfer = msg.instructionPayloads[1].instructionData;
    expect(Buffer.from(transfer).readUInt32LE(0)).toBe(2); // SystemProgram.transfer
    expect(Buffer.from(transfer).readBigUInt64LE(4)).toBe(500_000_000n); // exactly the SOL seed, from plain SOL
    expect(Array.from(msg.instructionPayloads[2].instructionData)).toEqual([17]); // SyncNative
    expect(Array.from(msg.instructionPayloads[6].instructionData)).toEqual([9]); // CloseAccount, last: the rent and any leftover come back as plain SOL
    void SystemProgram;
  });

  test("wSOL covers the SOL seed but not the rent: plain SOL too low is Insufficient SOL before signing", async ({ page, request }) => {
    const h = await hadrian(request);
    const kp = Keypair.generate();
    const st = newSol();
    st.plain = 5_000_000; // 0.005 SOL: the pool's accounts alone need about 0.0147
    st.tokens[ata(kp.publicKey, h.usdc)] = "100000000"; // 100 USDC
    st.tokens[ata(kp.publicKey, NATIVE_MINT)] = "10000000000"; // 10 wSOL: the seed needs no wrapping, but wSOL cannot pay rent
    st.accounts[ata(kp.publicKey, NATIVE_MINT)]  = acct(TOKEN_PROGRAM, Buffer.alloc(165), 2_039_280); // the wSOL account exists
    await injectSolWallet(page, kp);
    await mockPrices(page, { SOL: null, USDC: null });
    await mockSolRpc(page, st);
    await page.goto("/pools");
    await connectWallet(page, "solana");
    await openSimple(page);
    await pickToken(page, "pool-token-a", "USDC");
    await pickToken(page, "pool-token-b", "SOL");
    await page.getByTestId("seed-a").fill("10");
    await page.getByTestId("seed-b").fill("1");
    await expect(page.getByTestId("create-balance-b")).toBeVisible();
    await expect(createBtn(page)).toHaveText("Insufficient SOL");
    await expect(createBtn(page)).toBeDisabled();
    await expect(page.getByTestId("create-pool-sol-short")).toContainText("Not enough SOL: you have 0.005, creating this pool needs about");
    await shot(page, "create-pool-panel", "simple-sol-side-wsol-not-rent");
    expect(st.sent).toHaveLength(0);
  });
});

test.describe("The same pair in the other mint order (both lanes)", () => {
  test.setTimeout(90_000);
  let h: Hadrian, st: SolState, kp: Keypair;
  test.beforeEach(async ({ page, request }) => {
    h = await hadrian(request);
    kp = Keypair.generate();
    st = newSol();
    st.plain = 5_000_000_000;
    st.tokens[ata(kp.publicKey, h.usdc)] = "100000000";
    // A SOL/USDC 0.30% pool exists; the person picks USDC first.
    const p = poolBytes(new PublicKey(h.dexProgram), h.wsol, h.usdc, 30);
    st.accounts[p.addr] = acct(h.dexProgram, p.data, 3_000_000);
    await injectSolWallet(page, kp);
    await mockPrices(page, { SOL: null, USDC: null });
    await mockSolRpc(page, st);
    await page.goto("/pools");
  });

  test("Find finds the pool whichever order the mints are picked in, and files it under Pools you created", async ({ page }) => {
    await page.getByTestId("find-pool-toggle").click();
    await pickToken(page, "find-token-a", "USDC");
    await pickToken(page, "find-token-b", "SOL");
    await page.getByTestId("find-pool-btn").click();
    await expect(page.getByTestId("find-pool-status")).toContainText("Found. Added to your pools below.");
    await expect(page.getByTestId("my-pool-row")).toHaveCount(1);
    await expect(page.getByTestId("my-pool-row")).toContainText("SOL / USDC"); // the pool's own order
  });

  test("Create refuses a pair that already has a pool in either order, says why, and opens it", async ({ page }) => {
    await connectWallet(page, "solana");
    await openSimple(page);
    await pickToken(page, "pool-token-a", "USDC");
    await pickToken(page, "pool-token-b", "SOL");
    await page.getByTestId("seed-a").fill("10");
    await page.getByTestId("seed-b").fill("0.1");
    await expect(page.getByTestId("create-pool-exists")).toContainText("This pool already exists (USDC / SOL 0.30%)");
    await expect(createBtn(page)).toHaveText("This pool already exists");
    await expect(createBtn(page)).toBeDisabled();
    await shot(page, "create-pool-panel", "simple-exists-other-order");
    // Another fee tier is free.
    await page.getByTestId("pool-tier-0.05%").click();
    await expect(page.getByTestId("create-pool-exists")).toHaveCount(0);
    await expect(createBtn(page)).toHaveText("Create pool");
    await page.getByTestId("pool-tier-0.30%").click();
    await page.getByTestId("create-pool-open").click();
    await expect(page.getByTestId("create-pool-opened")).toBeVisible();
    await expect(page.getByTestId("my-pool-row")).toHaveCount(1);
  });

  test("a concentrated pair that exists is refused too, with a way to open it", async ({ page }) => {
    const { mint0, mint1 } = orderMints(h.usdc, h.wsol);
    const [clmmPool] = clmmPoolPdaFor(new PublicKey(h.clmmProgram), mint0, mint1, 3000);
    // decodePool: is_initialized at byte 0; the rest of the prefix is the pool identity (mints, vaults, fee).
    const d = Buffer.alloc(378);
    d[0] = 1;
    mint0.toBuffer().copy(d, 2); mint1.toBuffer().copy(d, 34);
    const vaultOf = (m: PublicKey) => getAssociatedTokenAddressSync(m, clmmPool, true);
    vaultOf(mint0).toBuffer().copy(d, 66); vaultOf(mint1).toBuffer().copy(d, 98);
    d.writeUInt32LE(3000, 130);
    d.writeBigUInt64LE(1n, 204); // position_liquidity: a pool with liquidity cannot be repriced
    st.accounts[clmmPool.toBase58()] = acct(h.clmmProgram, d, 2_000_000);
    await connectWallet(page, "solana");
    await openClmm(page);
    await pickToken(page, "clmm-token-a", "SOL");
    await pickToken(page, "clmm-token-b", "USDC");
    await page.getByTestId("clmm-price").fill("94");
    await expect(page.getByTestId("create-clmm-exists")).toContainText("This pool already exists");
    await expect(clmmBtn(page)).toHaveText("This pool already exists");
    await shot(page, "create-clmm-panel", "clmm-exists");
    await page.getByTestId("clmm-tier-0.05%").click();
    await expect(page.getByTestId("create-clmm-exists")).toHaveCount(0);
  });

  test("an empty concentrated pool at another price is not refused: the create sets the price entered", async ({ page }) => {
    const { mint0, mint1 } = orderMints(h.usdc, h.wsol);
    const [clmmPool] = clmmPoolPdaFor(new PublicKey(h.clmmProgram), mint0, mint1, 3000);
    const d = Buffer.alloc(378); // sqrt_price 0 and position_liquidity 0: an empty pool at an extreme price
    d[0] = 1;
    mint0.toBuffer().copy(d, 2); mint1.toBuffer().copy(d, 34);
    const vaultOf = (m: PublicKey) => getAssociatedTokenAddressSync(m, clmmPool, true);
    vaultOf(mint0).toBuffer().copy(d, 66); vaultOf(mint1).toBuffer().copy(d, 98);
    d.writeUInt32LE(3000, 130);
    st.accounts[clmmPool.toBase58()] = acct(h.clmmProgram, d, 2_000_000);
    await connectWallet(page, "solana");
    await openClmm(page);
    await pickToken(page, "clmm-token-a", "SOL");
    await pickToken(page, "clmm-token-b", "USDC");
    await page.getByTestId("clmm-price").fill("94");
    await expect(page.getByTestId("create-clmm-reprice")).toContainText("holds no liquidity");
    await expect(page.getByTestId("create-clmm-exists")).toHaveCount(0);
    await expect(clmmBtn(page)).toHaveText("Create pool");
  });

  test("Find with no pool offers a Create one button that opens the create form", async ({ page }) => {
    await page.getByTestId("find-pool-toggle").click();
    await pickToken(page, "find-token-a", "USDC");
    await pickToken(page, "find-token-b", "SOL");
    await page.getByTestId("find-tier-1.00%").click();
    await page.getByTestId("find-pool-btn").click();
    await expect(page.getByTestId("find-pool-status")).toContainText("No simple 1.00% pool for this pair yet.");
    await shot(page, "find-pool-panel", "find-none-create-one");
    await page.getByTestId("find-create-link").click();
    await expect(page.getByTestId("create-pool-panel")).toBeVisible();
  });

  test("a failed read in Find says the network failed, not that there is no pool", async ({ page }) => {
    await page.getByTestId("find-pool-toggle").click();
    await pickToken(page, "find-token-a", "USDC");
    await pickToken(page, "find-token-b", "SOL");
    st.netDown = true;
    await page.getByTestId("find-pool-btn").click();
    await expect(page.getByTestId("find-pool-status")).toContainText("The network could not be read just now, so the pool could not be checked");
    await expect(page.getByTestId("find-pool-status")).not.toContainText("No simple");
    await shot(page, "find-pool-panel", "find-network-failed");
  });
});

test.describe("A pool the app already lists is opened from the list", () => {
  test("listedPoolHref: a configured simple pool opens /pools/<id>, a configured CLMM pool /clmm?pool=", () => {
    const chain = {
      dex: { tiers: [{ swapState: "SWAPSTATE1", poolId: 30 }] },
      clmm: { pools: [{ pool: "CLMMPOOL1" }] },
    } as unknown as Parameters<typeof listedPoolHref>[0];
    expect(listedPoolHref(chain, "simple", "SWAPSTATE1")).toBe("/pools/30");
    expect(listedPoolHref(chain, "simple", "OTHER")).toBeUndefined();
    expect(listedPoolHref(chain, "clmm", "CLMMPOOL1")).toBe("/clmm?pool=CLMMPOOL1");
    expect(listedPoolHref(chain, "clmm", "OTHER")).toBeUndefined();
  });
});

// ---- EVM wallet -------------------------------------------------------------------------------------------------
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

test.describe("EVM wallet: the whole create sequence is checked before the first prompt", () => {
  test.setTimeout(90_000);
  let h: Hadrian, st: SolState;
  test.beforeEach(async ({ request }) => { h = await hadrian(request); st = newSol(); });

  async function arrive(page: Page, o: { gasWei: bigint; script?: string; usdc?: string; wsol?: string }) {
    await mockPrices(page, { SOL: null, USDC: null });
    // 20 gwei max fee (10 gwei base x 2). The estimate is 100,000 (limit 130,000) for a setup step: 0.0026 each.
    await mockEvmRpc(page, { gasBalanceWei: o.gasWei, baseFeeWei: 10n * 10n ** 9n });
    const pda = evmPdaFor(EVM_ADDR, h.romeEvmProgramId);
    st.tokens[ata(pda, h.usdc)] = o.usdc ?? "100000000"; // 100 USDC
    st.tokens[ata(pda, h.wsol)] = o.wsol ?? "3000000000"; // 3 SOL
    await mockSolRpc(page, st);
    await page.addInitScript(o.script ?? evmScript());
    await page.goto("/pools");
    await connectWallet(page, "evm");
    await openSimple(page);
    await pickToken(page, "pool-token-a", "USDC");
    await pickToken(page, "pool-token-b", "SOL");
    await page.getByTestId("seed-a").fill("10");
    await page.getByTestId("seed-b").fill("0.1");
  }
  const sentTo = (page: Page) => page.evaluate(() => (window as unknown as { __sentTxs: { to: string }[] }).__sentTxs.map((t) => t.to.toLowerCase()));

  test("not enough for the network fee of every step: stopped before the first prompt, with the numbers", async ({ page }) => {
    // Four steps at 200,000 / 130,000 / 130,000 / 27,300 gas x 20 gwei = 0.009746 (the top-up is estimate + 100,000, the others x1.3); the wallet has 0.006.
    await arrive(page, { gasWei: 6n * 10n ** 15n });
    await expect(createBtn(page)).toHaveText("Create pool");
    await createBtn(page).click();
    await page.getByTestId("create-confirm").click();
    const status = page.getByTestId("create-pool-status");
    await expect(status).toContainText("Not enough USDC for network fees: you have 0.006, the 4 steps need about 0.009746", { timeout: 30_000 });
    expect(await sentTo(page)).toEqual([]);
    await expect(page.getByTestId("create-pool-steps")).toHaveCount(0);
    await shot(page, "create-pool-panel", "evm-gas-refused-before-first-prompt");
  });

  test("the seed more than the wallet's Rome balance: stopped before the first prompt", async ({ page }) => {
    await arrive(page, { gasWei: 10n ** 18n, usdc: "5000000" }); // 5 USDC, the seed is 10
    // The form already says so, from the same balance the send path checks; the button is off.
    await expect(createBtn(page)).toHaveText("Insufficient USDC");
    await expect(createBtn(page)).toBeDisabled();
    expect(await sentTo(page)).toEqual([]);
  });

  test("the prompts are named one by one; a cancel after the setup landed says the setup went through", async ({ page }) => {
    await arrive(page, { gasWei: 10n ** 18n, script: evmScript({ rejectAfterSends: 2 }) });
    await createBtn(page).click();
    await page.getByTestId("create-confirm").click();
    const status = page.getByTestId("create-pool-status");
    await expect(status).toContainText("Your account setup went through", { timeout: 30_000 });
    await expect(status).toContainText("the pool creation was not sent, so no tokens were moved");
    await expect(status).not.toContainText(/nothing was sent|nothing moved|no changes made/i);
    // Two prompts went through (the account bootstrap and the first vault); each step has its own label.
    expect(await sentTo(page)).toEqual([HELPER, HELPER]);
    const steps = page.getByTestId("create-pool-steps");
    await expect(steps).toContainText("Move some gas into your account to pay the rent of the new accounts");
    await expect(steps).toContainText("Set up the pool's USDC vault");
    await expect(steps).toContainText("Set up the pool's SOL vault");
    await expect(steps).toContainText("Create the pool and add your starting amounts");
    // The network fee of the whole sequence was shown before the first prompt: 200,000 + 130,000 x 2 + 27,300 gas at 20 gwei.
    await expect(page.getByTestId("create-pool-fee-line")).toHaveText("Network fees for the 4 steps: up to about 0.009746 USDC.");
    await shot(page, "create-pool-panel", "evm-setup-landed-then-cancelled");
  });

  test("a 106-byte config holding a 1 SOL creation fee: the fee is a fact on the form, in the top-up label and in the fee line", async ({ page }) => {
    // The config PDA as the upgraded program lays it out: version 1, admin, pending admin, treasury, mode 1, then the fee (u64 LE) at 98.
    const program = new PublicKey(h.dexProgram);
    const [config] = configPdaFor(program);
    const data = Buffer.alloc(106);
    data[0] = 1; Keypair.generate().publicKey.toBuffer().copy(data, 1); Keypair.generate().publicKey.toBuffer().copy(data, 65); data[97] = 1;
    data.writeBigUInt64LE(1_000_000_000n, 98);
    st.accounts[config.toBase58()] = acct(h.dexProgram, data, 1_628_640);
    await arrive(page, { gasWei: 10n ** 18n, script: evmScript({ rejectAfterSends: 2 }) });
    await expect(page.getByTestId("create-pool-creation-fee")).toHaveText("Pool creation fee: 1 SOL");
    await expect(createBtn(page)).toHaveText("Create pool");
    await shot(page, "create-pool-panel", "evm-creation-fee-row");
    await createBtn(page).click();
    await page.getByTestId("create-confirm").click();
    await expect(page.getByTestId("create-pool-status")).toContainText("Your account setup went through", { timeout: 30_000 });
    await expect(page.getByTestId("create-pool-steps")).toContainText("Move some gas into your account to pay the creation fee and the rent of the new accounts");
    await expect(page.getByTestId("create-pool-fee-line")).toHaveText("Network fees for the 4 steps: up to about 0.009746 USDC, including the 1 SOL creation fee.");
    await shot(page, "create-pool-panel", "evm-creation-fee-steps");
  });

  test("a finished create (open pools on) links the new pool's page; it opens as Indexing… and is the EVM user's own", async ({ page }) => {
    test.skip(process.env.E2E_OPEN_POOLS !== "on", "the link and the line are behind the open-pools switch");
    await arrive(page, { gasWei: 10n ** 18n });
    await createBtn(page).click();
    await page.getByTestId("create-confirm").click();
    await expect(page.getByTestId("create-pool-status")).toContainText("Pool live. Shows in Pools in about a minute.", { timeout: 60_000 });
    const link = page.getByTestId("create-pool-open-new");
    await expect(link).toHaveAttribute("href", /^\/pools\/[1-9A-HJ-NP-Za-km-z]{32,44}$/);
    const made = seedCreatedPool(st, h, evmPdaFor(EVM_ADDR, h.romeEvmProgramId));
    expect(await link.getAttribute("href")).toBe(`/pools/${made}`);
    await link.click();
    await expect(page.getByTestId("indexing-badge")).toHaveText("Indexing…", { timeout: 30_000 });
    await expect(page.getByTestId("open-pool-mine")).toHaveText("Created by you"); // the creator is the EVM user's Rome account
    await expectTradeable(page);
  });

  test("the very first prompt cancelled: nothing was sent, so 'No changes made' is true", async ({ page }) => {
    await arrive(page, { gasWei: 10n ** 18n, script: evmScript({ rejectAfterSends: 0 }) });
    await createBtn(page).click();
    await page.getByTestId("create-confirm").click();
    await expect(page.getByTestId("create-pool-status")).toContainText("No changes made", { timeout: 30_000 });
    expect(await sentTo(page)).toEqual([]);
  });

  test("a concentrated create shows the network fee of every step before the first prompt", async ({ page }) => {
    await mockPrices(page, { SOL: 94, USDC: 1 });
    await mockEvmRpc(page, { gasBalanceWei: 10n ** 18n, baseFeeWei: 10n * 10n ** 9n });
    await mockSolRpc(page, st);
    await page.addInitScript(evmScript({ rejectAfterSends: 0 }));
    await page.goto("/pools");
    await connectWallet(page, "evm");
    await openClmm(page);
    await pickToken(page, "clmm-token-a", "USDC");
    await pickToken(page, "clmm-token-b", "SOL");
    await expect(clmmBtn(page)).toHaveText("Create pool");
    await clickCreateClmm(page);
    await expect(page.getByTestId("create-clmm-status")).toContainText("No changes made", { timeout: 30_000 });
    expect(await sentTo(page)).toEqual([]);
    await expect(page.getByTestId("create-clmm-fee-line")).toHaveText(/^Network fees for the \d+ steps: up to about \d+\.\d+ USDC\.$/);
    await shot(page, "create-clmm-panel", "evm-clmm-fee-line");
  });

  test("a concentrated create checks the fee of every step (bootstrap, vaults, pool, each tick array) first", async ({ page }) => {
    await mockPrices(page, { SOL: 94, USDC: 1 });
    await mockEvmRpc(page, { gasBalanceWei: 3n * 10n ** 15n, baseFeeWei: 10n * 10n ** 9n }); // 0.003 gas token: three setup steps alone need 0.0078
    await mockSolRpc(page, st);
    await page.addInitScript(evmScript());
    await page.goto("/pools");
    await connectWallet(page, "evm");
    await openClmm(page);
    await pickToken(page, "clmm-token-a", "USDC");
    await pickToken(page, "clmm-token-b", "SOL");
    await expect(clmmBtn(page)).toHaveText("Create pool");
    await clickCreateClmm(page);
    await expect(page.getByTestId("create-clmm-status")).toContainText("Not enough USDC for network fees: you have 0.003", { timeout: 30_000 });
    expect(await sentTo(page)).toEqual([]);
    await shot(page, "create-clmm-panel", "evm-clmm-fee-refused");
  });
});

test.describe("Concentrated create on the Solana lane: the rent is real SOL", () => {
  test("the cost is shown, and a wallet without it gets Insufficient SOL before signing", async ({ page }) => {
    const kp = Keypair.generate();
    const st = newSol();
    st.plain = 50_000_000; // 0.05 SOL: a tick array alone is about 0.04
    await injectSolWallet(page, kp);
    await mockPrices(page, { SOL: 94, USDC: 1 });
    await mockSolRpc(page, st);
    await page.goto("/pools");
    await connectWallet(page, "solana");
    await openClmm(page);
    await pickToken(page, "clmm-token-a", "USDC");
    await pickToken(page, "clmm-token-b", "SOL");
    await expect(page.getByTestId("create-clmm-rent")).toContainText("SOL for account rent");
    await expect(page.getByTestId("create-clmm-rent")).toContainText("you have 0.05 SOL");
    await expect(clmmBtn(page)).toHaveText("Insufficient SOL");
    await expect(clmmBtn(page)).toBeDisabled();
    await shot(page, "create-clmm-panel", "clmm-solana-insufficient-sol");
  });

  test("the rent is the chain's own: at the devnet rate the form and the review show 0.094 SOL (3 price-range accounts at 0.0295 SOL each), the fees apart, and 0.095 SOL can go on", async ({ page }) => {
    const st = newSol();
    st.rentPerByte = 5080; // what devnet's getMinimumBalanceForRentExemption answers: pool 2,570,480 (378 bytes), price-range account 29,453,840, vault 1,488,440
    st.plain = 96_000_000; // the rent 93,908,880 + the fee bound 420,000 + the wallet's own minimum 650,240 = 94,979,120: enough at the devnet rate, far short at the 6,960 per byte the old figure assumed (0.1295)
    await injectSolWallet(page, Keypair.generate());
    await mockPrices(page, { SOL: 94, USDC: 1 });
    await mockSolRpc(page, st);
    await page.goto("/pools");
    await connectWallet(page, "solana");
    await openClmm(page);
    await pickToken(page, "clmm-token-a", "USDC");
    await pickToken(page, "clmm-token-b", "SOL");
    await expect(page.getByTestId("create-clmm-rent")).toHaveText("Needs about 0.094 SOL for account rent: the pool, 2 vaults and 3 price-range accounts (0.0295 SOL each); you have 0.096 SOL.");
    await expect(page.getByTestId("create-clmm-network")).toHaveText("Network fees up to about 0.00042 SOL; your wallet keeps 0.00066 SOL.");
    await expect(clmmBtn(page)).toHaveText("Create pool");
    await expect(clmmBtn(page)).toBeEnabled();
    await clmmBtn(page).click();
    await expect(page.getByTestId("create-review-rent")).toHaveText("About 0.094 SOL of rent for the pool, 2 vaults and 3 price-range accounts (0.0295 SOL each)");
    await expect(page.getByTestId("create-review-network")).toHaveText("Network fees up to about 0.00042 SOL; your wallet keeps 0.00066 SOL");
    await expect(page.getByTestId("create-review-fee")).toHaveText("No creation fee");
    expect(st.sent).toEqual([]);
  });

  // The check is the lines the screen shows (rent + the network fee bound + what the wallet keeps, its own rent-exempt minimum), with no hidden reserve: at the devnet rate that is
  // 93,908,880 + 420,000 + 650,240 = 94,979,120 lamports. A wallet between rent + fees (94,328,880) and that has to be refused: the 3rd transaction would fail after the pool exists.
  for (const [plain, shown, label] of [[95_500_000, "0.0955", "Create pool"], [94_800_000, "0.0948", "Insufficient SOL"]] as const) {
    test(`a wallet with ${shown} SOL: the rent and fee lines add up to what the button checks (${label})`, async ({ page }) => {
      const st = newSol();
      st.rentPerByte = 5080;
      st.plain = plain;
      await injectSolWallet(page, Keypair.generate());
      await mockPrices(page, { SOL: 94, USDC: 1 });
      await mockSolRpc(page, st);
      await page.goto("/pools");
      await connectWallet(page, "solana");
      await openClmm(page);
      await pickToken(page, "clmm-token-a", "USDC");
      await pickToken(page, "clmm-token-b", "SOL");
      await expect(page.getByTestId("create-clmm-rent")).toHaveText(`Needs about 0.094 SOL for account rent: the pool, 2 vaults and 3 price-range accounts (0.0295 SOL each); you have ${shown} SOL.`);
      await expect(page.getByTestId("create-clmm-network")).toHaveText("Network fees up to about 0.00042 SOL; your wallet keeps 0.00066 SOL.");
      await expect(clmmBtn(page)).toHaveText(label);
    });
  }

  test("a failed rent read is read again, never an endless 'Reading rent'", async ({ page }) => {
    const st = newSol();
    st.rentPerByte = 5080;
    st.plain = 2_000_000_000;
    await page.clock.install();
    await injectSolWallet(page, Keypair.generate());
    await mockPrices(page, { SOL: 94, USDC: 1 });
    await mockSolRpc(page, st);
    let failed = 0;
    await page.route((url) => url.pathname === "/rpc", async (route) => {
      const body = JSON.parse(route.request().postData() ?? "{}") as { id: number; method: string };
      if (body.method === "getMinimumBalanceForRentExemption" && failed < 4) { failed++; return route.fulfill({ status: 429, body: "slow down" }); }
      return route.fallback();
    });
    await page.goto("/pools");
    await connectWallet(page, "solana");
    await openClmm(page);
    await pickToken(page, "clmm-token-a", "USDC");
    await pickToken(page, "clmm-token-b", "SOL");
    await expect.poll(() => failed).toBe(4); // the four rates (pool, price-range account, vault, the wallet's own minimum)
    await expect(page.getByTestId("create-clmm-rent")).toHaveCount(0);
    await page.clock.runFor(16_000);
    await expect(page.getByTestId("create-clmm-rent")).toContainText("Needs about 0.094 SOL for account rent");
  });

  test("a vault that already exists costs no rent: one vault, not two", async ({ page }) => {
    const st = newSol();
    st.rentPerByte = 5080;
    st.plain = 2_000_000_000;
    await injectSolWallet(page, Keypair.generate());
    await mockPrices(page, { SOL: 94, USDC: 1 });
    await mockSolRpc(page, st);
    // one of the pool's two vault ATAs is already on chain: answer getMultipleAccounts with an account for the first address asked
    await page.route((url) => url.pathname === "/rpc", async (route) => {
      const body = JSON.parse(route.request().postData() ?? "{}") as { id: number; method: string; params: unknown[] };
      if (body.method !== "getMultipleAccounts" || (body.params[0] as string[]).length < 3) return route.fallback();
      const keys = body.params[0] as string[];
      const value = keys.map((_, i) => (i === 0 ? acct("11111111111111111111111111111111", Buffer.alloc(165)) : null));
      return route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { context: { slot: 1 }, value } }) });
    });
    await page.goto("/pools");
    await connectWallet(page, "solana");
    await openClmm(page);
    await pickToken(page, "clmm-token-a", "USDC");
    await pickToken(page, "clmm-token-b", "SOL");
    await expect(page.getByTestId("create-clmm-rent")).toContainText("Needs about 0.0925 SOL for account rent: the pool, 1 vault and 3 price-range accounts (0.0295 SOL each)");
  });

  test("a funded wallet can go on", async ({ page }) => {
    const st = newSol();
    st.plain = 2_000_000_000;
    await injectSolWallet(page, Keypair.generate());
    await mockPrices(page, { SOL: 94, USDC: 1 });
    await mockSolRpc(page, st);
    await page.goto("/pools");
    await connectWallet(page, "solana");
    await openClmm(page);
    await pickToken(page, "clmm-token-a", "USDC");
    await pickToken(page, "clmm-token-b", "SOL");
    await expect(page.getByTestId("create-clmm-rent")).toContainText("you have 2 SOL");
    await expect(clmmBtn(page)).toHaveText("Create pool");
    await expect(clmmBtn(page)).toBeEnabled();
  });
});
