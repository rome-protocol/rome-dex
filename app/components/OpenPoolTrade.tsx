"use client";

// The inline trade of a pool anyone created, on its /pools row and its page: the existing live-read panel (TradeMyPool: the pool is read through /rpc, on both lanes).
// A pool shown only under Show all (not listed), or one with a tagged token (a listed look-alike), goes through the review with "Swap anyway", as on the swap card. A pool that cannot be traded now (Token-2022, tokens not read yet)
// shows its reason and no control. Off when the swap switch is off, as for every trade control.
import { useMemo } from "react";
import TradeMyPool from "@/components/TradeMyPool";
import { useFeature } from "@/components/Features";
import { useActiveChain } from "@/lib/chains/store";
import { myPoolOf, needsReview, tradeWhy } from "@/lib/openPoolPage.mjs";
import type { PoolRow } from "@/lib/usePools";
import type { MyPool } from "@/lib/myPools";

export function useOpenPoolEntry(row: PoolRow | undefined): MyPool | null {
  return useMemo(() => (row ? (myPoolOf(row) as MyPool) : null), [row?.swapState, row?.program, row?.mintA, row?.mintB, row?.vaultA, row?.vaultB, row?.bps, row?.tier, row?.symbolA, row?.symbolB, row?.decimalsA, row?.decimalsB]); // eslint-disable-line react-hooks/exhaustive-deps
}

export default function OpenPoolTrade({ row }: { row: PoolRow }) {
  const { chain } = useActiveChain();
  const swapOn = useFeature("swap");
  const entry = useOpenPoolEntry(row);
  if (!swapOn || !entry) return null;
  const why = tradeWhy(row, chain?.dex.dexProgram);
  if (why) return <div className="sub" data-testid="open-pool-no-trade">Not tradeable · {why}</div>;
  return <TradeMyPool entry={entry} review={needsReview(row) ? { tokenA: row.tokenA ?? null, tokenB: row.tokenB ?? null, unlisted: row.listed === false } : undefined} />;
}
