"use client";

// Add and Remove liquidity on a pool anyone created (an open pool), on its page, its "Pools you created" row and its Show all row. It is the existing liquidity panel
// (LiquidityPanel) pointed at THAT pool: the pinned config is derived from the pool's own entry (lib/openLiquidity.mjs openPoolOf), the numbers are a live read of its
// accounts, and an Add of a pool that is not listed, or has a tagged token, goes through a review (lib/openPoolPage.mjs addReviewOf). Remove never does.
// A Token-2022 pool shows "Not supported". Off when the liquidity switch is off, as for every liquidity control; open pools exist only with the open-pools switch on.
import { useMemo } from "react";
import LiquidityPanel from "@/components/LiquidityPanel";
import { useFeature } from "@/components/Features";
import { useActiveChain } from "@/lib/chains/store";
import { useOpenReserves } from "@/lib/openPoolLive";
import { openPoolOf } from "@/lib/openLiquidity.mjs";
import { addReviewOf, liquidityWhy, findOpenRow } from "@/lib/openPoolPage.mjs";
import { useOpenPoolEntry } from "@/components/OpenPoolTrade";
import { usePools, type PoolRow } from "@/lib/usePools";
import { useUnlistedPool } from "@/lib/useUnlistedPools";
import type { MyPool } from "@/lib/myPools";

type Mode = "add" | "remove";

// The pool as the liquidity panel names it. Its numbers are not these (an open pool's are read live); the panel needs only the identity.
function panelRow(entry: MyPool): PoolRow {
  return {
    pairId: `open:${entry.pool}`, pairName: `${entry.symbolA} / ${entry.symbolB}`, poolId: 0, tier: entry.tier, bps: entry.feeBps, program: entry.program, swapState: entry.pool,
    reserveA: "0", reserveB: "0", lpSupply: "0", feesAccruedA: "0", feesAccruedB: "0", decimalsA: entry.decimalsA, decimalsB: entry.decimalsB, symbolA: entry.symbolA, symbolB: entry.symbolB,
    source: "open", mintA: entry.mintA, mintB: entry.mintB,
  };
}

/** `row`: the pool's row of the pools list (null: not known, as for a pool made on this device that the book does not hold yet). */
function Core({ row, entry, mode }: { row: PoolRow | null; entry: MyPool; mode?: Mode }) {
  const liquidityOn = useFeature("liquidity");
  const { chain } = useActiveChain();
  const why = liquidityWhy(row, chain?.dex.dexProgram);
  const pinned = useMemo(() => { try { return openPoolOf(entry); } catch { return null; } }, [entry]);
  const live = useOpenReserves(entry, chain?.solanaRpc, liquidityOn && !why && pinned !== null);
  const panel = useMemo(() => panelRow(entry), [entry]);
  if (!liquidityOn) return null;
  if (why) return <div className="sub" data-testid="open-pool-no-liquidity">Not supported · {why}</div>;
  if (!pinned) return <div className="sub" data-testid="open-pool-no-liquidity">Not supported · Pool not read</div>;
  return (
    <LiquidityPanel pool={panel} initialMode={mode}
      open={{ pinned, reserves: live.reserves, error: live.error, readFresh: live.read, review: addReviewOf(row) }} />
  );
}

/** The pool of a row of the pools list (its page, a Show all row). */
export default function OpenLiquidity({ row, mode }: { row: PoolRow; mode?: Mode }) {
  const entry = useOpenPoolEntry(row);
  if (!entry) return null;
  return <Core row={row} entry={entry} mode={mode} />;
}

/**
 * The pool of a "Pools you created" entry. The entry has no listing, so the pool's row is looked up: among the listed rows of the pools list, else by its address
 * (the unlisted pool lookup). Until it is found the review is the safe one (not listed, no token facts); a pool the book does not hold at all stays at that.
 */
export function OpenLiquidityForEntry({ entry, mode }: { entry: MyPool; mode?: Mode }) {
  const { pools } = usePools({ open: true });
  const listed = findOpenRow(pools, entry.pool) as PoolRow | undefined;
  const search = useUnlistedPool(entry.pool, !!pools && !listed);
  const row = listed ?? search.row ?? null;
  if (!pools || (!row && !search.done && !search.error)) return <div className="sub" data-testid="open-liquidity-loading">Reading the pool…</div>;
  return <Core row={row} entry={entry} mode={mode} />;
}
