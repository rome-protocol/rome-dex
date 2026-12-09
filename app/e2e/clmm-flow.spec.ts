/**
 * clmm-flow.spec.ts — the CLMM provide-a-range panel (Solana lane, ⑤b).
 *
 * Headless scope (mirrors swap.spec's Solana boundary): a real Solana-lane
 * submit needs a real signature, so we prove the parts that don't — the
 * no-wallet gate, the deposit preview computed from the LIVE pool, band
 * validation, and the rejected-sign → "nothing moved" tracker path. The
 * happy-path open is covered by a real-wallet pass.
 *
 * The pool reads hit the live pool (as /clmm's render smoke already does); the
 * fresh wallet's position PDA doesn't exist, so "no positions" is truthful.
 */
import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { collectErrors, connectWallet, mockEvmRpc, lookShot } from "./helpers";
import { PublicKey, Keypair, SystemProgram } from "@solana/web3.js";
import { getTransactionDecoder, getCompiledTransactionMessageDecoder } from "@solana/kit";
import { injectSolWallet } from "./testWallets";
import fs from "node:fs";
import path from "node:path";
import { getAssociatedTokenAddressSync, NATIVE_MINT, TOKEN_PROGRAM_ID } from "@solana/spl-token";

const PK = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";

// The open button gates on the wallet's REAL balances of the pool's two tokens
// (a truthful "top up first" instead of an on-chain Custom(1)). These specs
// model "a user who holds both tokens": answer getTokenAccountBalance with a
// big amount, let every other Solana read stay live.
async function mockTokenBalances(page: Page) {
  await mockEvmRpc(page);
  await page.route((url) => url.pathname === "/rpc", async (route) => {
    const body = route.request().postDataJSON() as { method?: string; id?: number } | null;
    if (body?.method === "getTokenAccountBalance") {
      return route.fulfill({ json: { jsonrpc: "2.0", id: body.id ?? 1, result: { context: { slot: 1 }, value: { amount: "1000000000000", decimals: 6, uiAmount: 1_000_000, uiAmountString: "1000000" } } } });
    }
    return route.fallback();
  });
}

// Answers the wallet's holdings: plain SOL, and the token accounts (all "big", or none: the account does not exist).
async function mockHoldings(page: Page, h: { plainLamports: number; tokens: "big" | "none" | "usdc-only" }) {
  await mockEvmRpc(page);
  await page.route((url) => url.pathname === "/rpc", async (route) => {
    const body = route.request().postDataJSON() as { method?: string; id?: number; params?: unknown[] } | null;
    const id = body?.id ?? 1;
    if (body?.method === "getBalance") return route.fulfill({ json: { jsonrpc: "2.0", id, result: { context: { slot: 1 }, value: h.plainLamports } } });
    if (body?.method === "getTokenAccountBalance") {
      // the wSOL account is the one whose mint is So111...: tell them apart by asking the SOL side to be missing
      const missing = h.tokens === "none" || (h.tokens === "usdc-only" && String(body?.params?.[0]) === WSOL_ATA());
      if (missing) return route.fulfill({ json: { jsonrpc: "2.0", id, error: { code: -32602, message: "Invalid param: could not find account" } } });
      return route.fulfill({ json: { jsonrpc: "2.0", id, result: { context: { slot: 1 }, value: { amount: "1000000000000", decimals: 6, uiAmount: 1_000_000, uiAmountString: "1000000" } } } });
    }
    return route.fallback();
  });
}
const WSOL_ATA = () => getAssociatedTokenAddressSync(NATIVE_MINT, new PublicKey(PK)).toBase58();

async function connectSolana(page: Page, opts: { rejectSign?: boolean } = {}) {
  await page.addInitScript(({ pk, reject }) => {
    const provider = {
      isPhantom: true,
      publicKey: null as { toString(): string } | null,
      connect: async () => ({ publicKey: { toString: () => pk } }),
      disconnect: async () => {},
      signTransaction: async (tx: unknown) => {
        if (reject) { const e = new Error("User rejected the request."); (e as { code?: number }).code = 4001; throw e; }
        return tx;
      },
    };
    const w = window as unknown as Record<string, unknown>;
    w.phantom = { solana: provider };
    w.solana = provider;
  }, { pk: PK, reject: !!opts.rejectSign });
}

// EVM full-happy-path provider (mirrors flowtracker.spec): signs nothing, every
// sendTransaction resolves a fixed hash + a confirming receipt. Solana reads hit
// the live pool (the fresh EOA's PDA has 0 SOL + no position — truthful).
const MOCK_HASH = "0x" + "cd".repeat(32);
async function connectEvm(page: Page, opts: { reject?: boolean } = {}) {
  await page.addInitScript(({ hash, reject }) => {
    const receipt = { status: "0x1", transactionHash: hash, transactionIndex: "0x0", blockNumber: "0x10", blockHash: "0x" + "22".repeat(32), from: "0x1111222233334444555566667777888899990000", to: "0x" + "33".repeat(20), cumulativeGasUsed: "0x5208", gasUsed: "0x5208", logs: [], logsBloom: "0x" + "00".repeat(256), type: "0x2", effectiveGasPrice: "0x0", contractAddress: null };
    (window as unknown as Record<string, unknown>).ethereum = {
      isMetaMask: true,
      request: async ({ method }: { method: string }) => {
        if (method === "eth_requestAccounts" || method === "eth_accounts") return ["0x1111222233334444555566667777888899990000"];
        if (method === "eth_chainId") return "0x30D4A";
        if (method === "net_version") return "200010";
        if (method === "eth_maxPriorityFeePerGas" || method === "eth_gasPrice") return "0x0";
        if (method === "eth_blockNumber") return "0x10";
        if (method === "eth_estimateGas") return "0x5208";
        if (method === "eth_getTransactionCount") return "0x0";
        if (method === "eth_sendTransaction") { if (reject) { const e = new Error("User rejected the request."); (e as { code?: number }).code = 4001; throw e; } return hash; }
        if (method === "eth_getTransactionByHash") return { hash, blockNumber: "0x10", blockHash: receipt.blockHash, transactionIndex: "0x0", from: receipt.from, to: receipt.to, nonce: "0x0", value: "0x0", gas: "0x5208", input: "0x", type: "0x2", chainId: "0x30D4A", gasPrice: "0x0", maxFeePerGas: "0x0", maxPriorityFeePerGas: "0x0", accessList: [], v: "0x1", r: "0x" + "11".repeat(32), s: "0x" + "12".repeat(32) };
        if (method === "eth_getTransactionReceipt") return receipt;
        return null;
      },
      on: () => {}, removeListener: () => {},
    };
  }, { hash: MOCK_HASH, reject: !!opts.reject });
}

test.describe("CLMM provide-a-range panel", () => {
  test("no wallet → panel asks to connect a wallet (no chain words)", async ({ page }) => {
    await page.goto("/clmm");
    await expect(page.getByTestId("clmm-panel")).toBeVisible();
    await expect(page.getByTestId("clmm-panel")).toContainText(/connect a wallet/i);
    await expect(page.getByTestId("clmm-panel")).not.toContainText(/evm or solana/i);
  });

  test("connected + preset + amount → truthful deposit preview and an enabled Open", async ({ page }) => {
    await connectSolana(page);
    await mockTokenBalances(page);
    await page.goto("/clmm");
    await connectWallet(page, "solana");
    await expect(page.getByTestId("clmm-preset-±5%")).toBeVisible({ timeout: 15_000 });
    // Wait for the live pool to load (preset needs the current price).
    await expect(page.getByTestId("clmm-price")).not.toHaveText("—", { timeout: 20_000 });
    await page.getByTestId("clmm-preset-±5%").click();
    await page.getByTestId("clmm-amount").fill("10");
    // Preview computes both provided tokens from the live pool + chosen band.
    await expect(page.getByTestId("clmm-preview")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("clmm-preview")).toContainText(/SOL/); // pools[0] = the real SOL/USDC pool
    const btn = page.getByTestId("clmm-open-btn");
    await expect(btn).toBeEnabled();
    await expect(btn).toHaveText("Open position");
  });

  test("wallet without the pool's tokens → Open gated with a top-up note, nothing submitted", async ({ page }) => {
    // The wallet holds nothing (answered here: plain SOL 0, no token accounts) — the gate must explain which token is short
    // instead of letting the chain reject with an opaque error (the live break this guards against).
    await mockHoldings(page, { plainLamports: 0, tokens: "none" });
    await connectSolana(page);
    await page.goto("/clmm");
    await connectWallet(page, "solana");
    await expect(page.getByTestId("clmm-price")).not.toHaveText("—", { timeout: 20_000 });
    await page.getByTestId("clmm-preset-±5%").click();
    await page.getByTestId("clmm-amount").fill("10");
    await expect(page.getByTestId("clmm-preview")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("clmm-balance-note")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("clmm-balance-note")).toContainText(/top up/i);
    await expect(page.getByTestId("clmm-balance-note")).toContainText(/Need 10 SOL, you have 0/);
    await expect(page.getByTestId("clmm-open-btn")).toBeDisabled();
    await expect(page.getByTestId("clmm-open-btn")).toContainText(/not enough/i);
  });

  test("min ≥ max → band is rejected and Open is disabled", async ({ page }) => {
    await connectSolana(page);
    await page.goto("/clmm");
    await connectWallet(page, "solana");
    await expect(page.getByTestId("clmm-lower")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("clmm-lower")).not.toHaveValue("", { timeout: 20_000 }); // the pool's price sets the default range; typed values come after it
    await page.getByTestId("clmm-lower").fill("2");
    await page.getByTestId("clmm-upper").fill("1");
    await page.getByTestId("clmm-amount").fill("10");
    await expect(page.getByTestId("clmm-band-invalid")).toBeVisible();
    await expect(page.getByTestId("clmm-open-btn")).toBeDisabled();
  });

  test("rejected signature → the flow says nothing moved, no tx link", async ({ page }) => {
    await connectSolana(page, { rejectSign: true });
    await mockTokenBalances(page);
    await page.goto("/clmm");
    await connectWallet(page, "solana");
    await expect(page.getByTestId("clmm-price")).not.toHaveText("—", { timeout: 20_000 });
    await page.getByTestId("clmm-preset-±5%").click();
    await page.getByTestId("clmm-amount").fill("10");
    await expect(page.getByTestId("clmm-open-btn")).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId("clmm-open-btn").click();
    await expect(page.getByTestId("clmmflow-failed")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("clmm-open-flow")).toContainText(/nothing moved/i);
    await expect(page.getByTestId("clmmflow-tx-link")).toHaveCount(0);
  });

  test("fresh wallet → no positions yet", async ({ page }) => {
    await connectSolana(page);
    await page.goto("/clmm");
    await connectWallet(page, "solana");
    await expect(page.getByTestId("clmm-no-positions")).toBeVisible({ timeout: 15_000 });
  });

  // ⑤c: the EVM lane now provides a range too (no more "coming next" note).
  test("EVM lane → range picker (not a 'coming next' note)", async ({ page }) => {
    await connectEvm(page);
    await page.goto("/clmm");
    await connectWallet(page, "evm");
    await expect(page.getByTestId("clmm-price")).not.toHaveText("—", { timeout: 20_000 });
    await expect(page.getByTestId("clmm-preset-±5%")).toBeVisible();
    await expect(page.getByTestId("clmm-panel")).not.toContainText(/coming next/i);
  });

  test("EVM lane → driving Open tracks the flow and lands the tx link", async ({ page }) => {
    await connectEvm(page);
    await mockTokenBalances(page);
    await page.goto("/clmm");
    await connectWallet(page, "evm");
    await expect(page.getByTestId("clmm-price")).not.toHaveText("—", { timeout: 20_000 });
    await page.getByTestId("clmm-preset-±5%").click();
    await page.getByTestId("clmm-amount").fill("2");
    await expect(page.getByTestId("clmm-open-btn")).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId("clmm-open-btn").click();
    await expect(page.getByTestId("clmmflow-done")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("clmmflow-tx-link")).toBeVisible();
  });

  test("EVM lane → rejected prompt says nothing moved, no tx link", async ({ page }) => {
    await connectEvm(page, { reject: true });
    await mockTokenBalances(page);
    await page.goto("/clmm");
    await connectWallet(page, "evm");
    await expect(page.getByTestId("clmm-price")).not.toHaveText("—", { timeout: 20_000 });
    await page.getByTestId("clmm-preset-±5%").click();
    await page.getByTestId("clmm-amount").fill("2");
    await expect(page.getByTestId("clmm-open-btn")).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId("clmm-open-btn").click();
    await expect(page.getByTestId("clmmflow-failed")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("clmm-open-flow")).toContainText(/nothing moved/i);
    await expect(page.getByTestId("clmmflow-tx-link")).toHaveCount(0);
  });

  // REGRESSION: a connected wallet must not trigger a render loop. `owner` was
  // rebuilt (new PublicKey) every render, so the loadPositions effect re-fired
  // endlessly → "Maximum update depth exceeded". render.spec missed it (it never
  // connects a wallet); this asserts console-clean WITH a wallet connected.
  test("connected wallet → no render-loop / console errors", async ({ page }) => {
    const getErrors = collectErrors(page);
    await connectSolana(page);
    await page.goto("/clmm");
    await connectWallet(page, "solana");
    await expect(page.getByTestId("clmm-panel")).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(2500); // let any loop manifest
    expect(getErrors(), `console errors with a wallet connected: ${getErrors().join(" | ")}`).toEqual([]);
  });
});

test.describe("CLMM open with plain SOL", () => {
  test("a wallet holding plain SOL and USDC, no wrapped SOL, can open a SOL band: the balance counts plain SOL", async ({ page }) => {
    await mockHoldings(page, { plainLamports: 5_000_000_000, tokens: "usdc-only" });
    await connectSolana(page);
    await page.goto("/clmm");
    await connectWallet(page, "solana");
    await expect(page.getByTestId("clmm-price")).not.toHaveText("—", { timeout: 20_000 });
    await page.getByTestId("clmm-preset-±5%").click();
    await page.getByTestId("clmm-amount").fill("1");
    await expect(page.getByTestId("clmm-preview")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("clmm-balance-note")).toHaveCount(0);
    await expect(page.getByTestId("clmm-open-btn")).toBeEnabled();
    await expect(page.getByTestId("clmm-open-btn")).toHaveText("Open position");
    await lookShot(page, "plain-sol");
  });

  test("short of one token only: the note and the button name that token", async ({ page }) => {
    await mockHoldings(page, { plainLamports: 5_000_000_000, tokens: "none" }); // plenty of SOL, no USDC
    await connectSolana(page);
    await page.goto("/clmm");
    await connectWallet(page, "solana");
    await expect(page.getByTestId("clmm-price")).not.toHaveText("—", { timeout: 20_000 });
    await page.getByTestId("clmm-preset-±5%").click();
    await page.getByTestId("clmm-amount").fill("1");
    await expect(page.getByTestId("clmm-balance-note")).toContainText(/Need [\d.]+ USDC, you have 0/);
    await expect(page.getByTestId("clmm-balance-note")).not.toContainText("SOL, you have");
    await expect(page.getByTestId("clmm-open-btn")).toHaveText("Not enough USDC");
    await lookShot(page, "short-note");
  });

  test("a comma is the decimal mark in the price and deposit boxes", async ({ page }) => {
    await mockHoldings(page, { plainLamports: 5_000_000_000, tokens: "big" });
    await connectSolana(page);
    await page.goto("/clmm");
    await connectWallet(page, "solana");
    await expect(page.getByTestId("clmm-lower")).toBeVisible({ timeout: 15_000 });
    await page.getByTestId("clmm-lower").fill("190,5");
    await expect(page.getByTestId("clmm-lower")).toHaveValue("190.5");
    await page.getByTestId("clmm-amount").fill("0,1");
    await expect(page.getByTestId("clmm-amount")).toHaveValue("0.1");
    await page.getByTestId("clmm-amount").fill("0.1234567891"); // SOL has 9 decimals: the tenth is refused
    await expect(page.getByTestId("clmm-amount")).toHaveValue("0.1");
    await lookShot(page, "comma-clmm");
  });
});

// ── what the open transaction really contains: plain SOL wrapped, the deposit, then the leftover handed back ──
interface Wire { program: string; data: Buffer }
function instructionsOf(b64: string): Wire[] {
  const msg = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(Buffer.from(b64, "base64")).messageBytes) as unknown as {
    staticAccounts: string[];
    instructionHeaders: { programAccountIndex: number }[];
    instructionPayloads: { instructionData: Uint8Array }[];
  };
  return msg.instructionHeaders.map((h, i) => ({ program: String(msg.staticAccounts[h.programAccountIndex]), data: Buffer.from(msg.instructionPayloads[i].instructionData) }));
}

test("opening a SOL band from plain SOL wraps it in the same transaction, deposits, and hands the leftover back", async ({ page }) => {
  const sent: string[] = [];
  await page.route((url) => url.pathname === "/rpc", async (route) => {
    const body = route.request().postDataJSON() as { method?: string; id?: number; params?: unknown[] } | null;
    const id = body?.id ?? 1;
    const ok = (result: unknown) => route.fulfill({ json: { jsonrpc: "2.0", id, result } });
    switch (body?.method) {
      case "getBalance": return ok({ context: { slot: 1 }, value: 5_000_000_000 });
      case "getTokenAccountBalance": // no wrapped SOL; plenty of the other token
        return String(body?.params?.[0]) === getAssociatedTokenAddressSync(NATIVE_MINT, kpPk).toBase58()
          ? route.fulfill({ json: { jsonrpc: "2.0", id, error: { code: -32602, message: "Invalid param: could not find account" } } })
          : ok({ context: { slot: 1 }, value: { amount: "1000000000000", decimals: 6, uiAmount: 1_000_000, uiAmountString: "1000000" } });
      case "getLatestBlockhash": return ok({ context: { slot: 1 }, value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1000 } });
      case "simulateTransaction": return ok({ context: { slot: 1 }, value: { err: null, unitsConsumed: 300000, logs: [] } });
      case "getRecentPrioritizationFees": return ok([]);
      case "getBlockHeight": return ok(900);
      case "sendTransaction": sent.push((body!.params as string[])[0]); return ok("5j7s1Qb1x9rC6h2u3v4w5x6y7z8A9B1C2D3E4F5G6H7J8K9L1M2N3P4Q5R6S7T8U9V");
      case "getSignatureStatuses": return ok({ context: { slot: 1 }, value: [{ slot: 2, confirmations: null, err: null, confirmationStatus: "confirmed" }] });
      default: return route.fallback(); // the pool and the position are read live
    }
  });
  const kp = Keypair.generate();
  const kpPk = kp.publicKey;
  await injectSolWallet(page, kp);
  await page.goto("/clmm");
  await connectWallet(page, "solana");
  await expect(page.getByTestId("clmm-price")).not.toHaveText("—", { timeout: 20_000 });
  await page.getByTestId("clmm-preset-±5%").click();
  await page.getByTestId("clmm-amount").fill("1");
  await expect(page.getByTestId("clmm-open-btn")).toBeEnabled({ timeout: 15_000 });
  await page.getByTestId("clmm-open-btn").click();
  await expect.poll(() => sent.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(1);
  const ixs = instructionsOf(sent[0]);
  const sysIdx = ixs.findIndex((i) => i.program === SystemProgram.programId.toBase58() && i.data.length === 12 && i.data.readUInt32LE(0) === 2); // Transfer
  const syncIdx = ixs.findIndex((i) => i.program === TOKEN_PROGRAM_ID.toBase58() && i.data.length === 1 && i.data[0] === 17); // SyncNative
  const closeIdx = ixs.findIndex((i) => i.program === TOKEN_PROGRAM_ID.toBase58() && i.data.length === 1 && i.data[0] === 9); // CloseAccount
  const openIdx = ixs.findIndex((i) => i.data.length === 10 && i.data[0] === 2); // OpenPosition (tag 2, two ticks, bump)
  const incIdx = ixs.findIndex((i) => i.data.length === 33 && i.data[0] === 3); // IncreaseLiquidity
  expect(sysIdx, "a system transfer wraps the SOL").toBeGreaterThanOrEqual(0);
  expect(syncIdx, "then SyncNative").toBeGreaterThan(sysIdx);
  expect(openIdx, "OpenPosition after the wrap").toBeGreaterThan(syncIdx);
  expect(incIdx, "IncreaseLiquidity after the open").toBeGreaterThan(openIdx);
  expect(closeIdx, "the wrapped account is closed last, so the leftover is plain SOL").toBeGreaterThan(incIdx);
  expect(ixs[sysIdx].data.readBigUInt64LE(4)).toBeGreaterThanOrEqual(900_000_000n); // about the 1 SOL deposited (with headroom)
});

// ── Collect and Withdraw on a position held by the wallet ──
const CLMM_REAL = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "scripts", "stub-data", "clmm-real.json"), "utf8"));
const i32le = (v: number) => { const b = Buffer.alloc(4); b.writeInt32LE(v); return b; };

/** A position account of `owner` over the real pool's seed band, holding `liquidity`, with nothing credited yet. */
function positionAccount(owner: PublicKey, liquidity: bigint): { pda: string; data: string } {
  const [pda] = PublicKey.findProgramAddressSync(
    [Buffer.from("position"), new PublicKey(CLMM_REAL.pool).toBuffer(), owner.toBuffer(), i32le(CLMM_REAL.positionLower), i32le(CLMM_REAL.positionUpper)],
    new PublicKey(CLMM_REAL.program),
  );
  const b = Buffer.alloc(138);
  b[0] = 1; b[1] = 255;
  new PublicKey(CLMM_REAL.pool).toBuffer().copy(b, 2);
  owner.toBuffer().copy(b, 34);
  b.writeInt32LE(CLMM_REAL.positionLower, 66); b.writeInt32LE(CLMM_REAL.positionUpper, 70);
  b.writeBigUInt64LE(liquidity & 0xffffffffffffffffn, 74); b.writeBigUInt64LE(liquidity >> 64n, 82);
  return { pda: pda.toBase58(), data: b.toString("base64") };
}

async function mockHeldPosition(page: Page, kp: Keypair, sent: string[], wsol: string | null = null) {
  const pos = positionAccount(kp.publicKey, 10n ** 18n);
  const wsolAta = getAssociatedTokenAddressSync(NATIVE_MINT, kp.publicKey).toBase58();
  await page.addInitScript(({ owner, lower, upper }) => {
    localStorage.setItem(`clmm-positions:${owner}`, JSON.stringify([{ lower, upper }]));
  }, { owner: kp.publicKey.toBase58(), lower: CLMM_REAL.positionLower, upper: CLMM_REAL.positionUpper });
  await page.route((url) => url.pathname === "/rpc", async (route) => {
    const body = route.request().postDataJSON() as { method?: string; id?: number; params?: unknown[] } | null;
    const id = body?.id ?? 1;
    const ok = (result: unknown) => route.fulfill({ json: { jsonrpc: "2.0", id, result } });
    switch (body?.method) {
      case "getAccountInfo":
        if (String(body?.params?.[0]) === pos.pda) return ok({ context: { slot: 1 }, value: { data: [pos.data, "base64"], executable: false, lamports: 1_600_000, owner: CLMM_REAL.program, rentEpoch: 0 } });
        return route.fallback();
      case "getBalance": return ok({ context: { slot: 1 }, value: 5_000_000_000 });
      case "getTokenAccountBalance":
        if (String(body?.params?.[0]) === wsolAta && wsol !== null) return ok({ context: { slot: 1 }, value: { amount: wsol, decimals: 9, uiAmount: 0, uiAmountString: "0" } });
        return String(body?.params?.[0]) === wsolAta
          ? route.fulfill({ json: { jsonrpc: "2.0", id, error: { code: -32602, message: "Invalid param: could not find account" } } })
          : ok({ context: { slot: 1 }, value: { amount: "1000000000", decimals: 6, uiAmount: 1000, uiAmountString: "1000" } });
      case "getLatestBlockhash": return ok({ context: { slot: 1 }, value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1000 } });
      case "simulateTransaction": return ok({ context: { slot: 1 }, value: { err: null, unitsConsumed: 300000, logs: [] } });
      case "getRecentPrioritizationFees": return ok([]);
      case "getBlockHeight": return ok(900);
      case "sendTransaction": sent.push((body!.params as string[])[0]); return ok("5j7s1Qb1x9rC6h2u3v4w5x6y7z8A9B1C2D3E4F5G6H7J8K9L1M2N3P4Q5R6S7T8U9V");
      case "getSignatureStatuses": return ok({ context: { slot: 1 }, value: [{ slot: 2, confirmations: null, err: null, confirmationStatus: "confirmed" }] });
      default: return route.fallback();
    }
  });
}

test.describe("Collect and Withdraw on a held position (Solana wallet)", () => {
  test("Collect brings the earned fees up to date first (a decrease of 0) in the same transaction, then hands wrapped SOL back", async ({ page }) => {
    const sent: string[] = [];
    const kp = Keypair.generate();
    await mockHeldPosition(page, kp, sent);
    await injectSolWallet(page, kp);
    await page.goto("/clmm");
    await connectWallet(page, "solana");
    const card = page.getByTestId(`clmm-pos-${CLMM_REAL.positionLower}-${CLMM_REAL.positionUpper}`);
    await expect(card).toBeVisible({ timeout: 20_000 });
    // the fees shown are what has been earned, not the figure the program has credited (0)
    await expect(card).toContainText("Uncollected fees");
    const collect = page.getByTestId(`clmm-collect-${CLMM_REAL.positionLower}-${CLMM_REAL.positionUpper}`);
    await expect(collect).toBeEnabled();
    await collect.click();
    await expect.poll(() => sent.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(1);
    const ixs = instructionsOf(sent[0]);
    const pokeIdx = ixs.findIndex((i) => i.program === CLMM_REAL.program && i.data.length === 33 && i.data[0] === 4);
    const collectIdx = ixs.findIndex((i) => i.program === CLMM_REAL.program && i.data.length === 1 && i.data[0] === 5);
    const closeIdx = ixs.findIndex((i) => i.program === TOKEN_PROGRAM_ID.toBase58() && i.data.length === 1 && i.data[0] === 9);
    expect(pokeIdx, "a decrease of 0 liquidity first").toBeGreaterThanOrEqual(0);
    expect(ixs[pokeIdx].data.subarray(1, 17).every((x) => x === 0), "of 0 liquidity").toBe(true);
    expect(collectIdx, "then Collect").toBeGreaterThan(pokeIdx);
    expect(closeIdx, "then the wrapped SOL account is closed: SOL comes back as plain SOL").toBeGreaterThan(collectIdx);
    await lookShot(page, "collect");
  });

  // The old rule closed the wSOL account only when it was empty before: with dust or a balance held, the SOL stayed wrapped. Now the close is always last.
  for (const [label, wsol] of [["3 raw units of wSOL dust", "3"], ["a large wSOL balance", "5000000000"]] as const) {
    test(`Collect with ${label} held: the close is still the last instruction`, async ({ page }) => {
      const sent: string[] = [];
      const kp = Keypair.generate();
      await mockHeldPosition(page, kp, sent, wsol);
      await injectSolWallet(page, kp);
      await page.goto("/clmm");
      await connectWallet(page, "solana");
      const collect = page.getByTestId(`clmm-collect-${CLMM_REAL.positionLower}-${CLMM_REAL.positionUpper}`);
      await expect(collect).toBeEnabled({ timeout: 20_000 });
      await collect.click();
      await expect.poll(() => sent.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(1);
      const ixs = instructionsOf(sent[0]);
      const isClose = (i: Wire) => i.program === TOKEN_PROGRAM_ID.toBase58() && i.data.length === 1 && i.data[0] === 9;
      expect(isClose(ixs[ixs.length - 1])).toBe(true);
      expect(ixs.filter(isClose)).toHaveLength(1);
    });
  }

  test("Withdraw sets the minimums from what the position holds (99%), not 1", async ({ page }) => {
    const sent: string[] = [];
    const kp = Keypair.generate();
    await mockHeldPosition(page, kp, sent);
    await injectSolWallet(page, kp);
    await page.goto("/clmm");
    await connectWallet(page, "solana");
    const close = page.getByTestId(`clmm-close-${CLMM_REAL.positionLower}-${CLMM_REAL.positionUpper}`);
    await expect(close).toBeVisible({ timeout: 20_000 });
    await close.click();
    await expect.poll(() => sent.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(1);
    const dec = instructionsOf(sent[0]).find((i) => i.program === CLMM_REAL.program && i.data.length === 33 && i.data[0] === 4)!;
    expect(dec, "the decrease").toBeTruthy();
    expect(dec.data.readBigUInt64LE(17)).toBeGreaterThan(1n); // min token0
    expect(dec.data.readBigUInt64LE(25)).toBeGreaterThan(1n); // min token1
    await lookShot(page, "withdraw");
  });
});

test("the +-10% preset on SOL/mSOL stays inside the providable range, so the band is accepted", async ({ page }) => {
  await mockHoldings(page, { plainLamports: 5_000_000_000, tokens: "big" });
  await connectSolana(page);
  await page.goto("/clmm");
  await connectWallet(page, "solana");
  const picker = page.getByTestId("clmm-pool-picker");
  await expect(picker).toContainText(/SOL/, { timeout: 15_000 });
  await picker.click();
  await page.locator('[data-testid^="clmm-pool-option-"]').filter({ hasText: /mSOL/ }).first().click();
  await expect(page.getByTestId("clmm-price")).not.toHaveText("—", { timeout: 20_000 });
  await page.getByTestId("clmm-preset-±10%").click();
  await page.getByTestId("clmm-amount").fill("1");
  await expect(page.getByTestId("clmm-band-invalid")).toHaveCount(0);
  await expect(page.getByTestId("clmm-preview")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("clmm-open-btn")).not.toHaveText("Set a price band");
  await lookShot(page, "preset-range");
});
