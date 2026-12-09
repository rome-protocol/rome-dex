// liveTiers.ts: the quotes of a market whose pools the site has no numbers for. An unlisted open pool is in no snapshot and in no /api/tiers answer, so the swap
// card reads its vaults and state from the chain (the app's own /rpc relay, the way a created pool is traded, lib/myPoolTrade.ts) and quotes with the pool's
// STORED fees. The answer has the shape of /api/tiers, so the card, the review and the check right before the send treat it like any other.

import { bestTier, spotPrice, type TierState } from "./quote";
import { readMyPoolState, type MyPool } from "./myPools";
import type { Pool } from "./walletActions";
import type { ChainConfig } from "./chains/types";

export interface LiveTiersAnswer {
  pairId: string;
  dir: "AtoB" | "BtoA";
  mode: "exactIn" | "exactOut";
  bestTier: string | null;
  tiers: { tier: string; bps: number; swapState: string; spotPrice: number; amountIn: string | null; amountOut: string | null; feePaid: string | null; isBest: boolean; source: "open" }[];
  decimalsA: number;
  decimalsB: number;
}

const entryOf = (p: Pool): MyPool => ({
  kind: "simple", pool: p.swapState.toBase58(), program: p.program.toBase58(), mintA: p.mintA.toBase58(), mintB: p.mintB.toBase58(),
  symbolA: p.symbolA, symbolB: p.symbolB, decimalsA: p.decimalsA, decimalsB: p.decimalsB,
  vaultA: p.vaultA.toBase58(), vaultB: p.vaultB.toBase58(), feeBps: p.bps, tier: p.tier, createdSig: "", createdAt: 0,
});

/** Quotes of `pools` (the tiers of one market) for a raw amount, from live reserves. A pool that cannot be read, or holds nothing, has no figures. */
export async function liveTiers(chain: ChainConfig, pools: Pool[], dir: "AtoB" | "BtoA", mode: "exactIn" | "exactOut", raw: bigint): Promise<LiveTiersAnswer> {
  const states = await Promise.all(pools.map(async (p) => ({ p, s: await readMyPoolState(entryOf(p), chain.solanaRpc) })));
  const readable = states.filter(({ s }) => s.fees !== null && s.reserveA > 0n && s.reserveB > 0n);
  const oriented = readable.map(({ p, s }) => {
    const [reserveIn, reserveOut] = dir === "AtoB" ? [s.reserveA, s.reserveB] : [s.reserveB, s.reserveA];
    return { tier: p.tier, bps: p.bps, swapState: p.swapState.toBase58(), fees: s.fees!, reserveIn, reserveOut, spot: spotPrice({ reserveIn, reserveOut }) } as TierState & { bps: number; spot: number };
  });
  const { best, quotes } = bestTier({ amountIn: mode === "exactIn" ? raw : undefined, amountOut: mode === "exactOut" ? raw : undefined, tiers: oriented });
  const bestState = best?.swapState ?? null;
  const first = pools[0];
  return {
    pairId: first?.pairId ?? "", dir, mode, bestTier: best?.tier ?? null,
    tiers: pools.map((p) => {
      const key = p.swapState.toBase58();
      const o = oriented.find((x) => x.swapState === key);
      const q = quotes.find((x) => x.swapState === key)?.quote ?? null;
      return {
        tier: p.tier, bps: p.bps, swapState: key, spotPrice: o?.spot ?? 0,
        amountIn: q ? q.amountIn.toString() : null, amountOut: q ? q.amountOut.toString() : null, feePaid: q ? q.feePaid.toString() : null,
        isBest: key === bestState, source: "open" as const,
      };
    }),
    decimalsA: first?.decimalsA ?? 6, decimalsB: first?.decimalsB ?? 9,
  };
}
