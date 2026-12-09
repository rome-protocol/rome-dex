// Test fixture: a chain whose ROME token has no oracle feed and is priced from one named pool (chains.yaml `pricing.poolPrices`).
// Not a real chain: the repo's chains.yaml has no ROME entry until a ROME mint exists.
import { normalizeChains } from "../chains/core.mjs";

export const FIX = {
  program: "6uGAEN6UJgJUcDoUNHtGQoGwcSRSx4nEBtsYtfkhyaey",
  rome: "H9Z5sSeYEDNeBSHnmZftkwuaRVVLhbRhwyMF3Ah6YYob",
  usdc: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  sol: "So11111111111111111111111111111111111111112",
  namedPool: "2krxPtrJCAghMFFn8roLm7cUxXHG242k7bgVHZBwPSvK", // ROME / USDC, the pool that sets ROME's price
  deepPool: "9zod7AYEDVTr1goUP4Kpsrf3Yqse3YDgW7ALRocEG8WR", // ROME / SOL, any other pool
};

const tier = (pairId, swapState, mintA, mintB, symbols, decimalsA, decimalsB) => ({ pairId, swapState, mintA, mintB, symbols, decimalsA, decimalsB });

export const poolSetRaw = (over = {}) => ({
  chainId: "999001", name: "PoolSetFixture", evmRpc: "https://evm.invalid/", solanaRpc: "https://sol.invalid/", solanaCluster: "devnet",
  explorerBase: "https://explorer.invalid/tx", romeEvmProgramId: "RomeEvm1111111111111111111111111111111111111",
  oracle: { feeds: { "SOL/USD": "0x0000000000000000000000000000000000000063", "USDC/USD": "0x0000000000000000000000000000000000000001" } },
  dex: {
    dexProgram: FIX.program,
    tiers: [
      tier("ROME-USDC", FIX.namedPool, FIX.rome, FIX.usdc, { A: "ROME", B: "USDC" }, 9, 6),
      tier("ROME-SOL", FIX.deepPool, FIX.rome, FIX.sol, { A: "ROME", B: "SOL" }, 9, 9),
    ],
  },
  pricing: { poolPrices: [{ mint: FIX.rome, pool: FIX.namedPool, minDepthUsd: 1000, twapSeconds: 0 }] },
  ...over,
});

/** The normalized chain entry, as the app and the indexer read it. */
export const poolSetChain = (over) => normalizeChains({ chains: [poolSetRaw(over)] })[0];
