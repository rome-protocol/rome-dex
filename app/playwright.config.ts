import { defineConfig, devices } from "@playwright/test";
import path from "node:path";
import { FEATURES } from "./lib/features.mjs";
import { HOST_RESOLVER_RULE } from "./e2e/hermetic";
import { writeE2eChains } from "./e2e/chainsFile";

const FEATURE_NAMES = FEATURES.map((f) => f.name);

// Base URL is overridable (E2E_BASE_URL) so the suite can run against a fresh
// server on an alternate port without clobbering another running instance.
// Default stays :3200.
const BASE_URL = process.env.E2E_BASE_URL || "http://localhost:3200";

// The stub suite is hermetic: nothing the browser or the dev server does may leave this machine (e2e/hermetic.ts, scripts/offline-guard.mjs). Both guards write what they refuse to
// this file, which the dev server, every worker and the teardown share (set before any of them starts). A run against a real server (E2E_REUSE_SERVER=1, the @onchain specs) is not hermetic.
const HERMETIC = process.env.E2E_REUSE_SERVER !== "1";
process.env.E2E_OUTSIDE_LOG ??= path.resolve(__dirname, ".hermetic", "outside-requests.jsonl");
// The stub suite runs on chains.yaml plus the e2e-only fixture chain (lib/fixtures/fixture-chains.yaml); a run against a real server (E2E_REUSE_SERVER=1) keeps that server's own chains.
if (HERMETIC) process.env.CHAINS_CONFIG_FILE ??= writeE2eChains();

export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/global-setup.ts",
  globalTeardown: "./e2e/global-teardown.ts",
  fullyParallel: false, // tests share a live pool — serialize to avoid nonce races
  retries: 1,
  timeout: 60_000,
  // A page the dev server serves for the first time, or a client navigation that has to fetch its route's chunk, takes seconds on a loaded runner; the
  // default 5 s expect deadline then ends a wait the page would have met. Every wait still fails when its condition never comes.
  expect: { timeout: 15_000 },
  reporter: [["line"], ["html", { open: "never" }]],

  use: {
    baseURL: BASE_URL,
    headless: true,
    // Give real on-chain calls up to 120s
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: "on-first-retry",
    // Chromium cannot resolve any host but this machine: a request that slips past the context guard (e2e/hermetic.ts) still cannot go out.
    launchOptions: HERMETIC ? { args: [HOST_RESOLVER_RULE] } : {},
  },

  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],

  webServer: {
    // Wallet-only app — no backend signer key required.
    // Solana reads come from the local stub (scripts/dev-stub.mjs), never Helius or the in-house node; the app port follows E2E_BASE_URL.
    command: "rm -rf .next && npm run dev:stub",
    url: BASE_URL,
    // Off by default: a server already on the port keeps its own env and could read Helius or the in-house node. E2E_REUSE_SERVER=1 reuses one
    // on purpose (the @onchain run); start it with the same ROME_DEX_FEATURES.
    reuseExistingServer: process.env.E2E_REUSE_SERVER === "1",
    // In CI the dev server's own log (which route it compiled, when, and any error) goes into the job log beside the failing test.
    stdout: process.env.CI ? "pipe" : "ignore",
    stderr: "pipe",
    timeout: 120_000,
    // Every feature switch on, so the specs keep testing the whole UI (lib/features.mjs). "theme" is the one exception: it restyles every
    // screen, so it stays off (the look the DEX has today) unless E2E_THEME=on asks for it. "trade-polish" is off the same way (the swap
    // card and order form as they were) unless E2E_TRADE_POLISH=on asks for it; e2e/trade-polish.spec.ts mocks /api/env and needs neither.
    // "open-pools" is off the same way (the app as it is without pools anyone creates) unless E2E_OPEN_POOLS=on asks for it: the server then serves the
    // open pools' fields and flags (there is no database in the stub, so no open pool exists in it).
    env: { DEV_PORT: new URL(BASE_URL).port || "3200", E2E_OUTSIDE_LOG: process.env.E2E_OUTSIDE_LOG as string, ROME_DEX_FEATURES: JSON.stringify(Object.fromEntries(FEATURE_NAMES.map((n) => [n, (n === "theme" && process.env.E2E_THEME !== "on") || (n === "trade-polish" && process.env.E2E_TRADE_POLISH !== "on") || (n === "open-pools" && process.env.E2E_OPEN_POOLS !== "on") ? "off" : "on"]))) },
  },
});
