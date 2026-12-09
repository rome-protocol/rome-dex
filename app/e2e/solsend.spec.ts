/**
 * solsend.spec.ts — what a Solana-wallet swap does after the wallet signs, with the
 * site's /rpc answered by this file. The wallet is an injected test
 * wallet with a throwaway in-memory key; nothing reaches a chain.
 *   - the signed transaction carries the priority fee from recent fees (75th percentile of
 *     the non-zero samples x requested CU), as the v1 config lamport total
 *   - the same bytes are sent again every 2 s without preflight
 *   - landed late: after 20 s the screen says "still confirming" with the link, then confirms
 *   - never landed: once the blockhash passes, "did not go through. Nothing moved."
 * Token balances are answered too (a throwaway wallet holds nothing); other reads go to the real /rpc.
 */
import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { Keypair } from "@solana/web3.js";
import { getBase58Decoder, getTransactionDecoder, getCompiledTransactionMessageDecoder } from "@solana/kit";
import { connectWallet } from "./helpers";
import { injectSolWallet } from "./testWallets";

const LAST_VALID = 1_000;
const CU = 30_000;
const FEES = [0, 0, 400, 800, 1200, 2000].map((prioritizationFee, slot) => ({ slot, prioritizationFee }));
const EXPECTED_PRICE = 1200; // nearest-rank 75th percentile of [400, 800, 1200, 2000]
const EXPECTED_FEE = Math.ceil((EXPECTED_PRICE * Math.ceil(CU * 1.2)) / 1_000_000);

interface Sent { b64: string; opts: Record<string, unknown> }

/** Answer the send-path methods; `landsAfterMs` is when the status turns confirmed (null: never), `expired` puts the chain past the last valid height once the transaction was sent. */
async function mockSendPath(page: Page, o: { landsAfterMs: number | null; expired: boolean }) {
  const sent: Sent[] = [];
  const t0 = { v: 0 };
  let signature = "";
  await page.route((url) => url.pathname === "/rpc", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { id: number; method: string; params: unknown[] };
    const ok = (result: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result }) });
    switch (body.method) {
      case "getLatestBlockhash": return ok({ context: { slot: 1 }, value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: LAST_VALID } });
      case "simulateTransaction": return ok({ context: { slot: 1 }, value: { err: null, unitsConsumed: CU, logs: [] } });
      case "getTokenAccountBalance": return ok({ context: { slot: 1 }, value: { amount: "100000000000", decimals: 6, uiAmount: 100000, uiAmountString: "100000" } });
      case "getRecentPrioritizationFees": return ok(FEES);
      case "getBlockHeight": return ok(o.expired && sent.length > 0 ? LAST_VALID + 5 : LAST_VALID - 100);
      case "sendTransaction": {
        const [b64, opts] = body.params as [string, Record<string, unknown>];
        if (sent.length === 0) t0.v = Date.now();
        sent.push({ b64, opts });
        const bytes = Buffer.from(b64, "base64");
        signature = getBase58Decoder().decode(bytes.subarray(bytes.length - 64));
        return ok(signature);
      }
      case "getSignatureStatuses": {
        const landed = o.landsAfterMs !== null && t0.v > 0 && Date.now() - t0.v >= o.landsAfterMs;
        return ok({ context: { slot: 1 }, value: [landed ? { slot: 2, confirmations: null, err: null, confirmationStatus: "confirmed" } : null] });
      }
      default: return route.fallback();
    }
  });
  return sent;
}

async function startSwap(page: Page) {
  await injectSolWallet(page, Keypair.generate());
  await page.goto("/");
  await expect(page.getByTestId("swap-panel")).toBeVisible();
  await connectWallet(page, "solana");
  await page.getByTestId("swap-input").fill("0.01");
  const cta = page.getByTestId("swap-btn");
  await expect(cta).toBeEnabled({ timeout: 30_000 });
  await cta.click();
  await page.getByTestId("confirm-swap-btn").click();
}

const priorityFeeOf = (b64: string) => {
  const m = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(Buffer.from(b64, "base64")).messageBytes) as unknown as { configValues: { kind: string; value: bigint | number }[] };
  const v = m.configValues.find((c) => c.kind === "u64");
  return v ? Number(v.value) : 0;
};

test.describe("Solana-wallet send path", () => {
  test.setTimeout(90_000);

  test("fee on the wire, resent every 2 s, still confirming after 20 s, then confirmed", async ({ page }) => {
    const sent = await mockSendPath(page, { landsAfterMs: 24_000, expired: false });
    await startSwap(page);

    // Before 20 s the screen shows only the wallet-confirmation progress: no result box yet.
    await expect.poll(() => sent.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(1);
    expect(priorityFeeOf(sent[0].b64)).toBe(EXPECTED_FEE);
    expect(sent[0].opts.skipPreflight).not.toBe(true);
    await expect(page.getByTestId("swap-status")).toHaveCount(0);

    const status = page.getByTestId("swap-status");
    await expect(status).toContainText("Still confirming", { timeout: 30_000 });
    await expect(page.getByTestId("tx-link")).toBeVisible();
    await expect(status).not.toContainText("Nothing moved");
    // The send is still being re-sent behind the notice: the button stays off, so no second swap can start.
    await expect(page.getByTestId("swap-btn")).toBeDisabled();
    await expect(status).toContainText("Swapped", { timeout: 30_000 });

    // Resent: the same bytes, preflight off, about every 2 s over the ~24 s wait.
    expect(sent.length).toBeGreaterThanOrEqual(8);
    for (const s of sent.slice(1)) { expect(s.b64).toBe(sent[0].b64); expect(s.opts.skipPreflight).toBe(true); }
  });

  test("a blockhash that passed without the transaction landing says so plainly", async ({ page }) => {
    const sent = await mockSendPath(page, { landsAfterMs: null, expired: true });
    await startSwap(page);
    const status = page.getByTestId("swap-status");
    await expect(status).toContainText("The swap did not go through. Nothing moved.", { timeout: 30_000 });
    expect(sent.length).toBeGreaterThanOrEqual(1);
    await expect(page.getByTestId("tx-link")).toHaveCount(0);
  });
});
