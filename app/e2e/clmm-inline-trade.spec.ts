/**
 * clmm-inline-trade.spec.ts: the inline trade of a CLMM pool in "Pools you created" (Solana lane), against the stub chain.
 * Trade runs lib/clmmPoolTrade.ts tradeClmmMyPool, which builds the transaction with the shared prep (solPrep.swapPrepIxs), as the swap card does:
 *   - SOL in: ensure accounts, one transfer of exactly the amount in, SyncNative, the CLMM Swap, then CloseAccount of the wSOL account LAST
 *   - SOL out: the swap, then the close, last, whatever the wSOL account held (none, dust, a lot)
 *   - no SOL in the pair: no close
 * The wallet's own reads and the send path are answered here; the pool and its tick arrays come from the stub. Nothing reaches a chain.
 */
import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { Keypair } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, NATIVE_MINT, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { getBase58Decoder, getTransactionDecoder, getCompiledTransactionMessageDecoder } from "@solana/kit";
import { connectWallet, noOraclePrices } from "./helpers";
import { injectSolWallet } from "./testWallets";

const SYSTEM = "11111111111111111111111111111111";
const TOKEN = TOKEN_PROGRAM_ID.toBase58();
const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

interface Wire { program: string; data: Buffer; keys: number }
function instructionsOf(b64: string): Wire[] {
  const msg = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(Buffer.from(b64, "base64")).messageBytes) as unknown as {
    staticAccounts: string[];
    instructionHeaders: { programAccountIndex: number; numInstructionAccounts: number }[];
    instructionPayloads: { instructionData: Uint8Array }[];
  };
  return msg.instructionHeaders.map((h, i) => ({
    program: String(msg.staticAccounts[h.programAccountIndex]), data: Buffer.from(msg.instructionPayloads[i].instructionData),
    keys: h.numInstructionAccounts,
  }));
}
const isClose = (i: Wire) => i.program === TOKEN && i.data.length === 1 && i.data[0] === 9;
const isSync = (i: Wire) => i.program === TOKEN && i.data.length === 1 && i.data[0] === 17;

interface Pool { pool: string; program: string; mint0: string; mint1: string; vault0: string; vault1: string; decimals0: number; decimals1: number }
let clmm!: Pool, plain!: Pool;
test.beforeAll(async ({ request }) => {
  const chains = (await (await request.get("/api/chains", { maxRetries: 3 })).json()) as { chainId: string; clmm: { program: string; pools: Pool[] } }[];
  const c = chains.find((x) => x.chainId === "200010")!;
  clmm = { ...c.clmm.pools[0], program: c.clmm.program };
  plain = { ...c.clmm.pools.find((p) => p.mint0 !== NATIVE_MINT.toBase58() && p.mint1 !== NATIVE_MINT.toBase58())!, program: c.clmm.program };
});
test.beforeEach(async ({ page }) => { await noOraclePrices(page); });

const entryFor = (pool: Pool, mintA: string, mintB: string, symbolA: string, symbolB: string, decimalsA: number, decimalsB: number, vaultA: string, vaultB: string) => ({
  kind: "clmm", pool: pool.pool, program: pool.program, mintA, mintB, symbolA, symbolB, decimalsA, decimalsB, vaultA, vaultB, feeBps: 30, tier: "0.30%", createdSig: "", createdAt: 1,
});

/** The wallet's reads and the send path; `wsol` is the wSOL balance (null: no account). Every read of the pool goes on to the stub. */
async function mockUser(page: Page, st: { sent: string[]; landed: boolean }, wsolAta: string, wsol: string | null) {
  await page.route((u) => u.pathname === "/rpc", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { id: number; method: string; params: unknown[] };
    const ok = (result: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result }) });
    switch (body.method) {
      case "getBalance": return ok({ context: { slot: 1 }, value: 5_000_000_000 });
      case "getTokenAccountBalance": {
        const acct = String(body.params[0]);
        if (acct === wsolAta && wsol === null) return route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32602, message: "Invalid param: could not find account" } }) });
        const amount = acct === wsolAta ? wsol! : "100000000000";
        return ok({ context: { slot: 1 }, value: { amount, decimals: 9, uiAmount: 0, uiAmountString: "0" } });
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

/** Open Trade on the one created CLMM pool, flip to `flip` direction if asked, type the amount and send; returns the instructions of the sent transaction. */
async function tradeAndSend(page: Page, entry: object, o: { wsol: string | null; flip?: boolean; amount: string }): Promise<Wire[]> {
  const kp = Keypair.generate();
  const st = { sent: [] as string[], landed: false };
  await mockUser(page, st, getAssociatedTokenAddressSync(NATIVE_MINT, kp.publicKey).toBase58(), o.wsol);
  await injectSolWallet(page, kp);
  await page.addInitScript((e) => { window.localStorage.setItem("rome-dex:my-pools", JSON.stringify([e])); }, entry);
  await page.goto("/pools");
  await connectWallet(page, "solana");
  await page.getByTestId("my-pool-trade").click();
  await expect(page.getByTestId("trade-amount")).toBeVisible();
  if (o.flip) await page.getByTestId("trade-flip").click();
  await page.getByTestId("trade-amount").fill(o.amount);
  await expect(page.getByTestId("trade-quote")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("trade-btn")).toBeEnabled({ timeout: 20_000 });
  await page.getByTestId("trade-btn").click();
  await expect.poll(() => st.sent.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
  return instructionsOf(st.sent[0]);
}

const noSol = () => entryFor(plain, plain.mint0, plain.mint1, "tRDA", "tRDB", plain.decimals0, plain.decimals1, plain.vault0, plain.vault1);
const solFirst = () => entryFor(clmm, clmm.mint0, clmm.mint1, "SOL", "USDC", clmm.decimals0, clmm.decimals1, clmm.vault0, clmm.vault1);

test.describe("CLMM inline trade (Pools you created): the wSOL account is closed last", () => {
  test.setTimeout(120_000);

  test("SOL in: ensure accounts, transfer exactly the amount, SyncNative, the swap, then the close", async ({ page }) => {
    const ixs = await tradeAndSend(page, solFirst(), { wsol: null, amount: "0.01" });
    const progs = ixs.map((i) => i.program);
    expect(progs.slice(0, 2)).toEqual([ATA_PROGRAM, ATA_PROGRAM]); // the wSOL account and the USDC account, idempotent
    expect(progs[2]).toBe(SYSTEM);
    expect(ixs[2].data.readUInt32LE(0)).toBe(2); // SystemProgram.transfer
    expect(ixs[2].data.readBigUInt64LE(4)).toBe(10_000_000n); // exactly the 0.01 SOL paid, from plain SOL
    expect(isSync(ixs[3])).toBe(true);
    expect(ixs[4].program).toBe(clmm.program);
    expect(ixs[4].data[0]).toBe(7); // CLMM Swap
    expect(ixs[4].data.length).toBe(34);
    expect(ixs[4].data[1]).toBe(1); // token0 (SOL) in
    expect(ixs[4].data.readBigUInt64LE(2)).toBe(10_000_000n);
    // The stub pool's one position is [-27712, -25088] (both bounds in array -28160, the price's own): only that array is marked in the pool's bitmap.
    // Selling token0 reads the array under the price and no marked array lies below it: 7 fixed accounts + 1 tick array.
    expect(ixs[4].keys).toBe(8);
    expect(isClose(ixs[5])).toBe(true);
    expect(ixs).toHaveLength(6);
  });

  for (const [label, wsol] of [["no wSOL account", null], ["3 raw units of dust", "3"], ["a large balance", "5000000000"]] as const) {
    test(`SOL out, ${label}: the swap, then the close, last`, async ({ page }) => {
      const ixs = await tradeAndSend(page, solFirst(), { wsol, flip: true, amount: "1" }); // USDC in, SOL out
      expect(ixs.filter((i) => i.program === SYSTEM)).toHaveLength(0); // nothing wrapped
      const swapAt = ixs.findIndex((i) => i.program === clmm.program);
      expect(swapAt).toBeGreaterThanOrEqual(0);
      expect(ixs[swapAt].data[1]).toBe(0); // token1 in
      expect(ixs[swapAt].keys).toBe(8); // buying up reads the array under the price and no marked array lies above it: 7 fixed accounts + 1 tick array
      expect(isClose(ixs[ixs.length - 1])).toBe(true);
      expect(ixs.filter(isClose)).toHaveLength(1);
      expect(swapAt).toBe(ixs.length - 2);
    });
  }

  test("a pair with no SOL (tRDA / tRDB): no wrap and no close, even with wSOL held", async ({ page }) => {
    const ixs = await tradeAndSend(page, noSol(), { wsol: "3", amount: "1" });
    expect(ixs.filter(isClose)).toHaveLength(0);
    expect(ixs.filter((i) => i.program === SYSTEM)).toHaveLength(0);
    expect(ixs.filter(isSync)).toHaveLength(0);
    expect(ixs[ixs.length - 1].program).toBe(clmm.program); // the swap is last
  });
});
