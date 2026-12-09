/**
 * features-off.spec.ts — the mainnet default: with ROME_DEX_FEATURES unset the
 * app serves { features: {} } and every gated control is gone. /api/env is
 * mocked, so this runs against the all-on dev server of playwright.config.ts.
 */
import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { Keypair } from "@solana/web3.js";
import { connectWallet } from "./helpers";
import { injectSolWallet } from "./testWallets";

const MY_POOL = {
  kind: "simple",
  pool: "HGRCDDbxWKuT4h1We4tLxULh6d1o7cSHkYXKq6dVMuLm",
  program: "6uGAEN6UJgJUcDoUNHtGQoGwcSRSx4nEBtsYtfkhyaey",
  mintA: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  mintB: "So11111111111111111111111111111111111111112",
  symbolA: "USDC", symbolB: "SOL", decimalsA: 6, decimalsB: 6,
  vaultA: "", vaultB: "", feeBps: 30, tier: "0.30%", createdSig: "", createdAt: 1,
};

async function serve(page: Page, features: Record<string, string>) {
  await page.route("**/api/env", (r) => r.fulfill({ json: { features } }));
  await page.addInitScript((entry) => {
    window.localStorage.setItem("rome-dex:my-pools", JSON.stringify([entry]));
  }, MY_POOL);
}

const NOT_FOUND = /Page not found/i;

test.describe("features unset (mainnet default)", () => {
  test("swap is closed and no order tabs", async ({ page }) => {
    await serve(page, {});
    await page.goto("/");
    await expect(page.getByTestId("swap-closed")).toBeVisible();
    await expect(page.getByTestId("swap-card")).toHaveCount(0);
    await expect(page.getByTestId("order-tabs")).toHaveCount(0);
  });

  test("nav has no CLMM or Farms tab", async ({ page }) => {
    await serve(page, {});
    await page.goto("/pools");
    await expect(page.getByTestId("tab-pools")).toBeVisible();
    await expect(page.getByTestId("tab-clmm")).toHaveCount(0);
    await expect(page.getByTestId("tab-farms")).toHaveCount(0);
  });

  test("pools: no create-pool control, no Trade chip on a created pool", async ({ page }) => {
    await serve(page, {});
    await page.goto("/pools");
    await expect(page.getByTestId("my-pool-row")).toHaveCount(1);
    await expect(page.getByTestId("create-pool-toggle")).toHaveCount(0);
    await expect(page.getByTestId("my-pool-trade")).toHaveCount(0);
  });

  test("positions: the empty-state links to Add liquidity and Stake LP are gone", async ({ page }) => {
    await serve(page, {});
    await injectSolWallet(page, Keypair.generate());
    await page.goto("/positions");
    await connectWallet(page, "solana");
    await expect(page.getByRole("heading", { name: "Your positions" })).toBeVisible();
    // The wallet holds no LP, so no PositionCard renders (Manage and Withdraw cannot be
    // checked here). The empty state does render, and its links follow the same switches.
    await expect(page.getByText("No LP positions for this wallet.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Choose a pool" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Stake LP to earn RDX" })).toHaveCount(0);
  });

  test("/clmm and /farms are the not-found page", async ({ page }) => {
    await serve(page, {});
    for (const path of ["/clmm", "/farms"]) {
      await page.goto(path);
      await expect(page.getByText(NOT_FOUND)).toBeVisible();
    }
  });
});

test.describe("only swap on", () => {
  test("the swap card is back and the rest stays gone", async ({ page }) => {
    await serve(page, { swap: "on" });
    await page.goto("/");
    await expect(page.getByTestId("swap-card")).toBeVisible();
    await expect(page.getByTestId("swap-closed")).toHaveCount(0);
    await expect(page.getByTestId("order-tabs")).toHaveCount(0);
    await expect(page.getByTestId("tab-clmm")).toHaveCount(0);
    await expect(page.getByTestId("tab-farms")).toHaveCount(0);
    await page.goto("/pools");
    await expect(page.getByTestId("my-pool-trade")).toBeVisible();
    await expect(page.getByTestId("create-pool-toggle")).toHaveCount(0);
  });
});

test.describe("liquidity and farm on", () => {
  test("positions: the empty-state links come back", async ({ page }) => {
    await serve(page, { liquidity: "on", farm: "on" });
    await injectSolWallet(page, Keypair.generate());
    await page.goto("/positions");
    await connectWallet(page, "solana");
    await expect(page.getByText("No LP positions for this wallet.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Choose a pool" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Stake LP to earn RDX" })).toBeVisible();
  });
});
