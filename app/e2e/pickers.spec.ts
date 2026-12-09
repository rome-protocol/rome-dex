/**
 * pickers.spec.ts — the shared controls: no native <select> and no browser tooltip anywhere, the token picker window on the swap card,
 * the account menu, the wallet chooser, the one dialog frame, the chain menu and the priority-fee control. Wallets are mocks injected
 * before the app loads; nothing is signed.
 */
import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { ROUTES, connectWallet, pickChain } from "./helpers";

const EVM = "0x1111222233334444555566667777888899990000";
const SOL = "9nMkHfQ3Zq3nJvN2rGpWm4tYxD9sVqZbRcAeFuHnPkLm";
const ETH_SCRIPT = `
  window.ethereum = {
    isMetaMask: true,
    request: async ({ method }) => {
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return ['${EVM}'];
      if (method === 'eth_chainId') return '0x30D4A';
      if (method === 'net_version') return '200010';
      if (method === 'eth_maxPriorityFeePerGas' || method === 'eth_gasPrice') return '0x0';
      return null;
    }, on: () => {}, removeListener: () => {},
  };
`;
const SOL_SCRIPT = `
  window.solana = { isPhantom: true, isConnected: false,
    connect: async () => { window.solana.isConnected = true; return { publicKey: { toString: () => '${SOL}' } }; },
    disconnect: async () => { window.solana.isConnected = false; } };
`;

async function noNativeControls(page: Page) {
  expect(await page.locator("body select").count(), "a native <select>").toBe(0);
  expect(await page.locator("body [title]").count(), "a browser title tooltip").toBe(0);
}

test.describe("No native select and no browser tooltip", () => {
  for (const r of ROUTES) {
    test(`${r.name} (${r.path})`, async ({ page }) => {
      await page.goto(r.path);
      await expect(page.getByTestId("connect-wallet")).toBeVisible();
      await noNativeControls(page);
    });
  }
  test("the create and find forms", async ({ page }) => {
    await page.goto("/pools");
    await page.getByTestId("create-pool-toggle").click();
    await page.getByTestId("choose-simple").click();
    await noNativeControls(page);
    await page.getByTestId("find-pool-toggle").click();
    await expect(page.getByTestId("find-token-a")).toBeVisible();
    await noNativeControls(page);
  });
});

test.describe("The token picker window", () => {
  test("the pills open it; search, a refused address and Escape work; choosing sets the market", async ({ page }) => {
    await page.goto("/");
    await pickChain(page, "121212"); // two markets: USDC / SOL and USDC / ETH
    await expect(page.getByTestId("token-out")).toContainText("SOL");
    await page.getByTestId("token-out").click();
    const picker = page.getByTestId("token-picker");
    await expect(picker).toBeVisible();
    await expect(picker.getByRole("heading", { name: "Select token" })).toBeVisible();
    await expect(picker.getByTestId("token-picker-close")).toBeVisible();
    // Tokens that have a pool with the token on the other side (USDC): SOL and ETH. Each row has its mark and a short address.
    await expect(page.getByTestId("token-row-SOL")).toBeVisible();
    await expect(page.getByTestId("token-row-ETH")).toBeVisible();
    await expect(page.getByTestId("token-row-ETH").locator('[data-testid="token-icon"]')).toBeVisible();
    await expect(page.getByTestId("token-row-ETH")).toContainText("…");
    // Search by symbol
    await page.getByTestId("token-search").fill("et");
    await expect(page.getByTestId("token-row-SOL")).toHaveCount(0);
    await expect(page.getByTestId("token-row-ETH")).toBeVisible();
    await page.getByTestId("token-search").fill("zzz");
    await expect(page.getByTestId("token-empty")).toBeVisible();
    // Escape closes
    await page.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);
    // Choosing ETH sets the market to USDC / ETH
    await page.getByTestId("token-out").click();
    await page.getByTestId("token-row-ETH").click();
    await expect(picker).toHaveCount(0);
    await expect(page.getByTestId("token-out")).toContainText("ETH");
    await expect(page.getByTestId("token-in")).toContainText("USDC");
    await expect(page.getByTestId("market-select")).toContainText("USDC / ETH");
  });

  test("Limit: the receive chip opens the same window", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("order-tab-limit").click();
    await page.getByTestId("orders-token-dst").click();
    await expect(page.getByTestId("token-picker")).toBeVisible();
    await expect(page.getByTestId("token-row-SOL")).toBeVisible();
  });
});

test.describe("Dialogs, menus and tooltips", () => {
  test("the pair dialog and the wallet chooser share one frame: a title and a close icon top right; Escape and the icon close", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("market-select").click();
    const pair = page.getByTestId("pair-modal");
    await expect(pair.getByRole("heading", { name: "Select a pair" })).toBeVisible();
    await page.getByTestId("pair-modal-close").click();
    await expect(pair).toHaveCount(0);
    await page.getByTestId("connect-wallet").click();
    const chooser = page.getByTestId("wallet-chooser");
    await expect(chooser.getByRole("heading", { name: "Connect a wallet" })).toBeVisible();
    await expect(page.locator('[data-testid="wallet-chooser"]:focus-within')).toHaveCount(1); // the dialog takes focus in the effect that also starts listening for Escape
    await page.keyboard.press("Escape");
    await expect(chooser).toHaveCount(0);
  });

  test("no wallet in the browser: the chooser says so and offers the Install links", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("connect-wallet").click();
    await expect(page.getByTestId("wallet-chooser-empty")).toBeVisible();
    await expect(page.getByTestId("wallet-install-metamask")).toHaveAttribute("href", /metamask\.io/);
    await expect(page.getByTestId("wallet-install-phantom")).toHaveAttribute("href", /phantom/);
    await expect(page.getByTestId("wallet-install-metamask")).toHaveAttribute("target", "_blank");
  });

  test("a wallet that sent no logo gets the wallet icon, never a typed glyph", async ({ page }) => {
    await page.addInitScript(ETH_SCRIPT);
    await page.addInitScript(SOL_SCRIPT);
    await page.goto("/");
    await page.getByTestId("connect-wallet").click();
    const row = page.locator('[data-testid^="wallet-option-"]').first();
    await expect(row).toBeVisible();
    await expect(row.getByTestId("wallet-mark")).toHaveAttribute("data-fallback", "yes");
    expect(await row.textContent()).not.toMatch(/[◆◎×]/);
  });

  for (const kind of ["evm", "solana"] as const) {
    test(`the ${kind} account menu: short address, copy, explorer link, disconnect`, async ({ page }) => {
      await page.addInitScript(kind === "evm" ? ETH_SCRIPT : SOL_SCRIPT);
      await page.goto("/");
      await connectWallet(page, kind);
      await page.getByTestId("wallet-account").click();
      const menu = page.getByTestId("account-menu");
      await expect(menu).toBeVisible();
      const addr = kind === "evm" ? EVM : SOL;
      await expect(menu.getByTestId("account-address")).toHaveText(new RegExp(`^${addr.slice(0, 4)}.*…`));
      await expect(menu.getByTestId("account-copy")).toBeVisible();
      await expect(menu.getByTestId("account-explorer")).toHaveAttribute("href", new RegExp(`/address/${addr}`));
      await expect(menu.getByTestId("account-explorer")).toHaveAttribute("target", "_blank");
      await page.getByTestId("wallet-disconnect").click();
      await expect(page.getByTestId("connect-wallet")).toBeVisible();
    });
  }

  test("the chain switcher is a menu (not the system list); choosing a chain changes it", async ({ page }) => {
    await page.goto("/");
    const sw = page.getByTestId("chain-switcher");
    await expect(sw).toBeVisible();
    expect(await sw.evaluate((el) => el.tagName)).toBe("BUTTON");
    await sw.click();
    await expect(page.getByRole("menu", { name: "Chain" })).toBeVisible();
    await page.getByTestId("chain-option-121212").click();
    await expect(sw).toContainText("Esquiline");
  });

  test("the app tooltip shows on hover and says what the control does; no title attribute", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("flip-btn").hover();
    await expect(page.getByRole("tooltip")).toHaveText("Flip direction");
    await noNativeControls(page);
  });

  test("the tooltip is announced on the control it belongs to, not on its wrapper", async ({ page }) => {
    await page.goto("/");
    const flip = page.getByTestId("flip-btn");
    await expect(flip).not.toHaveAttribute("aria-describedby", /.+/);
    await flip.hover();
    const tip = page.getByRole("tooltip");
    await expect(tip).toBeVisible();
    await expect(flip).toHaveAttribute("aria-describedby", (await tip.getAttribute("id")) ?? "");
    await expect(page.locator(".tip[aria-describedby]")).toHaveCount(0);
  });

  test("Tab stays inside an open dialog, forwards and backwards", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("token-in").click();
    const dialog = page.getByTestId("token-picker");
    await expect(dialog).toBeVisible();
    const inside = () => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'));
    for (let i = 0; i < 8; i++) { await page.keyboard.press("Tab"); expect(await inside(), `Tab ${i + 1}`).toBe(true); }
    for (let i = 0; i < 8; i++) { await page.keyboard.press("Shift+Tab"); expect(await inside(), `Shift+Tab ${i + 1}`).toBe(true); }
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });

  for (const w of [360, 375, 390, 414, 1280]) {
    test(`EVM: the settings chip is read whole at ${w} px; the priority fee says Normal or Fast, gwei only inside Custom`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: 900 });
      await page.addInitScript(ETH_SCRIPT);
      await page.goto("/");
      await connectWallet(page, "evm");
      const value = page.getByTestId("swap-settings-value");
      const cut = () => value.evaluate((el) => el.scrollWidth > el.clientWidth + 0.5 || getComputedStyle(el).textOverflow === "ellipsis");
      await expect(value).toHaveText("0.5% slippage");
      expect(await cut(), "Normal cut").toBe(false);
      await page.getByTestId("swap-settings-toggle").click();
      await page.getByTestId("priority-fast").click();
      await expect(value).toHaveText("0.5% slippage · Fast");
      expect(await cut(), "Fast cut").toBe(false);
      await expect(page.getByTestId("swap-settings-popover")).not.toContainText("gwei");
      const box = await page.getByTestId("swap-settings-toggle").boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(w);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  }

  test("EVM: one settings chip with a chevron opens a small popover with the slippage and the priority fee", async ({ page }) => {
    await page.addInitScript(ETH_SCRIPT);
    await page.goto("/");
    await connectWallet(page, "evm");
    const chip = page.getByTestId("swap-settings-toggle");
    await expect(chip).toContainText("0.5% slippage");
    await expect(chip).toHaveAttribute("aria-expanded", "false");
    await chip.click();
    await expect(page.getByTestId("swap-settings-popover")).toBeVisible();
    await page.getByTestId("priority-custom").click();
    await expect(page.getByTestId("priority-custom-input")).toBeVisible();
    await page.getByTestId("priority-custom-input").fill("2");
    await expect(page.getByTestId("swap-settings-value")).toHaveText("0.5% slippage · Custom fee");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("swap-settings-popover")).toHaveCount(0);
  });
});

test.describe("No typed stand-ins for icons", () => {
  test("the swap card and the header carry no typed arrow, caret, star, gear or cross", async ({ page }) => {
    await page.addInitScript(ETH_SCRIPT);
    await page.goto("/");
    await connectWallet(page, "evm");
    const text = (await page.locator("header, .top, main, .wrap, footer").allTextContents()).join(" ");
    expect(text).not.toMatch(/[▾↗⇅★⚙◎◆×▴]/);
  });
});
