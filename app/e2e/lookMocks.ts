/**
 * lookMocks.ts — the mocked screens of the look specs: /api/env (theme on or off), /api/pools, /api/price and /api/analytics, so the figures are
 * exact and nothing reaches a chain. `setup` returns the chain's tiers.
 */
import type { Page } from "@playwright/test";
import { FEATURES } from "../lib/features.mjs";

interface Tier { pairId: string; pairName: string; poolId: number; tier: string; bps: number; program: string; swapState: string }
export const APRS = [14.2, 847.3, 51.6];

export async function setup(page: Page, scheme: "light" | "dark" | "off", opts: { analyticsDelayMs?: number; solPrice?: number } = {}) {
  await page.emulateMedia({ colorScheme: scheme === "light" ? "light" : "dark" });
  const on = scheme !== "off";
  await page.route("**/api/env", (r) => r.fulfill({ json: { features: Object.fromEntries(FEATURES.map((f: { name: string }) => [f.name, f.name === "theme" ? (on ? "on" : "off") : "on"])) } }));
  const chains = (await (await page.request.get("/api/chains", { maxRetries: 3 })).json()) as { chainId: string; dex: { tiers: Tier[] } }[];
  const ts = chains.find((x) => x.chainId === "200010")!.dex.tiers;
  await page.route((url) => url.pathname === "/api/pools", (route) => route.fulfill({
    json: {
      ok: true, snapshotAgeMs: 100,
      pools: ts.map((t) => ({
        pairId: t.pairId, pairName: t.pairName, poolId: t.poolId, tier: t.tier, bps: t.bps, program: t.program, swapState: t.swapState,
        reserveA: "2000000000000", reserveB: "10000000000000", lpSupply: "400000000", feesAccruedA: "0", feesAccruedB: "0",
        decimalsA: 6, decimalsB: 9, symbolA: "USDC", symbolB: "SOL",
      })),
    },
  }));
  const now = Math.floor(Date.now() / 1000);
  const gw = (price: number) => ({ price, decimals: 8, updatedAt: now, stale: false, source: "gateway" });
  await page.route((url) => url.pathname === "/api/price", (route) => route.fulfill({ json: { prices: { USDC: gw(1), SOL: gw(opts.solPrice ?? 200), ETH: gw(2281) } } }));
  const daily = Array.from({ length: 30 }, (_, i) => 1000 + i * 40);
  await page.route("**/api/analytics*", async (r) => {
    if (opts.analyticsDelayMs) await new Promise((ok) => setTimeout(ok, opts.analyticsDelayMs));
    await r.fulfill({
      json: {
        ok: true, generatedAt: Date.now(),
        pools: ts.map((t, i) => ({
          poolId: t.poolId, pairId: t.pairId, tier: t.tier, bps: t.bps, symbolA: "USDC", symbolB: "SOL", tvlUsd: 4_000_000, volumeUsd24h: 12_000 + i, volumeUsd7d: 1, volumeUsd30d: 2_500_000, volumeUsdAll: 1,
          feesUsd24h: 36, feesUsd7d: 1, feesUsd30d: 1, feesUsdAll: 1, aprPct: APRS[i % APRS.length], swapCount: 1, evmSwaps: 1, solSwaps: 0, evmVolumeUsd: 1, solVolumeUsd: 0, dailyVolumeUsd: daily,
        })),
        totals: { tvlUsd: 1, volumeUsd24h: 36_001, volumeUsd7d: 1, volumeUsd30d: 1, volumeUsdAll: 1, feesUsd24h: 108, feesUsd7d: 1, feesUsd30d: 1, feesUsdAll: 1, swapCount: 1 },
        dailyVolumeUsd: daily, dailyFeesUsd: daily, dailyTvlUsd: daily, laneSplit: { evmSwaps: 1, solSwaps: 0, evmVolumeUsd: 1, solVolumeUsd: 0 }, recent: [],
      },
    });
  });
  return ts;
}
