/**
 * wallet.spec.ts — ONE wallet at a time, through the single nav control.
 *
 * Injects minimal window.ethereum (an EVM wallet) and window.solana (a Solana
 * wallet) before the app loads, then drives connect / disconnect / restore
 * through the UI. No real on-chain tx is submitted (default, non-@onchain gate).
 *
 * The assertion everyone forgets: EXCLUSIVITY IS ENFORCED AT THE WALLET.
 * Connecting the second wallet must call the first wallet's own disconnect(),
 * or the losing extension keeps a live session the site is not using.
 */
import { test, expect } from "./fixtures";
import { connectWallet } from "./helpers";

const MOCK_EOA = "0x1111222233334444555566667777888899990000";
const MOCK_EOA_SHORT = "0x1111…0000";
const MOCK_PHANTOM = "9nMkHfQ3Zq3nJvN2rGpWm4tYxD9sVqZbRcAeFuHnPkLm";
const MOCK_PHANTOM_SHORT = "9nMkHf…PkLm";

const ETH_SCRIPT = `
  window.ethereum = {
    isMetaMask: true,
    request: async ({ method }) => {
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return ['${MOCK_EOA}'];
      if (method === 'eth_chainId') return '0x30D4A';
      if (method === 'net_version') return '200010';
      if (method === 'eth_maxPriorityFeePerGas' || method === 'eth_gasPrice') return '0x0';
      return null;
    },
    on: () => {},
    removeListener: () => {},
  };
`;

// A Solana wallet that tracks its OWN session, like a real extension: connect()
// sets isConnected, disconnect() clears it. onlyIfTrusted is honoured via a
// localStorage flag (addInitScript re-runs per navigation; a closure forgets).
const SOL_SCRIPT = `
  window.solana = {
    isPhantom: true,
    isConnected: false,
    connect: async (opts) => {
      if (opts && opts.onlyIfTrusted && localStorage.getItem('__sol_trusted') !== '1') {
        const e = new Error('User rejected the request.'); e.code = 4001; throw e;
      }
      localStorage.setItem('__sol_trusted', '1');
      window.solana.isConnected = true;
      return { publicKey: { toString: () => '${MOCK_PHANTOM}' } };
    },
    disconnect: async () => { window.solana.isConnected = false; },
  };
`;

test.describe("One wallet control", () => {
  test("nothing connected → 'Connect wallet'; the swap CTA is the same control and is clickable", async ({ page }) => {
    await page.addInitScript(ETH_SCRIPT);
    await page.addInitScript(SOL_SCRIPT);
    await page.goto("/");
    await expect(page.getByTestId("connect-wallet")).toHaveText("Connect wallet");
    const cta = page.getByTestId("swap-btn");
    await expect(cta).toHaveText("Connect wallet");
    await expect(cta).toBeEnabled();
    await cta.click();
    await expect(page.getByTestId("wallet-chooser")).toBeVisible();
    // Both kinds are offered, grouped, in ONE chooser.
    await expect(page.getByTestId("wallet-option-evm-injected")).toBeVisible();
    await expect(page.getByTestId("wallet-option-solana-phantom")).toBeVisible();
  });

  test("EVM wallet connects and disconnects through the account menu", async ({ page }) => {
    await page.addInitScript(ETH_SCRIPT);
    await page.goto("/");
    await connectWallet(page, "evm");
    const account = page.getByTestId("wallet-account");
    await expect(account).toContainText(MOCK_EOA_SHORT);
    await expect(page.getByTestId("connect-wallet")).toHaveCount(0);
    await expect(page.getByTestId("swap-btn")).toHaveText("Enter an amount");

    await account.click();
    await page.getByTestId("wallet-disconnect").click();
    await expect(page.getByTestId("connect-wallet")).toBeVisible();
    await expect(page.getByTestId("swap-btn")).toHaveText("Connect wallet");
  });

  test("Solana wallet connects and disconnects", async ({ page }) => {
    await page.addInitScript(SOL_SCRIPT);
    await page.goto("/");
    await connectWallet(page, "solana");
    await expect(page.getByTestId("wallet-account")).toContainText(MOCK_PHANTOM_SHORT);
    await expect(page.getByTestId("swap-btn")).toHaveText("Enter an amount");
    await page.getByTestId("wallet-account").click();
    await page.getByTestId("wallet-disconnect").click();
    await expect(page.getByTestId("connect-wallet")).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { solana: { isConnected: boolean } }).solana.isConnected)).toBe(false);
  });

  test("connecting the other kind EVICTS the current wallet — at the wallet, not just on screen", async ({ page }) => {
    await page.addInitScript(ETH_SCRIPT);
    await page.addInitScript(SOL_SCRIPT);
    await page.goto("/");
    await connectWallet(page, "solana");
    await expect(page.getByTestId("wallet-account")).toContainText(MOCK_PHANTOM_SHORT);
    expect(await page.evaluate(() => (window as unknown as { solana: { isConnected: boolean } }).solana.isConnected)).toBe(true);

    // Switch: the only path is disconnect → connect the other. There is never a
    // second control, and never two accounts shown.
    await page.getByTestId("wallet-account").click();
    await page.getByTestId("wallet-disconnect").click();
    await connectWallet(page, "evm");
    await expect(page.getByTestId("wallet-account")).toContainText(MOCK_EOA_SHORT);
    await expect(page.getByTestId("wallet-account")).toHaveCount(1);
    expect(await page.evaluate(() => (window as unknown as { solana: { isConnected: boolean } }).solana.isConnected)).toBe(false);
  });
});

// ── Session persistence ─────────────────────────────────────────────────────
// A refresh restores THE remembered wallet silently: eth_accounts (EVM, no
// popup) / connect({ onlyIfTrusted: true }) (Solana). A wallet whose
// authorization was revoked stays disconnected, with no error banner. A legacy
// store naming BOTH wallets restores nothing — the visitor picks.
const REVOKED_ETH_SCRIPT = `
  window.ethereum = {
    isMetaMask: true,
    request: async ({ method }) => {
      if (method === 'eth_requestAccounts') return ['${MOCK_EOA}'];
      if (method === 'eth_accounts') return []; // site authorization revoked
      if (method === 'eth_chainId') return '0x30D4A';
      return null;
    },
    on: () => {},
    removeListener: () => {},
  };
`;

test.describe("Wallet session persistence", () => {
  test("EVM connection survives a page refresh (silent eth_accounts restore)", async ({ page }) => {
    await page.addInitScript(ETH_SCRIPT);
    await page.goto("/");
    await connectWallet(page, "evm");
    await page.reload();
    await expect(page.getByTestId("wallet-account")).toContainText(MOCK_EOA_SHORT, { timeout: 10_000 });
  });

  test("Solana connection survives a page refresh (onlyIfTrusted restore)", async ({ page }) => {
    await page.addInitScript(SOL_SCRIPT);
    await page.goto("/");
    await connectWallet(page, "solana");
    await page.reload();
    await expect(page.getByTestId("wallet-account")).toContainText(MOCK_PHANTOM_SHORT, { timeout: 10_000 });
  });

  test("with BOTH wallets trusted, only the remembered one comes back", async ({ page }) => {
    await page.addInitScript(ETH_SCRIPT);
    await page.addInitScript(SOL_SCRIPT);
    await page.goto("/");
    await connectWallet(page, "solana"); // trusts the Solana wallet
    await page.getByTestId("wallet-account").click();
    await page.getByTestId("wallet-disconnect").click();
    await connectWallet(page, "evm"); // the remembered one is now EVM
    await page.reload();
    await expect(page.getByTestId("wallet-account")).toContainText(MOCK_EOA_SHORT, { timeout: 10_000 });
    await expect(page.getByTestId("wallet-account")).toHaveCount(1);
    expect(await page.evaluate(() => (window as unknown as { solana: { isConnected: boolean } }).solana.isConnected)).toBe(false);
  });

  test("revoked EVM authorization → stays disconnected after refresh, no error banner", async ({ page }) => {
    await page.addInitScript(REVOKED_ETH_SCRIPT);
    await page.addInitScript(() => { localStorage.setItem("rome-dex:wallet", JSON.stringify({ kind: "evm", id: "injected" })); });
    await page.goto("/");
    await expect(page.getByTestId("connect-wallet")).toBeVisible({ timeout: 10_000 });
    await expect(page.locator("text=No EVM wallet detected")).toHaveCount(0);
  });

  test("untrusted Solana wallet → silent restore declined, stays disconnected", async ({ page }) => {
    await page.addInitScript(SOL_SCRIPT);
    await page.addInitScript(() => { localStorage.setItem("rome-dex:wallet", JSON.stringify({ kind: "solana", id: "phantom" })); });
    await page.goto("/");
    await expect(page.getByTestId("connect-wallet")).toBeVisible({ timeout: 10_000 });
  });

  test("legacy two-wallet memory restores NOTHING (never guess the identity) and is cleared", async ({ page }) => {
    await page.addInitScript(ETH_SCRIPT);
    await page.addInitScript(SOL_SCRIPT);
    await page.addInitScript(() => {
      localStorage.setItem("__sol_trusted", "1");
      localStorage.setItem("rome-dex:wallets", JSON.stringify({ evm: "injected", solana: "phantom" }));
    });
    await page.goto("/");
    await page.waitForTimeout(1500);
    await expect(page.getByTestId("connect-wallet")).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("rome-dex:wallets"))).toBeNull();
  });

  test("explicit disconnect is remembered — no auto-reconnect after refresh", async ({ page }) => {
    await page.addInitScript(ETH_SCRIPT);
    await page.goto("/");
    await connectWallet(page, "evm");
    await page.getByTestId("wallet-account").click();
    await page.getByTestId("wallet-disconnect").click();
    await page.reload();
    // eth_accounts would still return the account (site stays authorized in the
    // wallet) — the app must honor the user's explicit disconnect instead.
    await page.waitForTimeout(1500);
    await expect(page.getByTestId("connect-wallet")).toBeVisible();
  });
});
