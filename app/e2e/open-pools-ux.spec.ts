/**
 * open-pools-ux.spec.ts: the open-pools UX round, against the stub server with a stubbed pool book and a stubbed chain for the pools' accounts.
 *   - "Created by you" on every open-pool row (main table, Show all, the pool's page) of the connected wallet; the My pools filter (listed and unlisted together),
 *     remembered per browser; the device list drops a pool the book already holds
 *   - a pool the indexer has not recorded yet is read on chain by its page ("Indexing…", reserves, creator); only a successful empty read says it does not exist
 *   - TVL is the priced value: a pool with one priced token shows its priced value with "partial" and names the unpriced token; the headline says partial too
 *   - listing progress on the pool's page ("$840 priced · $1,000 to list", "Token not verified: QUX")
 *   - the Add review of a pool the wallet itself created still asks "Add anyway", with both mint addresses, the warning, the price, the deposit and the LP received
 * /api/env, /api/pools and /api/price are answered here. Screenshots (both looks, 1440 and 390 wide) go to $OPEN_POOLS_SHOTS when it is set; run with E2E_THEME=on for them.
 */
import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { Keypair, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, NATIVE_MINT } from "@solana/spl-token";
import { connectWallet } from "./helpers";
import { injectSolWallet } from "./testWallets";
import { resolvePoolAddresses } from "../lib/poolPda.mjs";

const SHOTS = process.env.OPEN_POOLS_SHOTS;
const CLASSIC = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const pk = (n: number, m = 9) => new PublicKey(Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? n : i === 1 ? m : 9))).toBase58();
const SOL = NATIVE_MINT.toBase58();
const FOO = pk(41), BAR = pk(42), BAZ = pk(43), QUX = pk(44), NEW = pk(45);
const OTHER = pk(99);

let program = "";
let chainCfg: { romeEvmProgramId: string } | undefined;
let usdcMint = ""; // the chain's listed USDC

const classic = () => CLASSIC;
const facts = (mint: string, symbol: string, over: Record<string, unknown> = {}) => ({ mint, symbol, name: null, decimals: 6, tokenProgram: classic(), verified: false, lookalikeOf: null, configured: false, ...over });
const solFacts = () => facts(SOL, "SOL", { decimals: 9, verified: true, configured: true });
const addrOf = (mintB: string, fee: number) => resolvePoolAddresses(program, SOL, mintB, fee, CLASSIC, CLASSIC);

interface Pool { mintB: string; symbolB: string; fee: number; creator: string; listed: boolean; tvlUsd: number | null; reason: string | null; verifiedB: boolean; reserves?: [string, string] }
const poolRow = (p: Pool) => {
  const a = addrOf(p.mintB, p.fee);
  return {
    pairId: `${SOL}-${p.mintB}`, pairName: `SOL / ${p.symbolB}`, poolId: -10 - p.fee, tier: `${(p.fee / 100).toFixed(2)}%`, bps: p.fee, program, swapState: a.pool,
    reserveA: p.reserves ? p.reserves[0] : null, reserveB: p.reserves ? p.reserves[1] : null, lpSupply: p.reserves ? "1000001000" : null, feesAccruedA: p.reserves ? "0" : null, feesAccruedB: p.reserves ? "0" : null,
    decimalsA: 9, decimalsB: 6, symbolA: "SOL", symbolB: p.symbolB, source: "open", listed: p.listed, routable: true, mintA: SOL, mintB: p.mintB,
    vaultA: a.vaultA, vaultB: a.vaultB, poolMint: a.lpMint, authority: a.authority, feeTradeNum: 25, feeTradeDen: 10000, feeOwnerNum: 5, feeOwnerDen: 10000, creator: p.creator,
    tokenA: solFacts(), tokenB: facts(p.mintB, p.symbolB, { verified: p.verifiedB }),
    listing: { status: p.listed ? "listed" : "unlisted", reason: p.reason, tvlUsd: p.tvlUsd, floorUsd: 1000 },
  };
};

// The connected wallet, the same in every test (a test builds its chain before it connects).
const KP = Keypair.generate();
const ME = KP.publicKey.toBase58();
// Mine: a listed pool (SOL / FOO, FOO has no oracle price) and an unlisted one below the floor (SOL / BAZ). Another creator's: a listed one (SOL / BAR) and an unlisted one with an unverified token (SOL / QUX).
const pools = (): Record<"mineListed" | "mineUnlisted" | "otherListed" | "otherUnlisted", Pool> => ({
  mineListed: { mintB: FOO, symbolB: "FOO", fee: 30, creator: ME, listed: true, tvlUsd: 940, reason: null, verifiedB: true, reserves: ["10000000000", "5000000"] },
  mineUnlisted: { mintB: BAZ, symbolB: "BAZ", fee: 100, creator: ME, listed: false, tvlUsd: 840, reason: "priced value below the floor", verifiedB: true },
  otherListed: { mintB: BAR, symbolB: "BAR", fee: 30, creator: OTHER, listed: true, tvlUsd: 1880, reason: null, verifiedB: true, reserves: ["20000000000", "9000000"] },
  otherUnlisted: { mintB: QUX, symbolB: "QUX", fee: 5, creator: OTHER, listed: false, tvlUsd: 4000, reason: "a token is not verified", verifiedB: false },
});

const gw = (price: number) => ({ price, decimals: 8, updatedAt: Math.floor(Date.now() / 1000), stale: false, source: "gateway" });

/** /api/env (open-pools on), /api/price (SOL and USDC only: FOO, BAR, BAZ and QUX have no oracle price) and /api/pools with the stub book. */
async function serve(page: Page, opts: { lookupEmpty?: boolean; tokens?: Record<string, { symbol: string; name: string; verified: boolean; lookalikeOf?: string }> } = {}) {
  const seen: string[] = [];
  await page.route((u) => u.pathname === "/api/env", async (route) => {
    const res = await route.fetch({ maxRetries: 3 });
    const body = await res.json();
    await route.fulfill({ response: res, json: { ...body, features: { ...body.features, "open-pools": "on" } } });
  });
  await page.route((u) => u.pathname === "/api/price", (route) => route.fulfill({ json: { prices: { USDC: gw(1), SOL: gw(94), ETH: gw(2281) } } }));
  await page.route((u) => u.pathname === "/api/token" || u.pathname === "/api/token/logo", (route) => {
    const u = new URL(route.request().url());
    const t = opts.tokens?.[u.searchParams.get("mint") ?? ""];
    return t && u.pathname === "/api/token" ? route.fulfill({ json: { mint: u.searchParams.get("mint"), symbol: t.symbol, name: t.name, source: t.verified ? "registry" : "onchain", verified: t.verified, lookalikeOf: t.lookalikeOf ?? null, logo: false } }) : route.fulfill({ status: 404, json: { error: "not a token" } });
  });
  await page.route((u) => u.pathname === "/api/pools", async (route) => {
    const u = new URL(route.request().url());
    seen.push(u.search);
    const p = pools();
    const lp = u.searchParams.get("lp"); // the Positions page's lookup of a wallet's LP by mint (no numbers)
    if (lp !== null) {
      const asked = lp.split(",");
      const rows = Object.values(p).filter((x) => asked.includes(addrOf(x.mintB, x.fee).lpMint)).map((x) => ({ ...poolRow(x), reserveA: null, reserveB: null, lpSupply: null, poolMint: addrOf(x.mintB, x.fee).lpMint }));
      await route.fulfill({ json: { ok: true, pools: rows, snapshotAgeMs: null, lp: { asked: asked.length, found: rows.length } } });
      return;
    }
    const creator = u.searchParams.get("creator");
    if (creator) { // every open pool that creator made, no numbers
      const mine = Object.values(p).filter((x) => x.creator === creator).map((x) => ({ ...poolRow(x), reserveA: null, reserveB: null, lpSupply: null }));
      await route.fulfill({ json: { ok: true, pools: mine, snapshotAgeMs: null, creator: { address: creator, found: mine.length } } });
      return;
    }
    const res = await route.fetch({ maxRetries: 3 });
    const body = await res.json();
    if (u.searchParams.get("open") === "1") body.pools = [...body.pools, poolRow(p.mineListed), poolRow(p.otherListed)]; // the server adds open pools only when asked (usePools({ open }))
    const one = u.searchParams.get("pool");
    if (one) {
      const found = opts.lookupEmpty ? [] : [p.mineUnlisted, p.otherUnlisted].map(poolRow).filter((r) => r.swapState === one);
      body.pools = [...body.pools, ...found];
      body.unlisted = { total: found.length, limit: 1, offset: 0, returned: found.length };
    } else if (u.searchParams.get("all") === "1") {
      const unl = [p.mineUnlisted, p.otherUnlisted].map(poolRow);
      body.pools = [...body.pools, ...unl];
      body.unlisted = { total: unl.length, limit: 50, offset: 0, returned: unl.length };
    }
    await route.fulfill({ response: res, json: body });
  });
  return seen;
}

// ---- the stubbed chain ----
const b58 = (s: string) => Buffer.from(new PublicKey(s).toBytes());
const tokenAcct = (mint: string, owner: string, amount: bigint) => { const b = Buffer.alloc(165); b58(mint).copy(b, 0); b58(owner).copy(b, 32); b.writeBigUInt64LE(amount, 64); b[108] = 1; return b; };
const mintAcct = (supply: bigint, decimals: number) => { const b = Buffer.alloc(82); b.writeBigUInt64LE(supply, 36); b[44] = decimals; b[45] = 1; return b; };
const stateAcct = (mintA: string, mintB: string, a: ReturnType<typeof addrOf>) => {
  const b = Buffer.alloc(308);
  b[0] = 2; b[1] = 1; b[2] = PublicKey.findProgramAddressSync([new PublicKey(a.pool).toBuffer()], new PublicKey(program))[1];
  b58(CLASSIC).copy(b, 3); b58(a.vaultA).copy(b, 35); b58(a.vaultB).copy(b, 67); b58(a.lpMint).copy(b, 99); b58(mintA).copy(b, 131); b58(mintB).copy(b, 163);
  [25n, 10000n, 5n, 10000n].forEach((v, i) => b.writeBigUInt64LE(v, 195 + 8 * i));
  return b;
};
const acctJson = (data: Buffer, owner: string) => ({ data: [data.toString("base64"), "base64"], executable: false, lamports: 2_039_280, owner, rentEpoch: 0, space: data.length });
const ata = (mint: string, owner: string) => getAssociatedTokenAddressSync(new PublicKey(mint), new PublicKey(owner), true).toBase58();

interface Chain { accounts: Map<string, ReturnType<typeof acctJson>>; tokens: Record<string, string>; lamports: number; down: boolean; zeroUnknown: boolean; heldLp: { mint: string; amount: string }[] }
const newChain = (): Chain => ({ accounts: new Map(), tokens: {}, lamports: 20_000_000_000, down: false, zeroUnknown: false, heldLp: [] });
// A token account as the relay answers a 72-byte slice: mint, owner, amount.
const heldSlice = (mint: string, amount: string, owner: string) => { const b = Buffer.alloc(72); b.set(new PublicKey(mint).toBytes(), 0); b.set(new PublicKey(owner).toBytes(), 32); b.writeBigUInt64LE(BigInt(amount), 64); return b.toString("base64"); };
/** The four accounts of an open pool (as the liquidity panel reads them) in the stub chain. */
function addPool(c: Chain, mintB: string, fee: number, decB: number, reserveA: bigint, reserveB: bigint) {
  const a = addrOf(mintB, fee);
  c.accounts.set(a.vaultA, acctJson(tokenAcct(SOL, a.authority, reserveA), CLASSIC));
  c.accounts.set(a.vaultB, acctJson(tokenAcct(mintB, a.authority, reserveB), CLASSIC));
  c.accounts.set(a.pool, acctJson(stateAcct(SOL, mintB, a), program));
  c.accounts.set(a.lpMint, acctJson(mintAcct(1_000_000_000n, 6), CLASSIC));
  c.accounts.set(a.destination, acctJson(tokenAcct(a.lpMint, ME, 1_000_000_000n), CLASSIC)); // the creator's LP account
  c.accounts.set(SOL, acctJson(mintAcct(0n, 9), CLASSIC));
  c.accounts.set(mintB, acctJson(mintAcct(0n, decB), CLASSIC));
  return a;
}
async function mockChain(page: Page, c: Chain) {
  await page.route((u) => u.pathname === "/rpc", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { id: number; method: string; params: unknown[] };
    if (c.down) { await route.fulfill({ status: 500, body: "down" }); return; }
    const ok = (result: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result }) });
    switch (body.method) {
      case "getBalance": return ok({ context: { slot: 1 }, value: c.lamports });
      case "getAccountInfo": return ok({ context: { slot: 1 }, value: c.accounts.get(String(body.params[0])) ?? null });
      case "getTokenAccountBalance": {
        const amount = c.tokens[String(body.params[0])] ?? (c.zeroUnknown ? "0" : undefined);
        if (amount === undefined) return route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32602, message: "Invalid param: could not find account" } }) });
        return ok({ context: { slot: 1 }, value: { amount, decimals: 6, uiAmount: 0, uiAmountString: "0" } });
      }
      case "getMultipleAccounts": return ok({ context: { slot: 1 }, value: (body.params[0] as string[]).map((k) => c.accounts.get(k) ?? (c.tokens[k] !== undefined ? acctJson(tokenAcct(SOL, k, BigInt(c.tokens[k])), CLASSIC) : null)) });
      case "getTokenAccountsByOwner": { // the wallet's LP ATAs, owned by the wallet
        const who = String(body.params[0]);
        return ok({ context: { slot: 1 }, value: c.heldLp.map((h) => ({ pubkey: ata(h.mint, who), account: { data: [heldSlice(h.mint, h.amount, who), "base64"] } })) });
      }
      case "getLatestBlockhash": return ok({ context: { slot: 1 }, value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1_000 } });
      case "getRecentPrioritizationFees": return ok([]);
      case "getBlockHeight": return ok(900);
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
      await page.screenshot({ path: `${SHOTS}/${name}-${l}-${w}.png`, fullPage: true });
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

test.beforeAll(async ({ request }) => {
  const chains = (await (await request.get("/api/chains", { maxRetries: 3 })).json()) as { chainId: string; romeEvmProgramId: string; dex: { dexProgram: string } }[];
  chainCfg = chains.find((x) => x.chainId === "200010")!;
  usdcMint = (chains.find((x) => x.chainId === "200010") as unknown as { dex: { tiers: { pairId: string; mintA: string }[] } }).dex.tiers.find((t) => t.pairId === "USDC-SOL")!.mintA;
  program = chains.find((x) => x.chainId === "200010")!.dex.dexProgram;
});
test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: "ignoreErrors" }); });

async function wallet(page: Page, path: string, c: Chain = newChain(), opts: { lookupEmpty?: boolean; tokens?: Record<string, { symbol: string; name: string; verified: boolean; lookalikeOf?: string }>; kp?: Keypair } = {}) {
  const kp = opts.kp ?? KP;
  const seen = await serve(page, opts);
  await mockChain(page, c);
  await injectSolWallet(page, kp);
  await page.goto(path);
  await connectWallet(page, "solana");
  return { kp, seen };
}
const rowOf = (page: Page, sym: string) => page.getByTestId("pool-row").filter({ hasText: sym }).first();
const unlistedOf = (page: Page, sym: string) => page.getByTestId("unlisted-row").filter({ hasText: sym }).first();

test.describe("Created by you and My pools", () => {
  test.setTimeout(120_000);

  test("the tag is on the wallet's own pools in the table, in Show all and on the pool's page; another creator's pools carry none", async ({ page }) => {
    await wallet(page, "/pools?all=1");
    await expect(rowOf(page, "FOO")).toBeVisible({ timeout: 20_000 });
    await expect(rowOf(page, "FOO").getByTestId("created-by-you")).toHaveText("Created by you");
    await expect(rowOf(page, "BAR").getByTestId("created-by-you")).toHaveCount(0);
    await expect(unlistedOf(page, "BAZ")).toBeVisible({ timeout: 20_000 });
    await expect(unlistedOf(page, "BAZ").getByTestId("created-by-you")).toHaveText("Created by you");
    await expect(unlistedOf(page, "QUX").getByTestId("created-by-you")).toHaveCount(0);
    await look(page, "pools-created-by-you");
    await page.goto(`/pools/${addrOf(FOO, 30).pool}`);
    await expect(page.getByTestId("open-pool-mine")).toHaveText("Created by you", { timeout: 20_000 });
    await page.goto(`/pools/${addrOf(BAR, 30).pool}`);
    await expect(page.getByTestId("open-pool-page")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("open-pool-mine")).toHaveCount(0);
  });

  test("My pools: only the wallet's pools, listed and unlisted together; it is remembered after a reload", async ({ page }) => {
    await wallet(page, "/pools");
    await expect(rowOf(page, "FOO")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("pools-mine")).toHaveAttribute("aria-pressed", "false");
    await expect(rowOf(page, "BAR")).toBeVisible();
    await page.getByTestId("pools-mine").click();
    await expect(page.getByTestId("pools-mine")).toHaveAttribute("aria-pressed", "true");
    // the listed one with its numbers, and the unlisted one, in the same view; nothing else (no configured pool, no other creator's)
    await expect(page.getByTestId("pool-row")).toHaveCount(1);
    await expect(rowOf(page, "FOO")).toBeVisible();
    await expect(page.getByTestId("unlisted-row")).toHaveCount(1, { timeout: 20_000 });
    await expect(unlistedOf(page, "BAZ")).toBeVisible();
    await expect(page.getByTestId("unlisted-head")).toHaveText("Your unlisted pools");
    await expect(page.getByTestId("pools-show-all")).toHaveCount(0);
    await look(page, "pools-my-pools");
    // remembered per browser
    await page.reload();
    // the wallet is restored by itself; connect again only when it is not
    if (!(await page.getByTestId("wallet-account").waitFor({ timeout: 8_000 }).then(() => true, () => false))) await connectWallet(page, "solana");
    await expect(page.getByTestId("pools-mine")).toHaveAttribute("aria-pressed", "true", { timeout: 20_000 });
    await expect(page.getByTestId("pool-row")).toHaveCount(1);
    expect(await page.evaluate(() => window.localStorage.getItem("rome-dex:pools-mine"))).toBe("1");
    await page.getByTestId("pools-mine").click();
    await expect(rowOf(page, "BAR")).toBeVisible();
    expect(await page.evaluate(() => window.localStorage.getItem("rome-dex:pools-mine"))).toBe("0");
  });

  test("My pools of a wallet that created nothing says so, tersely, with no unlisted section", async ({ page }) => {
    await wallet(page, "/pools", newChain(), { kp: Keypair.generate() });
    await expect(rowOf(page, "FOO")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("pools-mine").click();
    await expect(page.getByTestId("pools-mine")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("my-pools-empty")).toHaveText("No pools created by this wallet.", { timeout: 20_000 });
    await expect(page.getByTestId("pool-row")).toHaveCount(0);
    await expect(page.getByTestId("unlisted-head")).toHaveCount(0);
    await expect(page.getByText("No unlisted pools.")).toHaveCount(0);
  });

  test("the device's 'Pools you created' drops a pool the book already holds, and keeps one that is not indexed yet", async ({ page }) => {
    const entry = (mintB: string, symbolB: string, fee: number) => {
      const a = addrOf(mintB, fee);
      return { kind: "simple", pool: a.pool, program, mintA: SOL, mintB, symbolA: "SOL", symbolB, decimalsA: 9, decimalsB: 6, vaultA: a.vaultA, vaultB: a.vaultB, feeBps: fee, tier: `${(fee / 100).toFixed(2)}%`, createdSig: "", createdAt: Date.now() };
    };
    const device = [entry(BAZ, "BAZ", 100), entry(NEW, "NEW", 30)]; // BAZ is in the book (unlisted, the wallet's); NEW is not
    await page.addInitScript((v) => { window.localStorage.setItem("rome-dex:my-pools", v); }, JSON.stringify(device));
    await wallet(page, "/pools");
    await expect(rowOf(page, "FOO")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("my-pool-row")).toHaveCount(1, { timeout: 20_000 });
    await expect(page.getByTestId("my-pool-row")).toContainText("NEW");
    await expect(page.getByTestId("my-pool-row")).not.toContainText("BAZ");
  });
});

test.describe("TVL is the priced value", () => {
  test.setTimeout(120_000);

  test("a pool with one priced token shows its priced value, partial, naming the unpriced token; the headline says partial too", async ({ page }) => {
    await wallet(page, "/pools");
    const cell = rowOf(page, "FOO").getByTestId("pool-row-tvl");
    // 10 SOL at $94 = $940: the FOO side has no oracle price and is not guessed at, never doubled
    await expect(cell).toContainText("$940.00", { timeout: 20_000 });
    await expect(cell).not.toContainText("$1.9K");
    await expect(cell.getByTestId("tvl-partial")).toHaveText("partial · FOO unpriced");
    await cell.hover();
    await expect(page.getByTestId("tooltip")).toHaveText("10 SOL + 5 FOO");
    await page.mouse.move(0, 0);
    await expect(page.getByTestId("pools-tvl-partial")).toHaveText("partial");
    await look(page, "pools-partial-tvl");
  });

  test("the pool's page says the same: the priced value, partial, the unpriced token", async ({ page }) => {
    await wallet(page, `/pools/${addrOf(FOO, 30).pool}`);
    const tvl = page.getByTestId("open-pool-page").locator(".kv .c").filter({ hasText: "TVL" });
    await expect(tvl).toContainText("$940.00", { timeout: 20_000 });
    await expect(tvl.getByTestId("tvl-partial")).toHaveText("partial · FOO unpriced");
  });
});

test.describe("The headline figures say partial", () => {
  test.setTimeout(120_000);
  const analytics = (page: Page) => page.route("**/api/analytics*", (r) => r.fulfill({
    json: {
      ok: true, generatedAt: Date.now(), pools: [], dailyVolumeUsd: [], dailyFeesUsd: [], dailyTvlUsd: [], laneSplit: { evmSwaps: 0, solSwaps: 0, evmVolumeUsd: 0, solVolumeUsd: 0 }, recent: [],
      totals: { tvlUsd: 940, tvlPartial: true, volumeUsd24h: 1200, volumeUsd7d: 1200, volumeUsd30d: 1200, volumeUsdAll: 1200, feesUsd24h: 3, feesUsd7d: 3, feesUsd30d: 3, feesUsdAll: 3, swapCount: 3 },
    },
  }));

  test("the swap lead (theme on) marks the pools figure 'partial'; Analytics shows a partial chip beside TVL", async ({ page }) => {
    await serve(page);
    await analytics(page);
    await page.goto("/");
    if (process.env.E2E_THEME === "on") {
      await expect(page.getByTestId("lead-facts")).toHaveAttribute("data-ready", "true", { timeout: 20_000 });
      await expect(page.getByTestId("lead-tvl-word")).toHaveText("pools");
      await expect(page.getByTestId("lead-tvl-partial")).toHaveText("partial");
      await look(page, "swap-lead-partial");
    }
    await page.goto("/analytics");
    await expect(page.getByTestId("tvl-partial")).toHaveText("partial", { timeout: 20_000 });
    await expect(page.getByTestId("tvl-now")).toHaveText("$940.00");
    await look(page, "analytics-partial");
  });
});

test.describe("Positions", () => {
  test.setTimeout(120_000);

  test("a position in a pool with an unpriced token shows its priced value (never doubled), partial, naming the token", async ({ page }) => {
    const c = newChain();
    const a = addPool(c, FOO, 30, 6, 10_000_000_000n, 5_000_000n); // 10 SOL + 5 FOO
    c.zeroUnknown = true; // every other token account the page asks about holds nothing
    c.heldLp = [{ mint: a.lpMint, amount: "500000000" }]; // half of the 1,000,000,000 minted + 1,000 locked
    await wallet(page, "/positions", c);
    await expect(page.getByTestId("pos-partial")).toHaveText("partial · FOO unpriced", { timeout: 30_000 });
    await expect(page.locator(".poscard .v").first()).toContainText("$470.00"); // half of 10 SOL x $94 = $940, the FOO side not guessed at (and never doubled)
    await expect(page.getByTestId("positions-total-partial")).toHaveText("partial", { timeout: 20_000 });
    await look(page, "positions-partial");
  });

  test("at 390 px the page never scrolls sideways with a partial position (the note wraps, the chip goes under the figure)", async ({ page }) => {
    const c = newChain();
    const a = addPool(c, FOO, 30, 6, 10_000_000_000n, 5_000_000n);
    c.zeroUnknown = true;
    c.heldLp = [{ mint: a.lpMint, amount: "500000000" }];
    await wallet(page, "/positions", c);
    await expect(page.getByTestId("pos-partial")).toHaveText("partial · FOO unpriced", { timeout: 30_000 });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId("positions-total-partial")).toBeVisible({ timeout: 20_000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    // the chip is whole (not cut to "partia"): it sits inside its tile
    const chip = await page.getByTestId("positions-total-partial").boundingBox();
    expect(chip && chip.x + chip.width <= 390).toBe(true);
  });
});

test.describe("Listing progress", () => {
  test.setTimeout(120_000);

  test("below the floor: how far; an unverified token is named", async ({ page }) => {
    const c = newChain();
    addPool(c, BAZ, 100, 6, 20_000_000_000n, 40_000_000n);
    addPool(c, QUX, 5, 6, 20_000_000_000n, 40_000_000n);
    await wallet(page, `/pools/${addrOf(BAZ, 100).pool}`, c);
    await expect(page.getByTestId("listing-progress")).toHaveText("$840 priced · $1,000 to list", { timeout: 20_000 });
    await look(page, "pool-page-listing-progress");
    await page.goto(`/pools/${addrOf(QUX, 5).pool}`);
    await expect(page.getByTestId("listing-progress")).toHaveText("Token not verified: QUX", { timeout: 20_000 });
    // on the row, the badge says the same on hover
    await page.goto("/pools?all=1");
    await unlistedOf(page, "BAZ").getByTestId("unlisted-badge").hover();
    await expect(page.getByTestId("tooltip")).toHaveText("$840 priced · $1,000 to list");
  });
});

test.describe("A pool the indexer has not recorded yet", () => {
  test.setTimeout(120_000);

  test("its page reads it on chain: Indexing…, its reserves, its fee, its creator; it turns into the book's row on its own", async ({ page }) => {
    const c = newChain();
    const a = addPool(c, NEW, 30, 6, 12_000_000_000n, 24_000_000n);
    await wallet(page, `/pools/${a.pool}`, c, { lookupEmpty: true });
    await expect(page.getByTestId("open-pool-page")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("indexing-badge")).toHaveText("Indexing…");
    await expect(page.getByTestId("open-pool-fee")).toHaveText("0.30%");
    await expect(page.getByTestId("open-pool-mine")).toHaveText("Created by you"); // its destination LP account is the wallet's
    await expect(page.getByTestId("open-pool-page").locator(".kv .c").filter({ hasText: "Reserve SOL" })).toContainText("12");
    await expect(page.getByTestId("unlisted-badge")).toHaveCount(0);
    await expect(page.getByTestId("listing-progress")).toHaveCount(0);
    await look(page, "pool-page-indexing");
  });

  test("a token the token service verifies is not tagged Unverified on the Indexing page; one it does not is", async ({ page }) => {
    const c = newChain();
    const a = addPool(c, NEW, 30, 6, 12_000_000_000n, 24_000_000n);
    await wallet(page, `/pools/${a.pool}`, c, { lookupEmpty: true, tokens: { [NEW]: { symbol: "NEWT", name: "Newt", verified: true } } });
    await expect(page.getByTestId("indexing-badge")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("open-pool-title")).toContainText("NEWT");
    await expect(page.getByTestId("open-tag-unverified")).toHaveCount(0);
    const b = addPool(c, QUX, 30, 6, 12_000_000_000n, 24_000_000n); // the stub's state account always holds a 0.30% fee
    await page.goto(`/pools/${b.pool}`);
    await expect(page.getByTestId("indexing-badge")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("open-tag-unverified")).toHaveText("Unverified");
  });

  test("a look-alike token is tagged Look-alike while the pool is Indexing, and its review says it is another token with the listed symbol", async ({ page }) => {
    const c = newChain();
    const a = addPool(c, NEW, 30, 6, 12_000_000_000n, 24_000_000n);
    // the token service names the look-alike with its own short address, as the real one does
    await wallet(page, `/pools/${a.pool}`, c, { lookupEmpty: true, tokens: { [NEW]: { symbol: `USDC (${NEW.slice(0, 4)}…${NEW.slice(-4)})`, name: "USD Coin", verified: false, lookalikeOf: usdcMint } } });
    await expect(page.getByTestId("indexing-badge")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("open-tag-lookalike")).toHaveText("Look-alike");
    await expect(page.getByTestId("open-tag-unverified")).toHaveCount(0);
    // the review, before any send, says it in a line
    const panel = page.getByTestId("open-pool-trade").getByTestId("trade-my-pool");
    await panel.getByTestId("trade-amount").fill("1");
    await expect(panel.getByTestId("trade-quote")).toBeVisible({ timeout: 20_000 });
    await panel.getByTestId("trade-btn").click();
    await expect(panel.getByTestId("trade-review")).toBeVisible();
    await expect(panel.getByTestId("review-token-out-tag")).toHaveText("Look-alike");
    await expect(panel.getByTestId("trade-review")).toContainText("Same symbol as listed USDC. Different token.");
    await expect(panel.getByTestId("trade-confirm")).toHaveText("Swap anyway");
  });

  test("a pool that is not on chain says it does not exist, only after a successful empty read; a read that fails says it could not read", async ({ page }) => {
    const c = newChain();
    await wallet(page, `/pools/${addrOf(NEW, 30).pool}`, c, { lookupEmpty: true });
    await expect(page.getByText("This pool does not exist.")).toBeVisible({ timeout: 30_000 });
    c.down = true; // the chain read fails: not "does not exist"
    await page.goto(`/pools/${addrOf(NEW, 5).pool}`);
    await expect(page.getByTestId("pool-read-failed")).toHaveText("Couldn't read this pool.", { timeout: 30_000 });
    await expect(page.getByText("This pool does not exist.")).toHaveCount(0);
  });
});

test.describe("Add anyway for the creator's own pool", () => {
  test.setTimeout(120_000);

  test("an unlisted pool the wallet created asks for Add anyway, with both mint addresses, the warning, the pool price, the deposit and the LP received", async ({ page }) => {
    const c = newChain();
    addPool(c, BAZ, 100, 6, 20_000_000_000n, 40_000_000n);
    const kp = KP;
    c.tokens[ata(BAZ, ME)] = "100000000";
    const seen = await serve(page);
    void seen;
    await mockChain(page, c);
    await injectSolWallet(page, kp);
    await page.goto(`/pools/${addrOf(BAZ, 100).pool}`);
    await connectWallet(page, "solana");
    await expect(page.getByTestId("open-pool-mine")).toBeVisible({ timeout: 20_000 }); // the wallet created it
    const panel = page.getByTestId("liquidity-panel");
    await expect(panel).toBeVisible({ timeout: 20_000 });
    await panel.getByTestId("liq-add-input").fill("0.5");
    await expect(panel.getByTestId("add-liquidity-btn")).toBeEnabled({ timeout: 20_000 });
    await panel.getByTestId("add-liquidity-btn").click();
    await expect(panel.getByTestId("liq-review")).toBeVisible();
    await expect(panel.getByTestId("liq-confirm")).toHaveText("Add anyway");
    await expect(panel.getByTestId("liq-review-facts")).toHaveText("Not listed.");
    await expect(panel.getByTestId("liq-review-mint-a-short")).toHaveText(`${SOL.slice(0, 4)}…${SOL.slice(-4)}`);
    await expect(panel.getByTestId("liq-review-mint-b-short")).toHaveText(`${BAZ.slice(0, 4)}…${BAZ.slice(-4)}`);
    await expect(panel.getByTestId("liq-review-mint-a-copy")).toBeVisible();
    await expect(panel.getByTestId("liq-review-mint-b-copy")).toBeVisible();
    await expect(panel.getByTestId("liq-review-price")).toContainText("Pool price 1 ");
    await expect(panel.getByTestId("liq-review-add")).toContainText("Add 0.5 SOL + ");
    await expect(panel.getByTestId("liq-review-lp")).toContainText("LP received ");
    await look(page, "pool-page-add-review-creator");
    // Remove never asks
    await panel.getByTestId("liq-review-cancel").click();
    await panel.getByTestId("liq-tab-remove").click();
    await expect(panel.getByTestId("liq-review")).toHaveCount(0);
  });
});

void chainCfg;
