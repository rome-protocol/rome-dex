/**
 * open-pools-liquidity.spec.ts: Add and Remove liquidity on a pool anyone created, against the stub server with a stubbed pool book AND a stubbed chain for the open pools
 * (their four accounts, the wallet's token accounts, its SOL: the /rpc relay is answered here for those keys; everything else goes on to the stub).
 *   - the pool page of a listed pool: Add sends the ONE transaction (ensure accounts, wrap SOL, deposit on THAT pool's accounts, close wSOL); Remove sends payout accounts, withdraw, close
 *   - a pool that is not listed (or has a tagged token): Add asks for "Add anyway" with the facts; Remove never asks
 *   - the "Pools you created" row and the Show all row open the same panel; a phone's Show all row opens the pool page
 *   - the EVM lane sends the same call through the CPI precompile, owned by the user's PDA
 *   - Token-2022: "Not supported"; Positions lists the wallet's LP in open pools with Remove, found through the bounded lookup
 *   - create-clmm off: no Concentrated create path; the switch off changes nothing; one Unverified chip per row
 * Screenshots (both looks, 1440 and 390 wide) go to $OPEN_POOLS_SHOTS when it is set; run with E2E_THEME=on for them.
 */
import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { Keypair, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, NATIVE_MINT } from "@solana/spl-token";
import { getBase58Decoder, getTransactionDecoder, getCompiledTransactionMessageDecoder } from "@solana/kit";
import { ethers } from "ethers";
import { connectWallet, mockEvmRpc, pickToken } from "./helpers";
import { injectSolWallet } from "./testWallets";
import { evmPdaFor } from "../lib/walletActions";
import { resolvePoolAddresses, lpMintOf } from "../lib/poolPda.mjs";

const SHOTS = process.env.OPEN_POOLS_SHOTS;
const CLASSIC = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const T22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const pk = (n: number, m = 9) => new PublicKey(Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? n : i === 1 ? m : 9))).toBase58();
const CREATOR = pk(99);
const SOL = NATIVE_MINT.toBase58();
const OPN = pk(41), BAZ = pk(42), QUX = pk(43), WEIRD = pk(44);

let program = "", authorityOf30 = "";
let chainCfg: { romeEvmProgramId: string } | undefined;

interface Pool { name: string; mintB: string; symbolB: string; fee: number; tier: string; addr: ReturnType<typeof resolvePoolAddresses>; facts: Record<string, unknown>; listed: boolean; t22?: boolean }
let L!: Pool, U!: Pool, W!: Pool; // listed, unlisted (an unverified token), Token-2022

const classic = () => CLASSIC;
const t22 = () => T22;
const facts = (mint: string, symbol: string, over: Record<string, unknown> = {}) => ({ mint, symbol, name: null, decimals: 6, tokenProgram: classic(), verified: false, lookalikeOf: null, configured: false, ...over });
const solFacts = () => facts(SOL, "SOL", { decimals: 9, verified: true, configured: true });
const short = (m: string) => `${m.slice(0, 4)}…${m.slice(-4)}`;
const makePool = (name: string, mintB: string, symbolB: string, fee: number, listed: boolean, tokenB: Record<string, unknown>, t22 = false): Pool => ({
  name, mintB, symbolB, fee, tier: `${(fee / 100).toFixed(2)}%`, addr: resolvePoolAddresses(program, SOL, mintB, fee, CLASSIC, CLASSIC), facts: tokenB, listed, t22,
});
const rowOf = (p: Pool, over: Record<string, unknown> = {}) => ({
  pairId: `${SOL}-${p.mintB}`, pairName: `SOL / ${p.symbolB}`, poolId: -10 - p.fee, tier: p.tier, bps: p.fee, program, swapState: p.addr.pool, reserveA: p.listed ? "20000000000" : null, reserveB: p.listed ? "40000000" : null,
  lpSupply: p.listed ? "1000001000" : null, feesAccruedA: p.listed ? "0" : null, feesAccruedB: p.listed ? "0" : null, decimalsA: 9, decimalsB: 6, symbolA: "SOL", symbolB: p.symbolB,
  source: "open", listed: p.listed, routable: !p.t22, mintA: SOL, mintB: p.mintB, vaultA: p.addr.vaultA, vaultB: p.addr.vaultB, poolMint: p.addr.lpMint, authority: p.addr.authority,
  feeTradeNum: 25, feeTradeDen: 10000, feeOwnerNum: 5, feeOwnerDen: 10000, creator: CREATOR, tokenA: solFacts(), tokenB: p.facts,
  listing: { status: p.listed ? "listed" : "unlisted", reason: p.listed ? null : "token not verified", tvlUsd: p.listed ? 6000 : 400 }, ...over,
});

// ---- the stubbed chain: the four accounts of each open pool, and the wallet's accounts ----
const b58 = (s: string) => Buffer.from(new PublicKey(s).toBytes());
const tokenAcct = (mint: string, owner: string, amount: bigint) => { const b = Buffer.alloc(165); b58(mint).copy(b, 0); b58(owner).copy(b, 32); b.writeBigUInt64LE(amount, 64); b[108] = 1; return b; };
const mintAcct = (supply: bigint, decimals: number) => { const b = Buffer.alloc(82); b.writeBigUInt64LE(supply, 36); b[44] = decimals; b[45] = 1; return b; };
const stateAcct = () => { const b = Buffer.alloc(308); b[0] = 2; b[1] = 1; [25n, 10000n, 5n, 10000n].forEach((v, i) => b.writeBigUInt64LE(v, 195 + 8 * i)); return b; };
const acctJson = (data: Buffer, owner: string) => ({ data: [data.toString("base64"), "base64"], executable: false, lamports: 2_039_280, owner, rentEpoch: 0, space: data.length });

interface Chain { accounts: Map<string, ReturnType<typeof acctJson>>; tokens: Record<string, string>; lamports: number; sent: string[]; landed: boolean; heldLp: { mint: string; amount: string; address?: string; owner?: string }[]; reads: string[]; multi: { keys: string[]; commitment?: string }[]; balanceKeys: string[] }
function newChain(): Chain {
  const c: Chain = { accounts: new Map(), tokens: {}, lamports: 20_000_000_000, sent: [], landed: false, heldLp: [], reads: [], multi: [], balanceKeys: [] };
  for (const p of [L, U, W]) {
    c.accounts.set(p.addr.vaultA, acctJson(tokenAcct(SOL, p.addr.authority, 20_000_000_000n), CLASSIC));
    c.accounts.set(p.addr.vaultB, acctJson(tokenAcct(p.mintB, p.addr.authority, 40_000_000n), CLASSIC));
    c.accounts.set(p.addr.pool, acctJson(stateAcct(), program));
    c.accounts.set(p.addr.lpMint, acctJson(mintAcct(1_000_000_000n, 6), CLASSIC));
  }
  return c;
}
// A token account as the relay answers a 72-byte slice: mint, owner, amount.
function heldSlice(mint: string, amount: string, owner: string): string {
  const b = Buffer.alloc(72);
  b.set(new PublicKey(mint).toBytes(), 0);
  b.set(new PublicKey(owner).toBytes(), 32);
  b.writeBigUInt64LE(BigInt(amount), 64);
  return b.toString("base64");
}
const ata = (mint: string, owner: string) => getAssociatedTokenAddressSync(new PublicKey(mint), new PublicKey(owner), true).toBase58();

async function mockChain(page: Page, c: Chain) {
  await page.route((u) => u.pathname === "/rpc", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { id: number; method: string; params: unknown[] };
    const ok = (result: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result }) });
    const err = (message: string) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32602, message } }) });
    c.reads.push(body.method);
    switch (body.method) {
      case "getBalance": return ok({ context: { slot: 1 }, value: c.lamports });
      case "getTokenAccountBalance": {
        c.balanceKeys.push(String(body.params[0]));
        const amount = c.tokens[String(body.params[0])];
        if (amount === undefined) return err("Invalid param: could not find account");
        return ok({ context: { slot: 1 }, value: { amount, decimals: 6, uiAmount: 0, uiAmountString: "0" } });
      }
      case "getAccountInfo": { // a token account the wallet holds (the account-setup check), or nothing
        const k = String(body.params[0]);
        return ok({ context: { slot: 1 }, value: c.accounts.get(k) ?? (c.tokens[k] !== undefined ? acctJson(tokenAcct(SOL, k, BigInt(c.tokens[k])), CLASSIC) : null) });
      }
      case "getMultipleAccounts": c.multi.push({ keys: body.params[0] as string[], commitment: (body.params[1] as { commitment?: string } | undefined)?.commitment }); return ok({ context: { slot: 1 }, value: (body.params[0] as string[]).map((k) => c.accounts.get(k) ?? (c.tokens[k] !== undefined ? acctJson(tokenAcct(SOL, k, BigInt(c.tokens[k])), CLASSIC) : null)) });
      case "getTokenAccountsByOwner": { // the wallet's token accounts: by default the wallet's ATA of the mint, owned by the wallet
        const who = String(body.params[0]);
        return ok({ context: { slot: 1 }, value: c.heldLp.map((h) => ({ pubkey: h.address ?? ata(h.mint, who), account: { data: [heldSlice(h.mint, h.amount, h.owner ?? who), "base64"] } })) });
      }
      case "getLatestBlockhash": return ok({ context: { slot: 1 }, value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1_000 } });
      case "simulateTransaction": return ok({ context: { slot: 1 }, value: { err: null, unitsConsumed: 30_000, logs: [] } });
      case "getRecentPrioritizationFees": return ok([]);
      case "getBlockHeight": return ok(900);
      case "sendTransaction": {
        const b64 = (body.params as string[])[0];
        c.sent.push(b64); c.landed = true;
        const bytes = Buffer.from(b64, "base64");
        return ok(getBase58Decoder().decode(bytes.subarray(bytes.length - 64)));
      }
      case "getSignatureStatuses": return ok({ context: { slot: 2 }, value: [c.landed ? { slot: 2, confirmations: null, err: null, confirmationStatus: "confirmed" } : null] });
      default: return route.fallback();
    }
  });
}

type Mode = "on" | "off";
interface Seen { pools: string[] }
async function serve(page: Page, mode: Mode, opts: { clmm?: Mode; lp?: Pool[] } = {}): Promise<Seen> {
  const seen: Seen = { pools: [] };
  await page.route((u) => u.pathname === "/api/env", async (route) => {
    const res = await route.fetch({ maxRetries: 3 });
    const body = await res.json();
    body.features = { ...body.features, "open-pools": mode, "create-clmm": opts.clmm ?? "on" };
    await route.fulfill({ response: res, json: body });
  });
  await page.route((u) => u.pathname === "/api/pools", async (route) => {
    const u = new URL(route.request().url());
    seen.pools.push(u.search);
    if (u.searchParams.get("lp") !== null) { // the Positions lookup of a wallet's LP by mint
      const asked = (u.searchParams.get("lp") ?? "").split(",");
      const rows = (opts.lp ?? []).filter((p) => asked.includes(p.addr.lpMint)).map((p) => rowOf(p, { listed: p.listed, reserveA: null, reserveB: null, lpSupply: null }));
      await route.fulfill({ json: { ok: true, pools: rows, snapshotAgeMs: null, lp: { asked: asked.length, found: rows.length } } });
      return;
    }
    const res = await route.fetch({ maxRetries: 3 });
    const body = await res.json();
    const on = mode === "on";
    const wantOpen = on && (u.searchParams.get("open") === "1" || u.searchParams.get("all") === "1");
    if (wantOpen) body.pools = [...body.pools, ...[L, U, W].filter((p) => p.listed).map((p) => rowOf(p))];
    const one = on && u.searchParams.get("open") === "1" ? u.searchParams.get("pool") : null;
    if (one) {
      const found = [L, U, W].filter((p) => !p.listed && p.addr.pool === one).map((p) => rowOf(p));
      body.pools = [...body.pools, ...found];
      body.unlisted = { total: found.length, limit: 1, offset: 0, returned: found.length };
    } else if (on && u.searchParams.get("all") === "1") {
      const unl = [U, W].map((p) => rowOf(p)).concat([rowOf(makePool("two", QUX, "QUX", 5, false, facts(QUX, "QUX")), { mintA: BAZ, symbolA: "BAZ", tokenA: facts(BAZ, "BAZ"), swapState: pk(70) })]);
      body.pools = [...body.pools, ...unl];
      body.unlisted = { total: unl.length, limit: 50, offset: 0, returned: unl.length };
    }
    await route.fulfill({ response: res, json: body });
  });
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
      await page.screenshot({ path: `${SHOTS}/${name}-${l}-${w}.png`, fullPage: true });
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

test.beforeAll(async ({ request }) => {
  const chains = (await (await request.get("/api/chains", { maxRetries: 3 })).json()) as { chainId: string; romeEvmProgramId: string; dex: { dexProgram: string; tiers: { authority: string }[] } }[];
  const c = chains.find((x) => x.chainId === "200010")!;
  chainCfg = c; program = c.dex.dexProgram; authorityOf30 = c.dex.tiers[0].authority;
  L = makePool("listed", OPN, "OPN", 30, true, facts(OPN, "OPN", { verified: true }));
  U = makePool("unlisted", BAZ, "BAZ", 100, false, facts(BAZ, "BAZ"));
  W = makePool("t22", WEIRD, "WEIRD", 5, false, facts(WEIRD, "WEIRD", { tokenProgram: t22() }), true);
});
test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: "ignoreErrors" }); });

const EVM_ADDR = "0x1111222233334444555566667777888899990000";
const EVM_SCRIPT = `(() => { window.__sentTxs = [];
  window.ethereum = { isMetaMask: true, request: async ({ method, params }) => {
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return ['${EVM_ADDR}'];
    if (method === 'eth_chainId') return '0x30D4A'; if (method === 'net_version') return '200010';
    if (method === 'eth_maxPriorityFeePerGas' || method === 'eth_gasPrice') return '0x0';
    if (method === 'eth_blockNumber') return '0x10'; if (method === 'eth_getTransactionCount') return '0x0';
    if (method === 'eth_sendTransaction') { window.__sentTxs.push(params[0]); return '0x' + 'ab'.repeat(32); }
    return null; }, on: () => {}, removeListener: () => {} }; })();`;

interface Msg { staticAccounts: string[]; instructionHeaders: { programAccountIndex: number }[]; instructionPayloads: { instructionAccountIndices: number[]; instructionData: Uint8Array }[] }
function decodeTx(b64: string): { progs: string[]; msg: Msg; keysOf: (i: number) => string[] } {
  const tx = getTransactionDecoder().decode(Buffer.from(b64, "base64"));
  const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes) as unknown as Msg;
  const progs = msg.instructionHeaders.map((i) => msg.staticAccounts[i.programAccountIndex]);
  const keysOf = (i: number) => msg.instructionPayloads[i].instructionAccountIndices.map((x) => msg.staticAccounts[x]);
  return { progs, msg, keysOf };
}

async function solWallet(page: Page, c: Chain, mode: Mode = "on", path = "/pools", opts: { clmm?: Mode; lp?: Pool[]; prep?: (owner: string) => void } = {}) {
  const kp = Keypair.generate();
  opts.prep?.(kp.publicKey.toBase58()); // the wallet's accounts exist before the page reads them
  const seen = await serve(page, mode, opts);
  await mockChain(page, c);
  await injectSolWallet(page, kp);
  await page.goto(path);
  await connectWallet(page, "solana");
  return { kp, seen };
}
const fund = (c: Chain, owner: string, p: Pool, opn = "100000000") => { c.tokens[ata(p.mintB, owner)] = opn; };

test.describe("open pools: Add and Remove on the pool's page", () => {
  test.setTimeout(120_000);

  test("a listed pool: Add sends one transaction on THAT pool's accounts (ensure, wrap SOL, deposit, close wSOL), with no review", async ({ page }) => {
    const c = newChain();
    await solWallet(page, c, "on", `/pools/${L.addr.pool}`, { prep: (o) => fund(c, o, L) });
    const panel = page.getByTestId("liquidity-panel");
    await expect(panel).toBeVisible({ timeout: 20_000 });
    await expect(panel.getByTestId("add-liquidity-btn")).toHaveText(/Enter an amount|Reading pool/);
    await panel.getByTestId("liq-add-input").fill("0.5");
    await expect(panel.getByTestId("add-preview")).toBeVisible({ timeout: 20_000 });
    await expect(panel.getByTestId("paired-b")).toContainText("OPN");
    await look(page, "pool-page-add");
    await expect(panel.getByTestId("add-liquidity-btn")).toBeEnabled({ timeout: 20_000 });
    await panel.getByTestId("add-liquidity-btn").click();
    await expect(panel.getByTestId("liq-review")).toHaveCount(0); // listed, both tokens verified: no review
    await expect.poll(() => c.sent.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
    const { progs, msg, keysOf } = decodeTx(c.sent[0]);
    // [ensure A (wSOL), ensure B, ensure LP, System transfer (wrap), SyncNative, deposit, CloseAccount of the wSOL account]
    expect(progs).toEqual([ATA_PROGRAM, ATA_PROGRAM, ATA_PROGRAM, SYSTEM_PROGRAM, CLASSIC, program, CLASSIC]);
    expect(Array.from(msg.instructionPayloads[5].instructionData)[0]).toBe(2); // Deposit
    const keys = keysOf(5);
    expect(keys[0]).toBe(L.addr.pool); // the pool the page shows
    expect(keys[1]).toBe(L.addr.authority);
    expect(keys[5]).toBe(L.addr.vaultA);
    expect(keys[6]).toBe(L.addr.vaultB);
    expect(keys[7]).toBe(L.addr.lpMint);
    expect(Array.from(msg.instructionPayloads[6].instructionData)).toEqual([9]); // closed last: the unused excess comes back as plain SOL
    await expect(page.getByTestId("liq-flow")).toBeVisible();
  });

  test("Remove: the tab, 100% of the LP held, one transaction (ensure payout accounts, withdraw on that pool, close wSOL), no review", async ({ page }) => {
    const c = newChain();
    await solWallet(page, c, "on", `/pools/${U.addr.pool}`, { prep: (o) => { c.tokens[ata(U.addr.lpMint, o)] = "100000000"; } }); // an unlisted pool: Remove still never asks
    const panel = page.getByTestId("liquidity-panel");
    await expect(panel).toBeVisible({ timeout: 20_000 });
    await panel.getByTestId("liq-tab-remove").click();
    await expect(panel.getByTestId("lp-balance")).toContainText("100", { timeout: 20_000 });
    await panel.getByTestId("chip-100").click();
    await expect(panel.getByTestId("liq-receive-min")).toBeVisible();
    await look(page, "pool-page-remove");
    await panel.getByTestId("remove-liquidity-btn").click();
    await expect(panel.getByTestId("liq-review")).toHaveCount(0);
    await expect.poll(() => c.sent.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
    const { progs, msg, keysOf } = decodeTx(c.sent[0]);
    expect(progs).toEqual([ATA_PROGRAM, ATA_PROGRAM, program, CLASSIC]);
    expect(Array.from(msg.instructionPayloads[2].instructionData)[0]).toBe(3); // Withdraw
    expect(keysOf(2)[0]).toBe(U.addr.pool);
    expect(Array.from(msg.instructionPayloads[3].instructionData)).toEqual([9]);
  });

  test("a pool that is not listed: Add shows the review with the facts and Add anyway; Back closes it; a changed amount closes it; confirming sends", async ({ page }) => {
    const c = newChain();
    await solWallet(page, c, "on", `/pools/${U.addr.pool}`, { prep: (o) => fund(c, o, U) });
    const panel = page.getByTestId("liquidity-panel");
    await expect(panel).toBeVisible({ timeout: 20_000 });
    await panel.getByTestId("liq-add-input").fill("0.5");
    await expect(panel.getByTestId("add-liquidity-btn")).toBeEnabled({ timeout: 20_000 });
    await panel.getByTestId("add-liquidity-btn").click();
    await expect(panel.getByTestId("liq-review")).toBeVisible();
    await expect(panel.getByTestId("liq-review-facts")).toHaveText("Not listed. BAZ is unverified.");
    await expect(panel.getByTestId("review-token-b-tag")).toHaveText("Unverified");
    await expect(panel.getByTestId("review-token-b-address")).toHaveText(BAZ);
    await expect(panel.getByTestId("liq-confirm")).toHaveText("Add anyway");
    expect(c.sent).toEqual([]); // nothing is sent before the confirm
    await look(page, "pool-page-add-review");
    await panel.getByTestId("liq-review-cancel").click();
    await expect(panel.getByTestId("liq-review")).toHaveCount(0);
    await panel.getByTestId("add-liquidity-btn").click();
    await expect(panel.getByTestId("liq-review")).toBeVisible();
    await panel.getByTestId("liq-add-input").fill("0.4"); // a changed amount closes the review
    await expect(panel.getByTestId("liq-review")).toHaveCount(0);
    await expect(panel.getByTestId("add-liquidity-btn")).toBeEnabled({ timeout: 20_000 });
    await panel.getByTestId("add-liquidity-btn").click();
    await panel.getByTestId("liq-confirm").click();
    await expect.poll(() => c.sent.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
    expect(decodeTx(c.sent[0]).keysOf(5)[0]).toBe(U.addr.pool);
  });

  test("a Token-2022 pool's page says Not supported and shows no liquidity panel", async ({ page }) => {
    const c = newChain();
    await solWallet(page, c, "on", `/pools/${W.addr.pool}`);
    await expect(page.getByTestId("open-pool-no-liquidity")).toHaveText("Not supported · Token-2022 mint", { timeout: 20_000 });
    await expect(page.getByTestId("liquidity-panel")).toHaveCount(0);
  });
});

test.describe("open pools: the other places", () => {
  test.setTimeout(120_000);

  test("Show all: an unlisted row has Add and Remove; Add opens the panel in the row, and its review asks for Add anyway", async ({ page }) => {
    const c = newChain();
    await solWallet(page, c, "on", "/pools?all=1", { prep: (o) => fund(c, o, U) });
    const row = page.getByTestId("unlisted-row").filter({ hasText: "BAZ" }).first();
    await expect(row).toBeVisible({ timeout: 20_000 });
    await row.getByTestId("unlisted-add").click();
    const panel = page.getByTestId("unlisted-liq-row").getByTestId("liquidity-panel");
    await expect(panel).toBeVisible({ timeout: 20_000 });
    await panel.getByTestId("liq-add-input").fill("0.5");
    await expect(panel.getByTestId("add-liquidity-btn")).toBeEnabled({ timeout: 20_000 });
    await panel.getByTestId("add-liquidity-btn").click();
    await expect(panel.getByTestId("liq-confirm")).toHaveText("Add anyway");
    await look(page, "pools-show-all-add");
    await row.getByTestId("unlisted-remove").click(); // another tab of the same row: the panel is replaced
    await expect(page.getByTestId("unlisted-liq-row").getByTestId("liq-tab-remove")).toHaveAttribute("aria-selected", "true");
    // a Token-2022 row has no Add or Remove, and says why
    const weird = page.getByTestId("unlisted-row").filter({ hasText: "WEIRD" });
    await expect(weird.getByTestId("unlisted-add")).toHaveCount(0);
    await expect(weird.getByTestId("unlisted-remove")).toHaveCount(0);
    await expect(weird.getByTestId("unlisted-no-trade")).toBeVisible();
  });

  test("on a phone, a Show all row's Add opens the pool's page (a panel does not fit a table row there)", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const c = newChain();
    await solWallet(page, c, "on", "/pools?all=1");
    const row = page.getByTestId("unlisted-row").filter({ hasText: "BAZ" }).first();
    await expect(row.getByTestId("unlisted-add")).toBeHidden({ timeout: 20_000 });
    await row.getByTestId("unlisted-add-link").click();
    await expect(page).toHaveURL(new RegExp(`/pools/${U.addr.pool}$`));
    await expect(page.getByTestId("liquidity-panel")).toBeVisible({ timeout: 20_000 });
  });

  const myPoolEntry = (p: Pool) => ({
    kind: "simple", pool: p.addr.pool, program, mintA: SOL, mintB: p.mintB, symbolA: "SOL", symbolB: p.symbolB, decimalsA: 9, decimalsB: 6, vaultA: p.addr.vaultA, vaultB: p.addr.vaultB,
    feeBps: p.fee, tier: p.tier, createdSig: "", createdAt: Date.now(),
  });

  test("Pools you created: a simple pool's row has Add and Remove; Add opens the panel (the pool is looked up for its review); switch off: neither button", async ({ page }) => {
    const c = newChain();
    await page.addInitScript((e) => window.localStorage.setItem("rome-dex:my-pools", JSON.stringify([e])), myPoolEntry(U));
    await solWallet(page, c, "on", "/pools", { prep: (o) => fund(c, o, U) });
    const row = page.getByTestId("my-pool-row");
    await expect(row).toBeVisible({ timeout: 20_000 });
    await row.getByTestId("my-pool-add").click();
    const panel = page.getByTestId("my-pool-liq-row").getByTestId("liquidity-panel");
    await expect(panel).toBeVisible({ timeout: 20_000 });
    await panel.getByTestId("liq-add-input").fill("0.5");
    await expect(panel.getByTestId("add-liquidity-btn")).toBeEnabled({ timeout: 20_000 });
    await panel.getByTestId("add-liquidity-btn").click();
    await expect(panel.getByTestId("liq-review-facts")).toHaveText("Not listed. BAZ is unverified.");
    await look(page, "pools-you-created-add");
    await row.getByTestId("my-pool-remove").click();
    await expect(page.getByTestId("my-pool-liq-row").getByTestId("liq-tab-remove")).toHaveAttribute("aria-selected", "true");
    await row.getByTestId("my-pool-remove").click(); // Close
    await expect(page.getByTestId("my-pool-liq-row")).toHaveCount(0);
  });

  test("Pools you created, switch off: the row is as it was, with no Add or Remove", async ({ page }) => {
    const c = newChain();
    await page.addInitScript((e) => window.localStorage.setItem("rome-dex:my-pools", JSON.stringify([e])), myPoolEntry(U));
    await solWallet(page, c, "off", "/pools");
    await expect(page.getByTestId("my-pool-row")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("my-pool-trade")).toBeVisible();
    await expect(page.getByTestId("my-pool-add")).toHaveCount(0);
    await expect(page.getByTestId("my-pool-remove")).toHaveCount(0);
  });

  test("a listed open pool's row on Pools has Add, like a configured pool's", async ({ page }) => {
    const c = newChain();
    await solWallet(page, c, "on", "/pools");
    const row = page.getByTestId("pool-row").filter({ hasText: "OPN" });
    await expect(row).toBeVisible({ timeout: 20_000 });
    await expect(row.getByTestId("pool-row-add")).toBeVisible();
  });
});

test.describe("open pools: the EVM lane", () => {
  test.setTimeout(120_000);

  test("Add sends the deposit through the CPI precompile on the pinned pool, owned by the user's PDA; Remove the withdraw", async ({ page }) => {
    const c = newChain();
    const pda = evmPdaFor(EVM_ADDR, chainCfg!.romeEvmProgramId).toBase58();
    // the PDA's token accounts exist (no setup transactions) and hold the tokens
    c.tokens[ata(SOL, pda)] = "10000000000"; c.tokens[ata(L.mintB, pda)] = "100000000"; c.tokens[ata(L.addr.lpMint, pda)] = "50000000";
    await serve(page, "on");
    await mockChain(page, c);
    await mockEvmRpc(page, { gasBalanceWei: 10n ** 18n, baseFeeWei: 10n * 10n ** 9n });
    await page.addInitScript(EVM_SCRIPT);
    await page.goto(`/pools/${L.addr.pool}`);
    await connectWallet(page, "evm");
    const panel = page.getByTestId("liquidity-panel");
    await expect(panel).toBeVisible({ timeout: 20_000 });
    await panel.getByTestId("liq-add-input").fill("0.5");
    await expect(panel.getByTestId("add-liquidity-btn")).toBeEnabled({ timeout: 20_000 });
    const sent = () => page.evaluate(() => (window as unknown as { __sentTxs: { to: string; data: string }[] }).__sentTxs);
    await panel.getByTestId("add-liquidity-btn").click();
    await expect.poll(async () => (await sent()).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
    const iface = new ethers.Interface(["function invoke(bytes32 program,(bytes32,bool,bool)[] accounts,bytes data)"]);
    const decode = (tx: { to: string; data: string }) => {
      expect(tx.to.toLowerCase()).toBe("0xff00000000000000000000000000000000000008");
      const [prog, accounts, data] = iface.decodeFunctionData("invoke", tx.data) as unknown as [string, [string, boolean, boolean][], string];
      const key = (h: string) => new PublicKey(Buffer.from(h.slice(2), "hex")).toBase58();
      return { prog: key(prog), keys: accounts.map((a) => key(a[0])), signers: accounts.map((a) => a[1]), tag: Number(data.slice(2, 4)) };
    };
    const dep = decode((await sent())[0]);
    expect(dep.prog).toBe(program);
    expect(dep.keys[0]).toBe(L.addr.pool);
    expect(dep.keys[2]).toBe(pda); // the user's external_auth PDA is the authority
    expect(dep.signers[2]).toBe(true);
    expect(dep.keys[7]).toBe(L.addr.lpMint);
    expect(dep.tag).toBe(2);
    await panel.getByTestId("liq-tab-remove").click();
    await expect(panel.getByTestId("lp-balance")).toContainText("50", { timeout: 20_000 });
    await panel.getByTestId("chip-50").click();
    await panel.getByTestId("remove-liquidity-btn").click();
    await expect.poll(async () => (await sent()).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
    const wd = decode((await sent())[1]);
    expect(wd.keys[0]).toBe(L.addr.pool);
    expect(wd.tag).toBe(3);
  });
});

test.describe("open pools: Positions", () => {
  test.setTimeout(120_000);

  test("the wallet's LP in an open pool is listed with its share, the tokens it holds, and Remove; found through ONE token-account read and the bounded lookup", async ({ page }) => {
    const c = newChain();
    c.heldLp = [{ mint: L.addr.lpMint, amount: "100000000" }, { mint: pk(88), amount: "5" }];
    c.accounts.set(pk(88), acctJson(mintAcct(1n, 9), CLASSIC)); // a mint of another kind (9 decimals): not LP-shaped, never asked of the server
    const { seen } = await solWallet(page, c, "on", "/positions", { lp: [L] });
    const card = page.locator(".poscard").filter({ hasText: "OPN" });
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card.getByTestId("pos-open-marker")).toHaveText("Open pool");
    await expect(card.getByTestId("pos-lp")).toHaveText(/100/);
    await expect(card.getByTestId("pos-holds")).toContainText("SOL");
    await expect(card.getByTestId("pos-holds")).toContainText("OPN");
    await expect(card.getByTestId("pos-remove")).toHaveAttribute("href", `/pools/${L.addr.pool}?tab=remove`);
    await expect(card.getByTestId("pos-manage")).toHaveAttribute("href", `/pools/${L.addr.pool}`);
    // the wallet's token accounts were read once, and the server asked about the LP-shaped mint only
    expect(c.reads.filter((m) => m === "getTokenAccountsByOwner").length).toBe(1);
    const lpAsks = seen.pools.filter((s) => s.includes("lp="));
    expect(lpAsks.length).toBeGreaterThanOrEqual(1);
    for (const s of lpAsks) {
      const mints = (new URLSearchParams(s).get("lp") ?? "").split(",");
      expect(mints.length).toBeLessThanOrEqual(20);
      expect(mints).toContain(L.addr.lpMint);
      expect(mints).not.toContain(pk(88));
    }
    await look(page, "positions-open");
    await card.getByTestId("pos-remove").click();
    await expect(page).toHaveURL(new RegExp(`/pools/${L.addr.pool}\\?tab=remove`));
    await expect(page.getByTestId("liq-tab-remove")).toHaveAttribute("aria-selected", "true", { timeout: 20_000 });
  });

  test("the switch off: no open position, and the lookup is never asked", async ({ page }) => {
    const c = newChain();
    c.heldLp = [{ mint: L.addr.lpMint, amount: "100000000" }];
    const { seen } = await solWallet(page, c, "off", "/positions", { lp: [L] });
    await expect(page.locator(".card", { hasText: /No LP positions/ })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("pos-open-marker")).toHaveCount(0);
    expect(seen.pools.filter((s) => s.includes("lp="))).toEqual([]);
    expect(c.reads.filter((m) => m === "getTokenAccountsByOwner")).toEqual([]);
  });
});

// The creator's seed LP: CreatePool mints it into [cp_dest, pool], a token account owned by the creator (the wallet, or the EVM user's PDA). Remove, the balance and Positions
// count it by ONE rule (the LP ATA + that account when this wallet owns it), and a 100% Remove burns from both.
test.describe("open pools: the creator's seed LP", () => {
  test.setTimeout(120_000);
  const SEED_RAW = 999_999_000n, ATA_RAW = 1_000_000n, SEED_BOTH = 998_999_000n; // the whole seed in the creation account; or 998.999 there plus 1 LP in the ATA (999.999 together)
  const seedAcct = (p: Pool, owner: string, amount = SEED_RAW) => acctJson(tokenAcct(p.addr.lpMint, owner, amount), CLASSIC);
  const w = (ix: { instructionData: Uint8Array }) => Buffer.from(ix.instructionData).readBigUInt64LE(1);

  test("Solana: the seed LP shows in the Remove balance, and 100% with a seed only burns from the creation account in ONE withdraw", async ({ page }) => {
    const c = newChain();
    await solWallet(page, c, "on", `/pools/${U.addr.pool}`, { prep: (o) => { c.accounts.set(U.addr.destination, seedAcct(U, o)); } });
    const panel = page.getByTestId("liquidity-panel");
    await expect(panel).toBeVisible({ timeout: 20_000 });
    await panel.getByTestId("liq-tab-remove").click();
    await expect(panel.getByTestId("lp-balance")).toContainText("999.999", { timeout: 20_000 });
    await expect(panel.getByTestId("liq-no-lp")).toHaveCount(0);
    await panel.getByTestId("chip-100").click();
    await expect(panel.getByTestId("liq-receive-min")).toBeVisible();
    await look(page, "seed-remove-seed-only");
    await panel.getByTestId("remove-liquidity-btn").click();
    await expect.poll(() => c.sent.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
    expect(c.sent.length).toBe(1);
    const { progs, msg, keysOf } = decodeTx(c.sent[0]);
    expect(progs).toEqual([ATA_PROGRAM, ATA_PROGRAM, program, CLASSIC]); // payout accounts, ONE withdraw, wSOL closed
    expect(keysOf(2)[0]).toBe(U.addr.pool);
    expect(keysOf(2)[4]).toBe(U.addr.destination); // the LP is burned from the creation account
    expect(w(msg.instructionPayloads[2])).toBe(SEED_RAW);
  });

  test("Solana: LP in the ATA and in the creation account counts as one balance; 100% is ONE transaction with two withdraws, the sources in order, the minimums split by LP share", async ({ page }) => {
    const c = newChain();
    let wallet = "";
    await solWallet(page, c, "on", `/pools/${U.addr.pool}`, { prep: (o) => { wallet = o; c.accounts.set(U.addr.destination, seedAcct(U, o, SEED_BOTH)); c.tokens[ata(U.addr.lpMint, o)] = ATA_RAW.toString(); } });
    const panel = page.getByTestId("liquidity-panel");
    await expect(panel).toBeVisible({ timeout: 20_000 });
    await panel.getByTestId("liq-tab-remove").click();
    await expect(panel.getByTestId("lp-balance")).toContainText("999.999", { timeout: 20_000 }); // 1 + 998.999
    await panel.getByTestId("chip-100").click();
    await look(page, "seed-remove-both");
    await panel.getByTestId("remove-liquidity-btn").click();
    await expect.poll(() => c.sent.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
    expect(c.sent.length).toBe(1); // the Solana lane: one transaction
    const { progs, msg, keysOf } = decodeTx(c.sent[0]);
    expect(progs).toEqual([ATA_PROGRAM, ATA_PROGRAM, program, program, CLASSIC]);
    expect([keysOf(2)[4], keysOf(3)[4]]).toEqual([ata(U.addr.lpMint, wallet), U.addr.destination]); // the ATA first, then the creation account
    expect([w(msg.instructionPayloads[2]), w(msg.instructionPayloads[3])]).toEqual([ATA_RAW, SEED_BOTH]);
    // the minimums are for each slice's own LP and together the screen's minimum for the whole amount
    const mins = (i: number) => [Buffer.from(msg.instructionPayloads[i].instructionData).readBigUInt64LE(9), Buffer.from(msg.instructionPayloads[i].instructionData).readBigUInt64LE(17)];
    const lpS = 1_000_001_000n, total = ATA_RAW + SEED_BOTH;
    const minTotal = [(total * 20_000_000_000n / lpS) * 99n / 100n, (total * 40_000_000n / lpS) * 99n / 100n];
    const [m0, m1] = [mins(2), mins(3)];
    expect(m0[0] + m1[0]).toBe(minTotal[0]);
    expect(m0[1] + m1[1]).toBe(minTotal[1]);
    expect(m0[0]).toBe((minTotal[0] * ATA_RAW) / total);
  });

  test("Solana: a creation account owned by someone else is not counted (only the ATA is)", async ({ page }) => {
    const c = newChain();
    await solWallet(page, c, "on", `/pools/${U.addr.pool}`, { prep: (o) => { c.accounts.set(U.addr.destination, seedAcct(U, pk(77))); c.tokens[ata(U.addr.lpMint, o)] = ATA_RAW.toString(); } });
    const panel = page.getByTestId("liquidity-panel");
    await expect(panel).toBeVisible({ timeout: 20_000 });
    await panel.getByTestId("liq-tab-remove").click();
    await expect(panel.getByTestId("lp-balance")).toHaveText(/Balance 1 LP/, { timeout: 20_000 });
  });

  test("EVM: 100% with LP in the PDA's ATA and in its creation account is two sends through the CPI precompile (Step 1 of 2, Step 2 of 2), each with its own source", async ({ page }) => {
    const c = newChain();
    const pda = evmPdaFor(EVM_ADDR, chainCfg!.romeEvmProgramId).toBase58();
    c.tokens[ata(SOL, pda)] = "10000000000"; c.tokens[ata(L.mintB, pda)] = "100000000"; c.tokens[ata(L.addr.lpMint, pda)] = ATA_RAW.toString();
    c.accounts.set(L.addr.destination, seedAcct(L, pda, SEED_BOTH));
    await serve(page, "on");
    await mockChain(page, c);
    await mockEvmRpc(page, { gasBalanceWei: 10n ** 18n, baseFeeWei: 10n * 10n ** 9n });
    await page.addInitScript(EVM_SCRIPT);
    await page.goto(`/pools/${L.addr.pool}`);
    await connectWallet(page, "evm");
    const panel = page.getByTestId("liquidity-panel");
    await expect(panel).toBeVisible({ timeout: 20_000 });
    await panel.getByTestId("liq-tab-remove").click();
    await expect(panel.getByTestId("lp-balance")).toContainText("999.999", { timeout: 20_000 });
    await panel.getByTestId("chip-100").click();
    await expect(panel.getByTestId("liq-flow")).toContainText("Step 1 of 2", { timeout: 20_000 });
    await expect(panel.getByTestId("liq-flow")).toContainText("Step 2 of 2");
    await expect(panel.getByTestId("liq-flow")).toContainText("two confirmations");
    await expect(panel.getByTestId("liq-flow")).toContainText("If step 2 fails, step 1 still stands");
    await look(page, "seed-remove-evm");
    const sent = () => page.evaluate(() => (window as unknown as { __sentTxs: { to: string; data: string }[] }).__sentTxs);
    await panel.getByTestId("remove-liquidity-btn").click();
    await expect.poll(async () => (await sent()).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
    expect((await sent()).length).toBe(2);
    const iface = new ethers.Interface(["function invoke(bytes32 program,(bytes32,bool,bool)[] accounts,bytes data)"]);
    const key = (h: string) => new PublicKey(Buffer.from(h.slice(2), "hex")).toBase58();
    const decode = (tx: { to: string; data: string }) => {
      expect(tx.to.toLowerCase()).toBe("0xff00000000000000000000000000000000000008");
      const [prog, accounts, data] = iface.decodeFunctionData("invoke", tx.data) as unknown as [string, [string, boolean, boolean][], string];
      return { prog: key(prog), keys: accounts.map((a) => key(a[0])), tag: Number(data.slice(2, 4)), lp: Buffer.from(data.slice(2), "hex").readBigUInt64LE(1) };
    };
    const [a, b] = (await sent()).map(decode);
    expect([a.prog, b.prog]).toEqual([program, program]);
    expect([a.tag, b.tag]).toEqual([3, 3]);
    expect([a.keys[2], b.keys[2]]).toEqual([pda, pda]); // the user's PDA signs both
    expect([a.keys[4], b.keys[4]]).toEqual([ata(L.addr.lpMint, pda), L.addr.destination]);
    expect([a.lp, b.lp]).toEqual([ATA_RAW, SEED_BOTH]);
  });

  test("EVM: the check before the first prompt estimates EVERY withdrawal send (2 for two LP accounts), not only the first: 2 estimates for the check + 1 for each send", async ({ page }) => {
    const c = newChain();
    const pda = evmPdaFor(EVM_ADDR, chainCfg!.romeEvmProgramId).toBase58();
    c.tokens[ata(SOL, pda)] = "10000000000"; c.tokens[ata(L.mintB, pda)] = "100000000"; c.tokens[ata(L.addr.lpMint, pda)] = ATA_RAW.toString();
    c.accounts.set(L.addr.destination, seedAcct(L, pda, SEED_BOTH));
    await serve(page, "on");
    await mockChain(page, c);
    await mockEvmRpc(page, { gasBalanceWei: 10n ** 18n, baseFeeWei: 10n * 10n ** 9n });
    const estimates: string[] = [];
    await page.route((u) => u.hostname.endsWith("romeprotocol.xyz"), (route) => { // sees the call, then lets the mock above answer it
      const b = route.request().method() === "POST" ? (route.request().postDataJSON() as { method?: string; params?: { data?: string }[] } | null) : null;
      if (b?.method === "eth_estimateGas") estimates.push(String(b.params?.[0]?.data));
      return route.fallback();
    });
    await page.addInitScript(EVM_SCRIPT);
    await page.goto(`/pools/${L.addr.pool}`);
    await connectWallet(page, "evm");
    const panel = page.getByTestId("liquidity-panel");
    await panel.getByTestId("liq-tab-remove").click();
    await expect(panel.getByTestId("lp-balance")).toContainText("999.999", { timeout: 20_000 });
    await panel.getByTestId("chip-100").click();
    await panel.getByTestId("remove-liquidity-btn").click();
    await expect.poll(async () => (await page.evaluate(() => (window as unknown as { __sentTxs: unknown[] }).__sentTxs.length)), { timeout: 30_000 }).toBe(2);
    expect(estimates.length).toBe(4);
    expect(new Set(estimates).size).toBe(2); // one per withdrawal (its own source account), each estimated twice
  });

  test("EVM: the step strip follows the read the send uses: LP that landed in the ATA after the strip was planned makes it ONE withdrawal, so the strip says one and one send is made", async ({ page }) => {
    const c = newChain();
    const pda = evmPdaFor(EVM_ADDR, chainCfg!.romeEvmProgramId).toBase58();
    c.tokens[ata(SOL, pda)] = "10000000000"; c.tokens[ata(L.mintB, pda)] = "100000000"; c.tokens[ata(L.addr.lpMint, pda)] = ATA_RAW.toString();
    c.accounts.set(L.addr.destination, seedAcct(L, pda, SEED_BOTH));
    await serve(page, "on");
    await mockChain(page, c);
    await mockEvmRpc(page, { gasBalanceWei: 10n ** 18n, baseFeeWei: 10n * 10n ** 9n });
    await page.addInitScript(EVM_SCRIPT);
    await page.goto(`/pools/${L.addr.pool}`);
    await connectWallet(page, "evm");
    const panel = page.getByTestId("liquidity-panel");
    await panel.getByTestId("liq-tab-remove").click();
    await expect(panel.getByTestId("lp-balance")).toContainText("999.999", { timeout: 20_000 });
    await panel.getByTestId("liq-remove-input").fill("500"); // 1 LP in the ATA + 499 from the creation account: two withdrawals
    await expect(panel.getByTestId("liq-flow")).toContainText("Step 1 of 2", { timeout: 20_000 });
    c.tokens[ata(L.addr.lpMint, pda)] = "600000000"; // 600 LP reach the ATA before the click: the read at send time needs ONE withdrawal
    await panel.getByTestId("remove-liquidity-btn").click();
    await expect(panel.getByTestId("liq-flow")).toContainText("Received about", { timeout: 30_000 });
    expect(await page.evaluate(() => (window as unknown as { __sentTxs: unknown[] }).__sentTxs.length)).toBe(1);
    await expect(panel.getByTestId("liq-flow")).not.toContainText("Step 1 of 2");
    await expect(panel.getByTestId("liq-flow")).not.toContainText("Step 2 of 2");
  });

  test("EVM: step 1 still unconfirmed when the wait ends: the strip says step 2 was not sent, and nothing more is sent", async ({ page }) => {
    await page.clock.install(); // jump past the confirmation wait instead of sitting through it
    const c = newChain();
    const pda = evmPdaFor(EVM_ADDR, chainCfg!.romeEvmProgramId).toBase58();
    c.tokens[ata(SOL, pda)] = "10000000000"; c.tokens[ata(L.mintB, pda)] = "100000000"; c.tokens[ata(L.addr.lpMint, pda)] = ATA_RAW.toString();
    c.accounts.set(L.addr.destination, seedAcct(L, pda, SEED_BOTH));
    await serve(page, "on");
    await mockChain(page, c);
    await mockEvmRpc(page, { gasBalanceWei: 10n ** 18n, baseFeeWei: 10n * 10n ** 9n, receipt: "none" }); // the chain never shows a receipt
    await page.addInitScript(EVM_SCRIPT);
    await page.goto(`/pools/${L.addr.pool}`);
    await connectWallet(page, "evm");
    const panel = page.getByTestId("liquidity-panel");
    await panel.getByTestId("liq-tab-remove").click();
    await expect(panel.getByTestId("lp-balance")).toContainText("999.999", { timeout: 20_000 });
    await panel.getByTestId("chip-100").click();
    await panel.getByTestId("remove-liquidity-btn").click();
    await expect(async () => {
      await page.clock.fastForward(61_000);
      await expect(panel.getByTestId("liq-flow")).toContainText("Step 1 is still confirming. Step 2 was not sent; Remove again once it lands.", { timeout: 500 });
    }).toPass({ timeout: 30_000 });
    const sent = await page.evaluate(() => (window as unknown as { __sentTxs: unknown[] }).__sentTxs.length);
    expect(sent).toBe(1);
  });

  test("EVM: an account-setup send that never gets a receipt keeps the setup text (not the step 1 text): no withdrawal was sent", async ({ page }) => {
    await page.clock.install();
    const c = newChain();
    const pda = evmPdaFor(EVM_ADDR, chainCfg!.romeEvmProgramId).toBase58();
    c.tokens[ata(SOL, pda)] = "10000000000"; c.tokens[ata(L.addr.lpMint, pda)] = ATA_RAW.toString(); // the payout account for the other token does not exist yet: a setup send comes first
    c.accounts.set(L.addr.destination, seedAcct(L, pda, SEED_BOTH));
    await serve(page, "on");
    await mockChain(page, c);
    await mockEvmRpc(page, { gasBalanceWei: 10n ** 18n, baseFeeWei: 10n * 10n ** 9n, receipt: "none" }); // the setup never shows a receipt
    await page.addInitScript(EVM_SCRIPT);
    await page.goto(`/pools/${L.addr.pool}`);
    await connectWallet(page, "evm");
    const panel = page.getByTestId("liquidity-panel");
    await panel.getByTestId("liq-tab-remove").click();
    await expect(panel.getByTestId("lp-balance")).toContainText("999.999", { timeout: 20_000 });
    await panel.getByTestId("chip-100").click();
    await expect(panel.getByTestId("liq-flow")).toContainText("Step 1 of 2", { timeout: 20_000 }); // two withdrawals are planned, after the setup
    await panel.getByTestId("remove-liquidity-btn").click();
    await expect(async () => {
      await page.clock.fastForward(61_000);
      await expect(panel.getByTestId("liq-flow")).toContainText("Account setup is still confirming. Your main transaction was not sent yet.", { timeout: 500 });
    }).toPass({ timeout: 30_000 });
    await expect(panel.getByTestId("liq-flow")).not.toContainText("Step 1 is still confirming");
    const sent = await page.evaluate(() => (window as unknown as { __sentTxs: unknown[] }).__sentTxs.length);
    expect(sent).toBe(1); // the setup only
  });

  test("EVM: step 2 cancelled in the wallet after step 1 landed: the strip says step 1 went through and the rest of the LP is still there", async ({ page }) => {
    const c = newChain();
    const pda = evmPdaFor(EVM_ADDR, chainCfg!.romeEvmProgramId).toBase58();
    c.tokens[ata(SOL, pda)] = "10000000000"; c.tokens[ata(L.mintB, pda)] = "100000000"; c.tokens[ata(L.addr.lpMint, pda)] = ATA_RAW.toString();
    c.accounts.set(L.addr.destination, seedAcct(L, pda, SEED_BOTH));
    await serve(page, "on");
    await mockChain(page, c);
    await mockEvmRpc(page, { gasBalanceWei: 10n ** 18n, baseFeeWei: 10n * 10n ** 9n });
    // the wallet signs the first send and the person cancels the second
    await page.addInitScript(EVM_SCRIPT.replace("if (method === 'eth_sendTransaction') {", "if (method === 'eth_sendTransaction' && window.__sentTxs.length >= 1) { const e = new Error('User rejected the request.'); e.code = 4001; throw e; } if (method === 'eth_sendTransaction') {"));
    await page.goto(`/pools/${L.addr.pool}`);
    await connectWallet(page, "evm");
    const panel = page.getByTestId("liquidity-panel");
    await panel.getByTestId("liq-tab-remove").click();
    await expect(panel.getByTestId("lp-balance")).toContainText("999.999", { timeout: 20_000 });
    await panel.getByTestId("chip-100").click();
    await panel.getByTestId("remove-liquidity-btn").click();
    await expect(panel.getByTestId("liq-flow")).toContainText("Step 1 of 2 went through. Step 2 was cancelled in your wallet.", { timeout: 30_000 });
    await expect(panel.getByTestId("liq-flow")).toContainText("Remove again to finish");
  });

  test("Solana: the LP ATA and the creation account are read together in ONE getMultipleAccounts at confirmed (one snapshot), for the balance and again before the send; the ATA is never read on its own", async ({ page }) => {
    const c = newChain();
    let wallet = "";
    await solWallet(page, c, "on", `/pools/${U.addr.pool}`, { prep: (o) => { wallet = o; c.accounts.set(U.addr.destination, seedAcct(U, o, SEED_BOTH)); c.tokens[ata(U.addr.lpMint, o)] = ATA_RAW.toString(); } });
    const panel = page.getByTestId("liquidity-panel");
    await expect(panel).toBeVisible({ timeout: 20_000 });
    await panel.getByTestId("liq-tab-remove").click();
    await expect(panel.getByTestId("lp-balance")).toContainText("999.999", { timeout: 20_000 });
    const lpAta = ata(U.addr.lpMint, wallet);
    const before = c.multi.filter((m) => m.keys.includes(U.addr.destination)).length;
    await panel.getByTestId("chip-100").click();
    await panel.getByTestId("remove-liquidity-btn").click();
    await expect.poll(() => c.sent.length, { timeout: 30_000 }).toBe(1);
    const pairs = c.multi.filter((m) => m.keys.includes(U.addr.destination));
    expect(before).toBeGreaterThan(0);
    expect(pairs.length).toBeGreaterThan(before); // the read right before the send
    for (const m of pairs) { expect(m.keys).toEqual([lpAta, U.addr.destination]); expect(m.commitment).toBe("confirmed"); }
    expect(c.balanceKeys).not.toContain(lpAta);
  });

  test("Solana: 1 raw LP sent to the creator's ATA does not block Remove 100%: the balance and the chip are what can be withdrawn, and Remove sends ONE withdraw of the seed from the creation account", async ({ page }) => {
    const c = newChain();
    await solWallet(page, c, "on", `/pools/${U.addr.pool}`, { prep: (o) => { c.accounts.set(U.addr.destination, seedAcct(U, o)); c.tokens[ata(U.addr.lpMint, o)] = "1"; } });
    const panel = page.getByTestId("liquidity-panel");
    await expect(panel).toBeVisible({ timeout: 20_000 });
    await panel.getByTestId("liq-tab-remove").click();
    await expect(panel.getByTestId("lp-balance")).toHaveText("Balance 999.999 LP", { timeout: 20_000 }); // the 1 raw that cannot be withdrawn is not in it
    await panel.getByTestId("chip-100").click();
    await expect(panel.getByTestId("liq-remove-input")).toHaveValue("999.999");
    await expect(panel.getByTestId("liq-dust")).toHaveCount(0);
    await expect(panel.getByTestId("remove-liquidity-btn")).toBeEnabled();
    await panel.getByTestId("remove-liquidity-btn").click();
    await expect.poll(() => c.sent.length, { timeout: 30_000 }).toBe(1);
    const { progs, msg, keysOf } = decodeTx(c.sent[0]);
    expect(progs).toEqual([ATA_PROGRAM, ATA_PROGRAM, program, CLASSIC]); // ONE withdraw
    expect(keysOf(2)[4]).toBe(U.addr.destination);
    expect(w(msg.instructionPayloads[2])).toBe(SEED_RAW);
  });

  test("Solana: the mirror: 1 raw LP left in the creation account, the LP in the ATA: 100% is ONE withdraw of the ATA's LP", async ({ page }) => {
    const c = newChain();
    await solWallet(page, c, "on", `/pools/${U.addr.pool}`, { prep: (o) => { c.accounts.set(U.addr.destination, seedAcct(U, o, 1n)); c.tokens[ata(U.addr.lpMint, o)] = ATA_RAW.toString(); } });
    const panel = page.getByTestId("liquidity-panel");
    await expect(panel).toBeVisible({ timeout: 20_000 });
    await panel.getByTestId("liq-tab-remove").click();
    await expect(panel.getByTestId("lp-balance")).toHaveText("Balance 1 LP", { timeout: 20_000 });
    await panel.getByTestId("chip-100").click();
    await expect(panel.getByTestId("liq-remove-input")).toHaveValue("1");
    await expect(panel.getByTestId("liq-dust")).toHaveCount(0);
    await expect(panel.getByTestId("remove-liquidity-btn")).toBeEnabled();
    await panel.getByTestId("remove-liquidity-btn").click();
    await expect.poll(() => c.sent.length, { timeout: 30_000 }).toBe(1);
    const { progs, msg, keysOf } = decodeTx(c.sent[0]);
    expect(progs).toEqual([ATA_PROGRAM, ATA_PROGRAM, program, CLASSIC]);
    expect(keysOf(2)[4]).toBe(ata(U.addr.lpMint, keysOf(2)[2]));
    expect(w(msg.instructionPayloads[2])).toBe(ATA_RAW);
  });

  test("Solana: only dust held (1 raw LP, nothing else): the whole holding shows and Remove is refused with the fact", async ({ page }) => {
    const c = newChain();
    await solWallet(page, c, "on", `/pools/${U.addr.pool}`, { prep: (o) => { c.tokens[ata(U.addr.lpMint, o)] = "1"; } });
    const panel = page.getByTestId("liquidity-panel");
    await expect(panel).toBeVisible({ timeout: 20_000 });
    await panel.getByTestId("liq-tab-remove").click();
    await expect(panel.getByTestId("lp-balance")).toContainText("0.000001", { timeout: 20_000 });
    await panel.getByTestId("chip-100").click();
    await expect(panel.getByTestId("liq-dust")).toHaveText("Too little LP to withdraw: pays 0 BAZ");
    await expect(panel.getByTestId("remove-liquidity-btn")).toBeDisabled();
  });

  for (const [name, ataRaw, seedRaw] of [["1 raw LP in the PDA's ATA, the seed in the creation account", 1n, SEED_RAW], ["the seed withdrawn, 1 raw LP left in the creation account, the LP in the PDA's ATA", ATA_RAW, 1n]] as const) {
    test(`EVM: ${name}: Remove 100% is ONE step, one send from the account that can be withdrawn from`, async ({ page }) => {
      const c = newChain();
      const pda = evmPdaFor(EVM_ADDR, chainCfg!.romeEvmProgramId).toBase58();
      c.tokens[ata(SOL, pda)] = "10000000000"; c.tokens[ata(L.mintB, pda)] = "100000000"; c.tokens[ata(L.addr.lpMint, pda)] = ataRaw.toString();
      c.accounts.set(L.addr.destination, seedAcct(L, pda, seedRaw));
      await serve(page, "on");
      await mockChain(page, c);
      await mockEvmRpc(page, { gasBalanceWei: 10n ** 18n, baseFeeWei: 10n * 10n ** 9n });
      await page.addInitScript(EVM_SCRIPT);
      await page.goto(`/pools/${L.addr.pool}`);
      await connectWallet(page, "evm");
      const panel = page.getByTestId("liquidity-panel");
      await expect(panel).toBeVisible({ timeout: 20_000 });
      await panel.getByTestId("liq-tab-remove").click();
      const kept = ataRaw === 1n ? seedRaw : ataRaw;
      await expect(panel.getByTestId("lp-balance")).toHaveText(kept === SEED_RAW ? "Balance 999.999 LP" : "Balance 1 LP", { timeout: 20_000 });
      await panel.getByTestId("chip-100").click();
      await expect(panel.getByTestId("liq-dust")).toHaveCount(0);
      await expect(panel.getByTestId("remove-liquidity-btn")).toBeEnabled();
      await expect(panel.getByTestId("liq-flow")).not.toContainText("Step 1 of 2");
      await panel.getByTestId("remove-liquidity-btn").click();
      await expect(panel.getByTestId("liq-flow")).toContainText("Received about", { timeout: 30_000 });
      const sentTxs = await page.evaluate(() => (window as unknown as { __sentTxs: { to: string; data: string }[] }).__sentTxs);
      expect(sentTxs.length).toBe(1);
      const iface = new ethers.Interface(["function invoke(bytes32 program,(bytes32,bool,bool)[] accounts,bytes data)"]);
      const [, accounts, data] = iface.decodeFunctionData("invoke", sentTxs[0].data) as unknown as [string, [string, boolean, boolean][], string];
      const key = (h: string) => new PublicKey(Buffer.from(h.slice(2), "hex")).toBase58();
      expect(key(accounts[4][0])).toBe(ataRaw === 1n ? L.addr.destination : ata(L.addr.lpMint, pda));
      expect(Buffer.from(data.slice(2), "hex").readBigUInt64LE(1)).toBe(kept);
    });
  }

  test("Positions and Remove agree: the LP in the ATA and the creation account is one figure on both; a stray LP account counts in neither", async ({ page }) => {
    const c = newChain();
    c.heldLp = [{ mint: L.addr.lpMint, amount: ATA_RAW.toString() }, { mint: L.addr.lpMint, amount: SEED_BOTH.toString(), address: L.addr.destination }, { mint: L.addr.lpMint, amount: "5555", address: pk(7) }];
    await solWallet(page, c, "on", "/positions", { lp: [L], prep: (o) => { c.accounts.set(L.addr.destination, seedAcct(L, o, SEED_BOTH)); c.tokens[ata(L.addr.lpMint, o)] = ATA_RAW.toString(); } });
    const card = page.locator(".poscard").filter({ hasText: "OPN" });
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card.getByTestId("pos-lp")).toHaveText("999.999");
    const onPositions = (await card.getByTestId("pos-lp").innerText()).replace(/[^\d.,]/g, "");
    await look(page, "seed-positions");
    await card.getByTestId("pos-remove").click();
    await expect(page.getByTestId("liq-tab-remove")).toHaveAttribute("aria-selected", "true", { timeout: 20_000 });
    await expect(page.getByTestId("lp-balance")).toContainText(onPositions, { timeout: 20_000 });
  });
});

test.describe("create-clmm and the chips", () => {
  test.setTimeout(90_000);

  test("create-clmm off: Create pool opens the simple form, and no Concentrated choice is anywhere", async ({ page }) => {
    const c = newChain();
    await solWallet(page, c, "on", "/pools", { clmm: "off" });
    await page.getByTestId("create-pool-toggle").click();
    await expect(page.getByTestId("create-pool-panel")).toBeVisible();
    await expect(page.getByTestId("choose-concentrated")).toHaveCount(0);
    await expect(page.getByTestId("create-pool-chooser")).toHaveCount(0);
    await expect(page.getByTestId("create-clmm-panel")).toHaveCount(0);
    await look(page, "create-simple-only");
    // Back closes Create pool (there is no chooser to go back to)
    await page.getByTestId("simple-create-back").click();
    await expect(page.getByTestId("create-pool-panel")).toHaveCount(0);
  });

  test("create-clmm on: the chooser offers both types, and Concentrated opens its form", async ({ page }) => {
    const c = newChain();
    await solWallet(page, c, "on", "/pools", { clmm: "on" });
    await page.getByTestId("create-pool-toggle").click();
    await expect(page.getByTestId("create-pool-chooser")).toBeVisible();
    await expect(page.getByTestId("choose-simple")).toBeVisible();
    await page.getByTestId("choose-concentrated").click();
    await expect(page.getByTestId("create-clmm-panel")).toBeVisible();
  });

  for (const clmm of ["off", "on"] as const) {
    test(`create-clmm ${clmm}: a find of a concentrated pool that does not exist ${clmm === "on" ? "offers" : "does not offer"} Create one`, async ({ page }) => {
      const c = newChain();
      await solWallet(page, c, "on", "/pools", { clmm });
      await page.getByTestId("find-pool-toggle").click();
      await page.getByTestId("find-type-clmm").click();
      await pickToken(page, "find-token-a", "USDC");
      await pickToken(page, "find-token-b", "SOL");
      await page.getByTestId("find-tier-1.00%").click();
      await page.getByTestId("find-pool-btn").click();
      await expect(page.getByTestId("find-pool-status")).toContainText("No concentrated 1.00% pool for this pair yet.");
      await expect(page.getByTestId("find-create-link")).toHaveCount(clmm === "on" ? 1 : 0);
    });
  }

  test("a pool of two unverified tokens has ONE Unverified chip, whose tooltip names both; Look-alike stays its own chip", async ({ page }) => {
    const c = newChain();
    await solWallet(page, c, "on", "/pools?all=1");
    const two = page.getByTestId("unlisted-row").filter({ hasText: "BAZ / QUX" });
    await expect(two).toBeVisible({ timeout: 20_000 });
    await expect(two.getByTestId("row-tag-unverified")).toHaveCount(1);
    await expect(two.getByTestId("row-tag-unverified")).toHaveText("Unverified");
    await two.getByTestId("row-tag-unverified").hover();
    await expect(page.getByTestId("tooltip")).toHaveText("BAZ and QUX are unverified");
    await look(page, "pools-one-unverified-chip");
    const baz = page.getByTestId("unlisted-row").filter({ hasText: "BAZ / SOL" });
    await expect(baz.getByTestId("row-tag-unverified")).toHaveCount(1);
    await baz.getByTestId("row-tag-unverified").hover();
    await expect(page.getByTestId("tooltip")).toHaveText("BAZ is unverified");
    expect(short(BAZ).length).toBe(9);
    void authorityOf30; void lpMintOf;
  });
});
