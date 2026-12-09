/**
 * flowtracker.spec.ts — the swap-journey strip as a truthful look-ahead + live
 * tracker (inline in the swap card, once there is a quote).
 *
 * The strip must show the user what WILL happen for THEIR wallet state before
 * they trade (including the account-setup prompt a fresh EVM wallet gets),
 * track each step as it actually happens during execution, and land the
 * transaction hash in the strip on success. No dev telemetry anywhere.
 *
 * Wallet + chain are fully mocked: the injected EVM provider auto-approves and
 * returns a fixed tx hash; the Solana RPC intercept answers getAccountInfo
 * with "no account" (fresh wallet → account setup genuinely needed) and token
 * balances with a large amount. Quotes stay live via same-origin /api.
 */
import { test, expect } from "./fixtures";
import { connectWallet, mockEvmRpc } from "./helpers";

const MOCK_HASH = "0x" + "ab".repeat(32);

// Injected MetaMask-shaped provider that signs nothing but walks the whole
// happy path: sendTransaction resolves MOCK_HASH and the receipt confirms it.
const ETH_FULL_SCRIPT = `
  (() => {
    const HASH = '${MOCK_HASH}';
    const receipt = {
      status: '0x1', transactionHash: HASH, transactionIndex: '0x0',
      blockNumber: '0x10', blockHash: '0x' + '22'.repeat(32),
      from: '0x1111222233334444555566667777888899990000', to: '0x' + '33'.repeat(20),
      cumulativeGasUsed: '0x5208', gasUsed: '0x5208', logs: [], logsBloom: '0x' + '00'.repeat(256),
      type: '0x2', effectiveGasPrice: '0x0', contractAddress: null,
    };
    window.__sentTxs = [];
    window.ethereum = {
      isMetaMask: true,
      request: async ({ method, params }) => {
        if (method === 'eth_requestAccounts' || method === 'eth_accounts') return ['0x1111222233334444555566667777888899990000'];
        if (method === 'eth_chainId') return '0x30D4A';
        if (method === 'net_version') return '200010';
        if (method === 'eth_maxPriorityFeePerGas' || method === 'eth_gasPrice') return '0x0';
        if (method === 'eth_blockNumber') return '0x10';
        if (method === 'eth_estimateGas') return '0x5208';
        if (method === 'eth_getTransactionCount') return '0x0';
        if (method === 'eth_sendTransaction') { window.__sentTxs.push(params[0]); return HASH; }
        if (method === 'eth_getTransactionByHash') return {
          hash: HASH, blockNumber: '0x10', blockHash: receipt.blockHash, transactionIndex: '0x0',
          from: receipt.from, to: receipt.to, nonce: '0x0', value: '0x0', gas: '0x5208', input: '0x',
          type: '0x2', chainId: '0x30D4A', gasPrice: '0x0', maxFeePerGas: '0x0', maxPriorityFeePerGas: '0x0',
          accessList: [], v: '0x1', r: '0x' + '11'.repeat(32), s: '0x' + '12'.repeat(32),
        };
        if (method === 'eth_getTransactionReceipt') return receipt;
        return null;
      },
      on: () => {},
      removeListener: () => {},
    };
  })();
`;

// Method-aware Solana RPC mock: fresh wallet (no token accounts exist) with a
// healthy balance read wherever a balance is asked for.
async function mockFreshSolana(page: import("@playwright/test").Page) {
  await mockEvmRpc(page);
  await page.route((url) => url.pathname === "/rpc", (route) => {
    const bodyText = route.request().postData() ?? "{}";
    const parsed = JSON.parse(bodyText);
    const reqs = Array.isArray(parsed) ? parsed : [parsed];
    const answer = (r: { id: number; method: string }) => {
      if (r.method === "getTokenAccountBalance")
        return { jsonrpc: "2.0", id: r.id, result: { context: { slot: 1 }, value: { amount: "100000000000000", decimals: 6, uiAmount: 100000000, uiAmountString: "100000000" } } };
      if (r.method === "getAccountInfo")
        return { jsonrpc: "2.0", id: r.id, result: { context: { slot: 1 }, value: null } };
      if (r.method === "getMultipleAccounts")
        return { jsonrpc: "2.0", id: r.id, result: { context: { slot: 1 }, value: ((r as unknown as { params: string[][] }).params[0] ?? []).map(() => null) } };
      if (r.method === "getLatestBlockhash")
        return { jsonrpc: "2.0", id: r.id, result: { context: { slot: 1 }, value: { blockhash: "9bZkc5Cs1jGgW2KWjuDkC2gDDF3bBv9pJt3pmqjYSMAD", lastValidBlockHeight: 1000 } } };
      return { jsonrpc: "2.0", id: r.id, result: null };
    };
    const out = reqs.map(answer);
    route.fulfill({ contentType: "application/json", body: JSON.stringify(Array.isArray(parsed) ? out : out[0]) });
  });
}

// No wallet, no amount → no journey at all: the card stands alone. The strip appears inside the card only with a live plan; that
// is covered by the connected-wallet cases below.

test.describe("Swap journey strip — truthful look-ahead (fresh EVM wallet)", () => {
  // Each test navigates itself: init scripts must ALL be registered before the
  // page loads (the rejection test layers an extra one on top).
  const arrive = async (page: import("@playwright/test").Page) => {
    await page.goto("/");
    await connectWallet(page, "evm");
  };
  test.beforeEach(async ({ page }) => {
    await mockFreshSolana(page);
    await page.addInitScript(ETH_FULL_SCRIPT);
  });

  test("with an amount, the plan includes the account-setup step (fresh wallet truly needs it)", async ({ page }) => {
    await arrive(page);
    await page.getByTestId("swap-input").fill("1");
    await expect(page.getByTestId("quote-breakdown")).toBeVisible({ timeout: 15_000 });
    // Preflight reads the real (mocked) chain: no output token account → the setup WILL happen.
    // Look-ahead is one honest line by default; the step list opens on request.
    await expect(page.getByTestId("flow-hint")).toContainText(/two wallet prompts/i, { timeout: 15_000 });
    await page.getByTestId("flow-details-toggle").click();
    await expect(page.getByTestId("flow-step-prepare")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("flow-step-prepare")).toContainText(/prepare your account/i);
    // The swap-confirmation and receive steps are always in the plan.
    await expect(page.getByTestId("flow-step-confirm")).toBeVisible();
    await expect(page.getByTestId("flow-step-receive")).toBeVisible();
  });

  test("driving the swap tracks steps live and lands the tx hash in the strip", async ({ page }) => {
    await arrive(page);
    await page.getByTestId("swap-input").fill("1");
    await expect(page.getByTestId("swap-btn")).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId("swap-btn").click();
    await expect(page.getByTestId("confirm-modal")).toBeVisible();
    await page.getByTestId("confirm-swap-btn").click();

    // Success: every plan step settles to done and the strip carries the hash.
    await expect(page.getByTestId("flow-done")).toBeVisible({ timeout: 30_000 });
    const link = page.getByTestId("flow-tx-link");
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", new RegExp(MOCK_HASH.slice(2, 18)));
    // No step left in a non-terminal state.
    await expect(page.locator('[data-flow-state="active"]')).toHaveCount(0);
    await expect(page.locator('[data-flow-state="todo"]')).toHaveCount(0);
  });

  test("a failed cost estimate is shown as an error and nothing is sent", async ({ page }) => {
    // Registered after beforeEach's mock; routes added later win.
    await mockEvmRpc(page, { estimate: "fail" });
    await arrive(page);
    await page.getByTestId("swap-input").fill("1");
    await expect(page.getByTestId("swap-btn")).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId("swap-btn").click();
    await page.getByTestId("confirm-swap-btn").click();

    // The cost of every transaction is estimated BEFORE the first wallet prompt (swapPrecheck): the swap stops
    // there, the strip is left as planned, and the status says why.
    await expect(page.getByTestId("swap-status")).toContainText(/nothing was sent/i, { timeout: 30_000 });
    await expect(page.getByTestId("swap-status")).toContainText(/pool is paused/i);
    await expect(page.getByTestId("flow-failed")).toHaveCount(0);
    // The wallet never saw a send.
    expect(await page.evaluate(() => (window as unknown as { __sentTxs: unknown[] }).__sentTxs.length)).toBe(0);
  });

  test("a rejected wallet prompt marks the flow failed and says nothing moved", async ({ page }) => {
    // Every sendTransaction rejects like a user pressing Cancel. Registered
    // BEFORE navigation so it wraps the base mock.
    await page.addInitScript(`
      (() => {
        const orig = window.ethereum.request;
        window.ethereum.request = async (args) => {
          if (args.method === 'eth_sendTransaction') { const e = new Error('User rejected the request.'); e.code = 4001; throw e; }
          return orig(args);
        };
      })();
    `);
    await arrive(page);
    await page.getByTestId("swap-input").fill("1");
    await expect(page.getByTestId("swap-btn")).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId("swap-btn").click();
    await page.getByTestId("confirm-swap-btn").click();

    await expect(page.getByTestId("flow-failed")).toBeVisible({ timeout: 30_000 });
    await expect(page.locator(".leg-strip")).toContainText(/nothing moved/i);
    await expect(page.getByTestId("flow-tx-link")).toHaveCount(0);
  });
  test("a send the chain ran and rejected (receipt status 0) ends as failed, never confirmed or still confirming", async ({ page }) => {
    await arrive(page);
    await mockEvmRpc(page, { receipt: "failed" });
    await page.getByTestId("swap-input").fill("1");
    await expect(page.getByTestId("swap-btn")).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId("swap-btn").click();
    await page.getByTestId("confirm-swap-btn").click();

    await expect(page.getByTestId("flow-failed")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("flow-confirming")).toHaveCount(0);
    await expect(page.getByTestId("flow-done")).toHaveCount(0);
  });
  test("a send that never confirms ends as still confirming, with the transaction link", async ({ page }) => {
    // A fake clock lets the test jump past the 60 s wait instead of sitting through it.
    await page.clock.install();
    await arrive(page);
    // The wallet accepts every send, but the chain's own RPC never shows a receipt
    // (registered after arrive, so it wins over the default mock).
    await mockEvmRpc(page, { receipt: "none" });
    await page.getByTestId("swap-input").fill("1");
    await expect(page.getByTestId("swap-btn")).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId("swap-btn").click();
    await page.getByTestId("confirm-swap-btn").click();

    // Jump forward until the wait has started and run out (it starts once the wallet returns the hash).
    await expect(async () => {
      await page.clock.fastForward(61_000);
      await expect(page.getByTestId("flow-confirming")).toBeVisible({ timeout: 500 });
    }).toPass({ timeout: 30_000 });
    await expect(page.getByTestId("swap-status")).toContainText(/still confirming/i);
    await expect(page.getByTestId("flow-tx-link")).toHaveAttribute("href", new RegExp(MOCK_HASH.slice(2, 18)));
    // Not a failure, and not a success.
    await expect(page.getByTestId("flow-failed")).toHaveCount(0);
    await expect(page.getByTestId("flow-done")).toHaveCount(0);
  });
});
