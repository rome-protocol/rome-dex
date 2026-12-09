/**
 * browse-ux.spec.ts — the browse screens: Pools, a pool's page, /clmm, Analytics, the header and the wallet menu, and the
 * pages that do not exist. /api/pools, /api/price, /api/analytics and the wallet are mocked here, so the numbers are exact and nothing
 * reaches a chain. SCREEN_SHOTS names a folder for screenshots of each screen in the three looks, at 1280 and 390 px.
 */
import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { lookShot } from "./helpers";

interface Tier { pairId: string; pairName: string; poolId: number; tier: string; bps: number; program: string; swapState: string }

async function tiers(page: Page): Promise<Tier[]> {
  const chains = (await (await page.request.get("/api/chains", { maxRetries: 3 })).json()) as { chainId: string; dex: { tiers: Tier[] } }[];
  return chains.find((x) => x.chainId === "200010")!.dex.tiers;
}

type Over = Partial<{ symbolA: string; symbolB: string; reserveA: string; reserveB: string; decimalsA: number; decimalsB: number }>;

// /api/pools from the chain's real tiers; `over[i]` changes pool i. Every other pool is 200 USDC and 1 SOL.
async function mockPools(page: Page, over: Over[] = []) {
  const ts = await tiers(page);
  await page.route((url) => url.pathname === "/api/pools", (route) => route.fulfill({
    json: {
      ok: true, snapshotAgeMs: 100,
      pools: ts.map((t, i) => ({
        pairId: t.pairId, pairName: t.pairName, poolId: t.poolId, tier: t.tier, bps: t.bps, program: t.program, swapState: t.swapState,
        reserveA: "200000000", reserveB: "1000000000", lpSupply: "400000000", feesAccruedA: "0", feesAccruedB: "0",
        decimalsA: 6, decimalsB: 9, symbolA: "USDC", symbolB: "SOL", ...(over[i] ?? {}),
      })),
    },
  }));
  return ts;
}

const gw = (price: number, extra: Record<string, unknown> = {}) => ({ price, decimals: 8, updatedAt: Math.floor(Date.now() / 1000), stale: false, source: "gateway", ...extra });
async function mockPrices(page: Page, prices: Record<string, unknown>) {
  await page.route((url) => url.pathname === "/api/price", (route) => route.fulfill({ json: { prices } }));
}

test.describe("Pools list", () => {
  test("a pool with one priced token shows its priced value (never doubled), marked partial, naming the unpriced token", async ({ page }) => {
    // tROME / SOL: 8,236 tROME and 26.29 SOL; SOL is $93, tROME has only a pool estimate (no oracle price): 26.29 x 93 = $2.4K, not twice that.
    await mockPools(page, [{ symbolA: "tROME", symbolB: "SOL", reserveA: "8236000000", reserveB: "26290000000" }]);
    await mockPrices(page, { USDC: gw(1), SOL: gw(93), ETH: gw(2281), tROME: gw(0.3, { source: "pool" }) });
    await page.goto("/pools");
    const cell = page.getByTestId("pool-row").first().getByTestId("pool-row-tvl");
    await expect(cell).toContainText("$2.4K", { timeout: 20_000 });
    await expect(cell).not.toContainText("$4.9K");
    await expect(cell).not.toContainText("≈");
    await expect(cell.getByTestId("tvl-partial")).toHaveText("partial · tROME unpriced");
    await cell.hover();
    await expect(page.getByTestId("tooltip")).toHaveText("8,236 tROME + 26.29 SOL");
    await expect(page.getByTestId("pools-tvl-partial")).toHaveText("partial");
    await page.mouse.move(0, 0);
    await lookShot(page, "browse-pools");
  });

  test("a pool name is a link: Tab reaches it, it keeps the page (no reload), and Swap opens that market", async ({ page }) => {
    const ts = await mockPools(page);
    await page.goto("/pools");
    const row = page.getByTestId("pool-row").first();
    await expect(row).toBeVisible({ timeout: 20_000 });
    const link = row.getByRole("link", { name: /\/ / });
    await expect(link).toHaveAttribute("href", /^\/pools\/\d+$/);
    await page.evaluate(() => { (window as unknown as Record<string, unknown>).__marker = 1; });
    await link.focus();
    await expect(link).toBeFocused();
    await link.press("Enter");
    await expect(page).toHaveURL(/\/pools\/\d+$/);
    expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__marker)).toBe(1); // client navigation, not a reload
    await page.goBack();
    const swap = page.getByTestId("pool-row").nth(1).getByTestId("pool-row-swap");
    const second = ts[1];
    await expect(swap).toHaveAttribute("href", `/?pair=${encodeURIComponent(second.pairId)}`);
  });

  test("the header has no fixed '+ Add liquidity' link", async ({ page }) => {
    await mockPools(page);
    await page.goto("/pools");
    await expect(page.getByTestId("pool-row").first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("link", { name: /Add liquidity/ })).toHaveCount(0);
  });

  test("search narrows the table; sort and search live in the address and survive a visit elsewhere", async ({ page }) => {
    await mockPools(page, [{ symbolA: "tROME", symbolB: "SOL" }]);
    await page.goto("/pools");
    await expect(page.getByTestId("pool-row").first()).toBeVisible({ timeout: 20_000 });
    await expect(page.locator("th[aria-sort=descending]")).toContainText("TVL"); // the default
    const all = await page.getByTestId("pool-row").count();
    await page.getByTestId("pools-search").fill("trome");
    await expect(page.getByTestId("pool-row")).toHaveCount(1);
    await expect(page).toHaveURL(/q=trome/);
    await page.getByTestId("pools-search").fill("zzzz");
    await expect(page.getByTestId("pools-no-match")).toBeVisible();
    await page.getByTestId("pools-search").fill("");
    await expect(page.getByTestId("pool-row")).toHaveCount(all);
    await page.getByTestId("sort-vol").click();
    await page.getByTestId("pools-search").fill("sol");
    await expect(page).toHaveURL(/sort=vol/);
    await page.getByTestId("tab-analytics").click();
    await expect(page).toHaveURL(/\/analytics/);
    await page.goBack();
    await expect(page.getByTestId("pools-search")).toHaveValue("sol");
    await expect(page.locator("th[aria-sort=descending]")).toContainText("Vol");
  });

  test("while loading or on an error the line sits above the rows, in our own words", async ({ page }) => {
    await page.route((url) => url.pathname === "/api/pools", (r) => r.fulfill({ status: 500, json: { ok: false, error: "RPC failed: boom" } }));
    await page.goto("/pools");
    const err = page.getByTestId("pools-error");
    await expect(err).toHaveText(/Pool data is not available right now\.\s*Try again/, { timeout: 20_000 });
    await expect(err).not.toContainText("boom");
    const e = (await err.boundingBox())!;
    const clmm = page.getByTestId("clmm-pool-row").first();
    if (await clmm.count()) expect(e.y).toBeLessThan((await clmm.boundingBox())!.y);
    await lookShot(page, "browse-pools-error");
  });

  test("APR names its window, and a dash in a concentrated row says why", async ({ page }) => {
    await mockPools(page);
    await page.goto("/pools");
    await expect(page.getByTestId("pool-row").first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("sort-apr")).toHaveText("APR");
    await page.getByTestId("sort-apr").hover();
    await expect(page.getByTestId("tooltip")).toContainText("24h fees at a yearly rate");
    const clmm = page.getByTestId("clmm-pool-row").first();
    await expect(clmm).toBeVisible({ timeout: 20_000 });
    await clmm.locator("td").nth(3).locator(".tip").hover();
    await expect(page.getByTestId("tooltip")).toHaveText("Not tracked yet for concentrated pools");
    // the "simple pools only" note is a tooltip on the figure, not a line under it
    await page.locator(".pools-stats .stat").nth(1).locator(".tip").hover();
    await expect(page.getByTestId("tooltip")).toHaveText("Simple pools only");
  });

  test("a concentrated row names the pair like the simple rows: the quote token last", async ({ page }) => {
    await mockPools(page);
    await page.goto("/pools");
    await expect(page.getByTestId("clmm-pool-row").first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("clmm-pool-row").first()).toContainText("SOL / USDC");
    await expect(page.getByTestId("pool-row").first()).toContainText("SOL / USDC");
  });

  test("old prices and missing prices are said above the figures", async ({ page }) => {
    await mockPools(page);
    const old = Math.floor(Date.now() / 1000) - 6 * 60;
    await mockPrices(page, { USDC: gw(1, { stale: true, updatedAt: old }), SOL: gw(93, { stale: true, updatedAt: old }), ETH: null });
    await page.goto("/pools");
    await expect(page.getByTestId("price-notice")).toHaveText("Prices last updated 6 min ago.", { timeout: 20_000 });
    await page.unroute((url) => url.pathname === "/api/price");
    await mockPrices(page, { USDC: null, SOL: null, ETH: null });
    await page.goto("/pools");
    await expect(page.getByTestId("price-notice")).toHaveText("USD values are not available right now.", { timeout: 20_000 });
    await page.unroute((url) => url.pathname === "/api/price");
    await mockPrices(page, { USDC: gw(1), SOL: gw(93), ETH: gw(2281) });
    await page.goto("/pools");
    await expect(page.getByTestId("pool-row").first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("price-notice")).toHaveCount(0);
  });
});

test.describe("A pool's page", () => {
  test("a pool far from the market says so; Swap opens the pair; the name puts the quote token last", async ({ page }) => {
    // USDC / SOL at 59 USDC per SOL, against SOL at $93.02
    const ts = await mockPools(page, [{ reserveA: "5900000000", reserveB: "100000000000" }]);
    await mockPrices(page, { USDC: gw(1), SOL: gw(93.02), ETH: gw(2281) });
    await page.goto(`/pools/${ts[0].poolId}`);
    await expect(page.getByRole("heading", { level: 2 })).toContainText("SOL / USDC", { timeout: 20_000 });
    const gap = page.getByTestId("market-gap");
    await expect(gap).toContainText("1 SOL = 59 USDC in this pool. Market 93.02 USDC: pool 37% lower.");
    await expect(page.getByTestId("pool-swap")).toHaveAttribute("href", `/?pair=${encodeURIComponent(ts[0].pairId)}`);
    await lookShot(page, "browse-pool-page");
  });

  test("a pool at the market price shows no gap line", async ({ page }) => {
    const ts = await mockPools(page, [{ reserveA: "93020000", reserveB: "1000000000" }]);
    await mockPrices(page, { USDC: gw(1), SOL: gw(93.02), ETH: gw(2281) });
    await page.goto(`/pools/${ts[0].poolId}`);
    await expect(page.getByTestId("pool-chart")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("market-gap")).toHaveCount(0);
  });

  test("an unknown pool says so in plain words, with the way back", async ({ page }) => {
    await mockPools(page);
    await page.goto("/pools/abc");
    await expect(page.getByText("This pool does not exist.")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/tier id/)).toHaveCount(0);
    await expect(page.getByRole("link", { name: /Back to pools/ })).toBeVisible();
    await lookShot(page, "browse-pool-missing");
  });
});

test.describe("Concentrated pool page", () => {
  test("a pool that is not there says so and shows the first pool", async ({ page }) => {
    await page.goto("/clmm?pool=notapool");
    await expect(page.getByTestId("clmm-unknown-pool")).toHaveText(/That pool was not found/, { timeout: 20_000 });
    await expect(page.getByTestId("clmm-pool-card")).toContainText("Pool ·");
    await expect(page.getByTestId("clmm-pool-card")).not.toContainText("Select");
    expect(page.url()).not.toContain("notapool");
    await lookShot(page, "browse-clmm-bad-pool");
  });

  test("the price reads '1 first = N second'", async ({ page }) => {
    await page.goto("/clmm");
    await expect(page.getByTestId("clmm-price")).toHaveText(/^1 \S+ = [\d,.]+ \S+$/, { timeout: 20_000 });
  });
});

test.describe("Pages that do not exist", () => {
  test("an unknown address shows the app's own page with a way to Swap", async ({ page }) => {
    await page.goto("/no-such-page");
    await expect(page.getByTestId("not-found")).toContainText("Page not found");
    await expect(page).toHaveTitle(/Page not found/);
    await page.getByTestId("not-found-home").click();
    await expect(page).toHaveURL(/\/$/);
  });

  test("the page keeps the app's colours: no browser-default white page", async ({ page }) => {
    await page.goto("/no-such-page");
    await expect(page.getByTestId("not-found")).toBeVisible();
    const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(bg).not.toBe("rgb(255, 255, 255)");
    await lookShot(page, "browse-not-found");
  });
});

test.describe("Analytics", () => {
  const NOW = Math.floor(Date.now() / 1000);
  const days = (f: (i: number) => number | null) => Array.from({ length: 30 }, (_, i) => f(i));
  const DATA = {
    ok: true,
    pools: [{ poolId: 30, tvlUsd: 8000, volumeUsd24h: 100, feesUsd24h: 0.3, aprPct: 5, dailyVolumeUsd: days(() => 10) }],
    totals: { tvlUsd: 8000, concentratedTvlUsd: 570, volumeUsd24h: 1200, volumeUsd7d: 8400, volumeUsd30d: 31_000, volumeUsdAll: 31_000, feesUsd24h: 3.6, feesUsd7d: 25.2, feesUsd30d: 93, feesUsdAll: 93, swapCount: 120 },
    dailyVolumeUsd: days(() => 800), dailyFeesUsd: days(() => 1), dailyTvlUsd: days((i) => (i < 5 ? null : 7000 + i * 30)),
    laneSplit: null,
    recent: [
      { time: NOW - 180, poolId: 30, pair: "USDC / SOL", tier: "0.30%", kind: "swap", lane: "solana", status: "success", amountA: 10, symbolA: "USDC", amountB: 0.054, symbolB: "SOL", usdValue: 128.43, trader: "HKQM…Zmw7", signature: "sig1", evmTxHash: null },
      { time: NOW - 400, poolId: 31, pair: "tROME / SOL", tier: "0.30%", kind: "swap", lane: "evm", status: "success", amountA: 1000, symbolA: "tROME", amountB: 3, symbolB: "SOL", usdValue: null, trader: "0x2446…8764", signature: "sig2", evmTxHash: "0xabc" },
    ],
    indexedThrough: null, indexedSinceBlockTime: NOW - 86_400 * 30, truncated: false, generatedAt: NOW,
  };

  test("a row shows what it was worth and links its pool; the TVL tile counts concentrated pools too", async ({ page }) => {
    await page.route("**/api/analytics*", (r) => r.fulfill({ status: 200, json: DATA }));
    await page.goto("/analytics");
    await expect(page.getByTestId("tvl-now")).toHaveText("$8.6K", { timeout: 20_000 }); // 8,000 + 570
    await expect(page.getByTestId("tvl-chart-note")).toHaveText("Chart: simple pools");
    const rows = page.getByTestId("activity-row");
    await expect(rows.first().getByTestId("activity-usd")).toHaveText("$128.43");
    await expect(rows.nth(1).getByTestId("activity-usd")).toHaveText("—");
    await expect(rows.first().getByTestId("activity-pool")).toHaveAttribute("href", "/pools/30");
    await expect(rows.first().getByTestId("activity-pool")).toHaveText("SOL / USDC");
    await lookShot(page, "browse-analytics");
  });

  test("a server with no database says analytics is not available here, not 'No trades yet'", async ({ page }) => {
    await page.route("**/api/analytics*", (r) => r.fulfill({ status: 503, json: { ok: false, error: "x", noDatabase: true } }));
    await page.goto("/analytics");
    await expect(page.getByTestId("analytics-unavailable")).toContainText("Analytics is not available on this network yet.", { timeout: 20_000 });
    await expect(page.getByText("No trades yet")).toHaveCount(0);
    await lookShot(page, "browse-analytics-unavailable");
  });

  test("a network with no trades still says 'No trades yet'", async ({ page }) => {
    await page.route("**/api/analytics*", (r) => r.fulfill({ status: 200, json: { ...DATA, totals: { ...DATA.totals, swapCount: 0 }, recent: [] } }));
    await page.goto("/analytics");
    await expect(page.getByTestId("no-trades")).toBeVisible({ timeout: 20_000 });
  });
});

// ---- the header and the wallet menu ---------------------------------------------------------------------------------
const MM = "0x1111222233334444555566667777888899990000";
async function evmWallet(page: Page, opts: { accountsDelayMs?: number; failSwitch?: boolean; remembered?: boolean } = {}) {
  await page.addInitScript(({ eoa, o }) => {
    const w = window as unknown as Record<string, unknown>;
    w.__switchCalls = 0;
    const provider = {
      request: async ({ method }: { method: string }) => {
        if (method === "eth_accounts" && o.accountsDelayMs) await new Promise((r) => setTimeout(r, o.accountsDelayMs));
        if (method === "eth_requestAccounts" || method === "eth_accounts") return [eoa];
        if (method === "eth_chainId") return "0x1";
        if (method === "wallet_switchEthereumChain") {
          w.__switchCalls = (w.__switchCalls as number) + 1;
          if (o.failSwitch) throw Object.assign(new Error("User rejected the request."), { code: 4001 });
          return null;
        }
        return null;
      },
      on: () => {}, removeListener: () => {},
    };
    window.addEventListener("eip6963:requestProvider", () => {
      window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: { info: { uuid: "mm", name: "MetaMask", icon: "data:image/svg+xml,<svg/>", rdns: "io.metamask" }, provider } }));
    });
    w.ethereum = provider;
    if (o.remembered) localStorage.setItem("rome-dex:wallet", JSON.stringify({ kind: "evm", id: "io.metamask" }));
  }, { eoa: MM, o: opts });
}

test.describe("Header and wallet", () => {
  test("a one-network deployment names the network, as a test network", async ({ page }) => {
    await page.route("**/api/chains", async (r) => {
      const real = (await (await r.fetch({ maxRetries: 3 })).json()) as unknown[];
      await r.fulfill({ json: [real.find((c) => (c as { chainId: string }).chainId === "200010")] });
    });
    await page.goto("/");
    await expect(page.getByTestId("network-chip")).toHaveText("Hadrian testnet", { timeout: 20_000 });
    await expect(page.getByTestId("chain-switcher")).toHaveCount(0);
  });

  test("a remembered wallet that is still being restored shows a grey placeholder, not 'Connect wallet'; Positions does not say 'Connect a wallet'", async ({ page }) => {
    await evmWallet(page, { remembered: true, accountsDelayMs: 2500 });
    await page.goto("/positions");
    await expect(page.getByTestId("wallet-pending")).toBeVisible();
    await expect(page.getByTestId("connect-wallet")).toHaveCount(0);
    await expect(page.getByText("Connect a wallet to see your positions.")).toHaveCount(0);
    await expect(page.getByTestId("wallet-account")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("wallet-pending")).toHaveCount(0);
  });

  test("with no remembered wallet the button shows at once", async ({ page }) => {
    await page.goto("/positions");
    await expect(page.getByTestId("connect-wallet")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("Connect a wallet to see your positions.")).toBeVisible();
    await lookShot(page, "browse-positions-no-wallet");
  });

  test("Change wallet opens the chooser even with one wallet, marks the connected one and says what connecting another does", async ({ page }) => {
    await evmWallet(page);
    await page.goto("/");
    await page.getByTestId("connect-wallet").click(); // one wallet: connects directly
    await page.getByTestId("wallet-account").click();
    await page.getByTestId("wallet-change").click();
    await expect(page.getByTestId("wallet-chooser")).toBeVisible();
    await expect(page.getByTestId("wallet-option-evm-io.metamask")).toContainText("Connected");
    await expect(page.getByTestId("wallet-chooser-note")).toHaveText("Connecting another wallet disconnects this one.");
    await lookShot(page, "browse-wallet-chooser");
  });

  test("a wallet that stays on another network: the menu says so and Switch network asks again", async ({ page }) => {
    await evmWallet(page, { failSwitch: true });
    await page.goto("/");
    await page.getByTestId("connect-wallet").click();
    await expect(page.getByTestId("network-issue-dot")).toBeVisible({ timeout: 15_000 });
    await page.getByTestId("wallet-account").click();
    await expect(page.getByTestId("network-issue")).toContainText("Your wallet is on another network");
    const before = await page.evaluate(() => (window as unknown as { __switchCalls: number }).__switchCalls);
    await page.getByTestId("network-switch").click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __switchCalls: number }).__switchCalls)).toBeGreaterThan(before);
    await lookShot(page, "browse-network-issue");
  });

  test("a wallet that switches without a fuss shows no network line", async ({ page }) => {
    await evmWallet(page);
    await page.goto("/");
    await page.getByTestId("connect-wallet").click();
    await page.getByTestId("wallet-account").click();
    await expect(page.getByTestId("account-menu")).toBeVisible();
    await expect(page.getByTestId("network-issue")).toHaveCount(0);
  });

  test("on a phone the header controls draw at 36 px but take a 44 px touch", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    for (const id of ["menu-button", "connect-wallet"]) {
      const el = page.getByTestId(id);
      await expect(el).toBeVisible({ timeout: 15_000 });
      const box = (await el.boundingBox())!;
      expect(Math.round(box.height)).toBe(36);
      const hit = await el.evaluate((n) => getComputedStyle(n, "::before").height);
      expect(hit).toBe("44px");
    }
  });
});
