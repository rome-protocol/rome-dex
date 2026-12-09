/**
 * solerrors-unwrap.spec.ts — Solana-lane error text and plain SOL after a swap that pays out SOL.
 * The site's /rpc is answered by this file; the wallet is an injected test wallet with a throwaway key. Nothing
 * reaches a chain.
 *   - a simulation the chain refuses shows a plain sentence, never "custom program error" or a program address
 *   - every transaction that wraps or pays out SOL ends with ONE CloseAccount of the wSOL account, whatever it held before (none, dust, a lot)
 *   - receiving SOL: closed last; paying SOL (receiving USDC): closed last too (the leftover of the wrap)
 *   - no SOL in the swap: nothing is closed
 *   - Create pool and Create concentrated show the plain sentence for a refused simulation (program errors 0x18 and 0x7)
 *   - a Remove that returns SOL closes the wSOL account, whatever it held
 * Shots go to E2E_SHOTS when set.
 */
import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { Keypair, PublicKey } from "@solana/web3.js";
import { getBase58Decoder } from "@solana/kit";
import { getTransactionDecoder, getCompiledTransactionMessageDecoder } from "@solana/kit";
import type { APIRequestContext } from "@playwright/test";
import { connectWallet, pickToken, noOraclePrices, clickCreateClmm, tokenAccountInfo } from "./helpers";

test.beforeEach(async ({ page }) => { await noOraclePrices(page); });
import { injectSolWallet } from "./testWallets";

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const SHOTS = process.env.E2E_SHOTS;

interface Mock { signed: string[]; wsolBalance: string | null; simLogs: string[] | null; tokens: Record<string, string> }

/** wSOL balance: null answers "could not find account" (no wSOL account yet). Other token accounts hold plenty. */
async function mockRpc(page: Page, o: { wsol: string | null; simLogs?: string[]; succeed?: boolean; tokens?: Record<string, string> }) {
  const m: Mock = { signed: [], wsolBalance: o.wsol, simLogs: o.simLogs ?? null, tokens: o.tokens ?? {} };
  let landed = false;
  let wsolAta = "";
  await page.route((url) => url.pathname === "/rpc", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { id: number; method: string; params: unknown[] };
    const ok = (result: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result }) });
    switch (body.method) {
      case "getLatestBlockhash": return ok({ context: { slot: 1 }, value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1000 } });
      case "simulateTransaction": {
        // Remember the wire that was simulated: it is the transaction the wallet is about to be asked to sign.
        m.signed.push((body.params as [string])[0]);
        return ok({ context: { slot: 1 }, value: m.simLogs ? { err: { InstructionError: [2, { Custom: 1 }] }, unitsConsumed: 0, logs: m.simLogs } : { err: null, unitsConsumed: 30_000, logs: [] } });
      }
      case "getTokenAccountBalance": {
        const acct = String((body.params as string[])[0]);
        if (acct === wsolAta && m.wsolBalance === null) return route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32602, message: "Invalid param: could not find account" } }) });
        const amount = m.tokens[acct] ?? (acct === wsolAta ? m.wsolBalance! : "100000000000");
        return ok({ context: { slot: 1 }, value: { amount, decimals: 6, uiAmount: Number(amount) / 1e6, uiAmountString: String(Number(amount) / 1e6) } });
      }
      case "getRecentPrioritizationFees": return ok([]);
      case "getBlockHeight": return ok(900);
      case "getBalance": return ok({ context: { slot: 1 }, value: 1_000_000_000 });
      // The wallet's LP is read with getMultipleAccounts [LP ATA, creation account] (lib/lpHoldingRead.ts): an LP ATA in `tokens` exists with that amount.
      case "getMultipleAccounts": return ok({ context: { slot: 1 }, value: (body.params[0] as string[]).map((k) => (m.tokens[k] !== undefined ? tokenAccountInfo(m.tokens[k]) : null)) });
      case "getAccountInfo": return ok({ context: { slot: 1 }, value: null });
      case "getSignatureStatuses": return ok({ context: { slot: 1 }, value: [landed ? { slot: 2, confirmations: null, err: null, confirmationStatus: "confirmed" } : null] });
      case "sendTransaction":
        if (o.succeed) {
          const bytes = Buffer.from((body.params as string[])[0], "base64");
          landed = true;
          return ok(getBase58Decoder().decode(bytes.subarray(bytes.length - 64)));
        }
        return route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32002, message: "stop here" } }) });
      default: return route.fallback();
    }
  });
  return { m, setWsolAta: (a: string) => { wsolAta = a; } };
}

/** The instructions of a v1 wire (unsigned or signed): [programAddress, firstDataByte] in order. */
function instructionsOf(b64: string): { program: string; first: number }[] {
  const tx = getTransactionDecoder().decode(Buffer.from(b64, "base64"));
  const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes) as unknown as {
    staticAccounts: string[]; instructionHeaders: { programAccountIndex: number }[]; instructionPayloads: { instructionData?: Record<number, number> }[];
  };
  // A v1 message keeps each instruction's program index and data apart: header i and payload i are one instruction.
  return msg.instructionHeaders.map((h, i) => ({ program: String(msg.staticAccounts[h.programAccountIndex]), first: msg.instructionPayloads[i].instructionData?.[0] ?? -1 }));
}

async function openSwap(page: Page, o: { receive: "SOL" | "USDC" }) {
  const kp = Keypair.generate();
  await injectSolWallet(page, kp);
  await page.goto("/");
  await expect(page.getByTestId("swap-panel")).toBeVisible();
  await connectWallet(page, "solana");
  if (!(await page.getByTestId("token-out").innerText()).includes(o.receive)) await page.getByTestId("flip-btn").click();
  await expect(page.getByTestId("token-out")).toContainText(o.receive);
  await page.getByTestId("swap-input").fill("0.01");
  const cta = page.getByTestId("swap-btn");
  await expect(cta).toBeEnabled({ timeout: 30_000 });
  return kp;
}

async function wsolAtaOf(kp: Keypair): Promise<string> {
  const { getAssociatedTokenAddressSync, NATIVE_MINT } = await import("@solana/spl-token");
  return getAssociatedTokenAddressSync(NATIVE_MINT, kp.publicKey).toBase58();
}

async function startAndWaitForSim(page: Page, m: Mock) {
  await page.getByTestId("swap-btn").click();
  await page.getByTestId("confirm-swap-btn").click();
  await expect.poll(() => m.signed.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(1);
}

test.describe("Solana lane: plain error text and plain SOL", () => {
  test.setTimeout(90_000);

  test("a refused simulation shows a sentence, not the program error", async ({ page }) => {
    const DEX = "6uGAEN6UJgJUcDoUNHtGQoGwcSRSx4nEBtsYtfkhyaey";
    const { m, setWsolAta } = await mockRpc(page, { wsol: null, simLogs: [
      `Program ${DEX} invoke [1]`, `Program ${TOKEN_PROGRAM} invoke [2]`, "Program log: Error: insufficient funds",
      `Program ${TOKEN_PROGRAM} failed: custom program error: 0x1`, `Program ${DEX} failed: custom program error: 0x1`,
    ] });
    const kp = await openSwap(page, { receive: "USDC" });
    setWsolAta(await wsolAtaOf(kp));
    await page.getByTestId("swap-btn").click();
    await page.getByTestId("confirm-swap-btn").click();
    const status = page.getByTestId("swap-status");
    await expect(status).toContainText("hold enough of one of these tokens", { timeout: 20_000 });
    await expect(status).not.toContainText(/custom program error|0x1|Transaction simulation failed|6uGAEN/);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/swap-error-plain.png` });
    expect(m.signed.length).toBeGreaterThanOrEqual(1);
  });

  test("no wSOL held: the transaction that pays out SOL closes the wSOL account at the end", async ({ page }) => {
    const { m, setWsolAta } = await mockRpc(page, { wsol: null });
    const kp = await openSwap(page, { receive: "SOL" });
    setWsolAta(await wsolAtaOf(kp));
    await startAndWaitForSim(page, m);
    const ixs = instructionsOf(m.signed[0]);
    const last = ixs[ixs.length - 1];
    expect(last.program).toBe(TOKEN_PROGRAM);
    expect(last.first).toBe(9); // CloseAccount
    expect(ixs.filter((i) => i.program === TOKEN_PROGRAM && i.first === 9)).toHaveLength(1);
  });

  test("no wSOL held: the swap lands and the screen shows the success state", async ({ page }) => {
    const { m, setWsolAta } = await mockRpc(page, { wsol: null, succeed: true });
    const kp = await openSwap(page, { receive: "SOL" });
    setWsolAta(await wsolAtaOf(kp));
    await startAndWaitForSim(page, m);
    await expect(page.getByTestId("swap-status")).not.toContainText(/stop here|custom program error/, { timeout: 20_000 });
    await expect(page.getByTestId("swap-status")).toContainText(/Swapped .* for about/, { timeout: 30_000 }); // the success line
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/swap-receive-sol-success.png` });
  });

  for (const [label, wsol] of [["wSOL already held", "5000000"], ["3 raw units of wSOL dust", "3"]] as const) {
    test(`${label}: receiving SOL still ends with the one close`, async ({ page }) => {
      const { m, setWsolAta } = await mockRpc(page, { wsol });
      const kp = await openSwap(page, { receive: "SOL" });
      setWsolAta(await wsolAtaOf(kp));
      await startAndWaitForSim(page, m);
      const ixs = instructionsOf(m.signed[0]);
      expect(ixs[ixs.length - 1]).toEqual({ program: TOKEN_PROGRAM, first: 9 });
      expect(ixs.filter((i) => i.program === TOKEN_PROGRAM && i.first === 9)).toHaveLength(1);
    });
  }

  for (const [label, wsol] of [["no wSOL account", null], ["3 raw units of dust", "3"], ["a large balance", "5000000000"]] as const) {
    test(`paying SOL (receiving USDC), ${label}: the wrap is closed last, so the leftover comes back as SOL`, async ({ page }) => {
      const { m, setWsolAta } = await mockRpc(page, { wsol });
      const kp = await openSwap(page, { receive: "USDC" });
      setWsolAta(await wsolAtaOf(kp));
      await startAndWaitForSim(page, m);
      const ixs = instructionsOf(m.signed[0]);
      expect(ixs[ixs.length - 1]).toEqual({ program: TOKEN_PROGRAM, first: 9 }); // CloseAccount, after the swap
      expect(ixs.filter((i) => i.program === TOKEN_PROGRAM && i.first === 9)).toHaveLength(1);
    });
  }
});

// ---- Remove: a withdrawal that returns SOL -------------------------------------------------------------------------
async function mockPools(page: Page) {
  await page.route((url) => url.pathname === "/api/pools", async (route) => {
    const chains = (await (await page.request.get("/api/chains", { maxRetries: 3 })).json()) as { chainId: string; dex: { tiers: Record<string, unknown>[] } }[];
    const c = chains.find((x) => x.chainId === "200010")!;
    const pools = c.dex.tiers.map((t) => ({
      pairId: t.pairId, pairName: t.pairName, poolId: t.poolId, tier: t.tier, bps: t.bps, program: t.program, swapState: t.swapState,
      reserveA: "200000000", reserveB: "1000000000", lpSupply: "400000000", feesAccruedA: "0", feesAccruedB: "0",
      decimalsA: 6, decimalsB: 9, symbolA: "USDC", symbolB: "SOL",
    }));
    await route.fulfill({ json: { ok: true, pools, snapshotAgeMs: 100 } });
  });
}
async function lpAtaOf(request: APIRequestContext, kp: Keypair): Promise<string> {
  const { getAssociatedTokenAddressSync } = await import("@solana/spl-token");
  const chains = (await (await request.get("/api/chains", { maxRetries: 3 })).json()) as { chainId: string; dex: { tiers: { pairId: string; tier: string; poolMint: string }[] } }[];
  const t = chains.find((x) => x.chainId === "200010")!.dex.tiers.find((x) => x.pairId === "USDC-SOL" && x.tier === "0.30%")!;
  return getAssociatedTokenAddressSync(new PublicKey(t.poolMint), kp.publicKey, true).toBase58();
}

test.describe("Solana lane: Remove that returns SOL", () => {
  test.setTimeout(90_000);

  async function removeAndWaitForSim(page: Page, request: APIRequestContext, wsol: string | null) {
    const kp = Keypair.generate();
    await mockPools(page);
    const { m, setWsolAta } = await mockRpc(page, { wsol, tokens: { [await lpAtaOf(request, kp)]: "100000000" } });
    await injectSolWallet(page, kp);
    setWsolAta(await wsolAtaOf(kp));
    await page.goto("/pools/30");
    await expect(page.getByTestId("liquidity-panel")).toBeVisible({ timeout: 15_000 });
    await connectWallet(page, "solana");
    await page.getByTestId("liq-tab-remove").click();
    await page.getByTestId("chip-50").click();
    await expect(page.getByTestId("remove-liquidity-btn")).toBeEnabled({ timeout: 30_000 });
    await page.getByTestId("remove-liquidity-btn").click();
    await expect.poll(() => m.signed.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(1);
    return m;
  }

  test("no wSOL held: the withdrawal's last instruction closes the wSOL account", async ({ page, request }) => {
    const m = await removeAndWaitForSim(page, request, null);
    const ixs = instructionsOf(m.signed[0]);
    const last = ixs[ixs.length - 1];
    expect(last.program).toBe(TOKEN_PROGRAM);
    expect(last.first).toBe(9); // CloseAccount
  });

  for (const [label, wsol] of [["wSOL already held", "5000000"], ["3 raw units of dust", "3"]] as const) {
    test(`${label}: the withdrawal still closes the wSOL account, last`, async ({ page, request }) => {
      const m = await removeAndWaitForSim(page, request, wsol);
      const ixs = instructionsOf(m.signed[0]);
      expect(ixs[ixs.length - 1]).toEqual({ program: TOKEN_PROGRAM, first: 9 });
      expect(ixs.filter((i) => i.program === TOKEN_PROGRAM && i.first === 9)).toHaveLength(1);
    });
  }
});

test.describe("Solana lane: Add liquidity with a SOL side", () => {
  test.setTimeout(90_000);

  // A deposit wraps up to its max and takes less: the excess sits in the wSOL account, so the transaction closes it last, whatever it held.
  for (const [label, wsol] of [["no wSOL account", null], ["3 raw units of dust", "3"], ["a large balance", "5000000000"]] as const) {
    test(`${label}: the deposit's last instruction closes the wSOL account`, async ({ page }) => {
      const kp = Keypair.generate();
      await mockPools(page);
      const { m, setWsolAta } = await mockRpc(page, { wsol });
      await injectSolWallet(page, kp);
      setWsolAta(await wsolAtaOf(kp));
      await page.goto("/pools/30");
      await expect(page.getByTestId("liquidity-panel")).toBeVisible({ timeout: 15_000 });
      await connectWallet(page, "solana");
      await page.getByTestId("liq-add-input").fill("1");
      await expect(page.getByTestId("add-liquidity-btn")).toBeEnabled({ timeout: 30_000 });
      await page.getByTestId("add-liquidity-btn").click();
      await expect.poll(() => m.signed.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(1);
      const ixs = instructionsOf(m.signed[0]);
      expect(ixs[ixs.length - 1]).toEqual({ program: TOKEN_PROGRAM, first: 9 });
      expect(ixs.filter((i) => i.program === TOKEN_PROGRAM && i.first === 9)).toHaveLength(1);
    });
  }
});

// ---- Create screens: Create pool (0x18) and Create concentrated (0x7) refuse a simulation with these codes ----------
test.describe("Solana lane: plain error text on the Create screens", () => {
  test.setTimeout(90_000);

  const DEX = "6uGAEN6UJgJUcDoUNHtGQoGwcSRSx4nEBtsYtfkhyaey";
  const CLMM = "cLMnFFfMWiY2112VJ57PjBmYRZkSBLxPnpd7DuzMS5i";
  const refused = (id: string, hex: string) => [`Program ${id} invoke [1]`, `Program ${id} failed: custom program error: 0x${hex}`];

  test("Create pool: 0x18 shows that a wallet holds none of one of the tokens", async ({ page }) => {
    await injectSolWallet(page, Keypair.generate());
    const { m } = await mockRpc(page, { wsol: null, simLogs: refused(DEX, "18") });
    await page.goto("/pools");
    await connectWallet(page, "solana");
    await page.getByTestId("create-pool-toggle").click();
    await page.getByTestId("choose-simple").click();
    await pickToken(page, "pool-token-a", "USDC");
    await pickToken(page, "pool-token-b", "SOL");
    await page.getByTestId("seed-a").fill("10");
    await page.getByTestId("seed-b").fill("1");
    await expect(page.getByTestId("create-pool-btn")).toBeEnabled();
    await page.getByTestId("create-pool-btn").click();
    await page.getByTestId("create-confirm").click();
    const status = page.getByTestId("create-pool-status");
    await expect(status).toContainText("holds none of one of these tokens", { timeout: 20_000 });
    await expect(status).not.toContainText(/0x18|custom program error|Transaction simulation failed|6uGAEN/);
    expect(m.signed.length).toBeGreaterThanOrEqual(1);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/create-error-plain.png` });
  });

  test("Create concentrated: 0x7 shows that the pool or position already exists", async ({ page }) => {
    await injectSolWallet(page, Keypair.generate());
    const { m } = await mockRpc(page, { wsol: null, simLogs: refused(CLMM, "7") });
    await page.goto("/pools");
    await connectWallet(page, "solana");
    await page.getByTestId("create-pool-toggle").click();
    await page.getByTestId("choose-concentrated").click();
    await expect(page.getByTestId("create-clmm-panel")).toBeVisible();
    await pickToken(page, "clmm-token-a", "USDC");
    await pickToken(page, "clmm-token-b", "SOL");
    await page.getByTestId("clmm-price").fill("100");
    await expect(page.getByTestId("create-clmm-btn")).toBeEnabled();
    await clickCreateClmm(page);
    const status = page.getByTestId("create-clmm-status");
    await expect(status).toContainText("already exists", { timeout: 20_000 });
    await expect(status).not.toContainText(/0x7|custom program error|Transaction simulation failed|cLMnFFfM/);
    expect(m.signed.length).toBeGreaterThanOrEqual(1);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/create-clmm-error-plain.png` });
  });
});
