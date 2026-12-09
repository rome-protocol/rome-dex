// Solana wallet picker: with more than one Solana wallet
// extension installed, connecting the SOL lane must offer a choice; with
// exactly one, it connects directly. Providers are stubbed via addInitScript
// (no real extensions in CI).

import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";

const PHANTOM_PK = "9wJGNGWdFaotGrqBEuAkujhnRi94vyadDS4vz8YeiAds";
const SOLFLARE_PK = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";

async function stubPhantom(page: Page) {
  await page.addInitScript(({ pk }) => {
    const provider = {
      isPhantom: true,
      publicKey: null as { toString(): string } | null,
      connect: async () => {
        (window as unknown as Record<string, unknown>).__phantomConnected = true;
        return { publicKey: { toString: () => pk } };
      },
      disconnect: async () => {},
      signTransaction: async (tx: unknown) => tx,
    };
    const w = window as unknown as Record<string, unknown>;
    w.phantom = { solana: provider };
    w.solana = provider;
  }, { pk: PHANTOM_PK });
}

async function stubSolflare(page: Page) {
  await page.addInitScript(({ pk }) => {
    const w = window as unknown as Record<string, unknown>;
    // Solflare's API: connect() resolves boolean; publicKey lives on the provider.
    w.solflare = {
      isSolflare: true,
      publicKey: { toString: () => pk },
      connect: async () => {
        w.__solflareConnected = true;
        return true;
      },
      disconnect: async () => {},
      signTransaction: async (tx: unknown) => tx,
    };
  }, { pk: SOLFLARE_PK });
}

test.describe("Wallet chooser — several Solana wallets", () => {
  test("two wallets detected → the chooser offers both, no auto-connect", async ({ page }) => {
    await stubPhantom(page);
    await stubSolflare(page);
    await page.goto("/");
    await page.getByTestId("connect-wallet").click();
    await expect(page.getByTestId("wallet-chooser")).toBeVisible();
    await expect(page.getByTestId("wallet-option-solana-phantom")).toBeVisible();
    await expect(page.getByTestId("wallet-option-solana-solflare")).toBeVisible();
    const connected = await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      return { ph: Boolean(w.__phantomConnected), sf: Boolean(w.__solflareConnected) };
    });
    expect(connected).toEqual({ ph: false, sf: false });
  });

  test("choosing Solflare connects via the Solflare provider", async ({ page }) => {
    await stubPhantom(page);
    await stubSolflare(page);
    await page.goto("/");
    await page.getByTestId("connect-wallet").click();
    await page.getByTestId("wallet-option-solana-solflare").click();
    await expect(page.getByTestId("wallet-account")).toContainText(SOLFLARE_PK.slice(0, 4));
    const connected = await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      return { ph: Boolean(w.__phantomConnected), sf: Boolean(w.__solflareConnected) };
    });
    expect(connected).toEqual({ ph: false, sf: true });
  });

  test("single wallet detected → connects directly, no chooser", async ({ page }) => {
    await stubPhantom(page);
    await page.goto("/");
    await page.getByTestId("connect-wallet").click();
    await expect(page.getByTestId("wallet-account")).toContainText(PHANTOM_PK.slice(0, 4));
    await expect(page.getByTestId("wallet-chooser")).toHaveCount(0);
  });
});
