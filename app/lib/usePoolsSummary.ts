"use client";

// The Pools page's rows and header totals, in one place so the Pools tiles and the swap screen's facts can never disagree.
import { useEffect, useMemo, useState } from "react";
import { useOraclePriceMap } from "@/components/UsdValue";
import { useActiveChain } from "@/lib/chains/store";
import { usePools, tvlInfo, type PoolRow } from "@/lib/usePools";
import { useAnalytics, type PoolIndex } from "@/lib/useAnalytics";
import { clmmPools, fetchClmmVaults, type ClmmConfigFlat } from "@/lib/clmm";
import { clmmTvl } from "@/lib/poolTvl.mjs";
import { clmmEntry, poolTotals, simpleEntry } from "@/lib/poolsTable.mjs";
import { useOpenClmmListed, type OpenClmmRow } from "@/lib/useOpenClmm";
import { openClmmEntry } from "@/lib/openClmm.mjs";
import { sidePrice } from "@/lib/priceByMint.mjs";
import { useFeature } from "@/components/Features";

export interface Entry {
  key: string; kind: "simple" | "clmm"; a: string; b: string; name: string; bps: number;
  tvl: number | null; vol: number | null; apr: number | null; ref: PoolRow | ClmmConfigFlat | OpenClmmRow;
  /** TVL is the PRICED value: one token has no oracle price, so the figure is partial and `unpriced` names that token. */
  partial?: boolean;
  unpriced?: string | null;
}

/** The chain's concentrated pools + vault-read TVL (USD when both symbols
 *  have a price feed; null otherwise — shown as "—", never a fake number). */
export function useClmmRows(prices: Record<string, number | null>) {
  const { chain } = useActiveChain();
  const cfgs = useMemo(() => (chain ? clmmPools(chain) : []), [chain]);
  const [tvls, setTvls] = useState<Record<string, number | null>>({});
  const p0 = prices[cfgs[0]?.symbol0 ?? ""] ?? null;
  useEffect(() => {
    if (!chain || cfgs.length === 0) return;
    let live = true;
    (async () => {
      const out: Record<string, number | null> = {};
      // One read of the site's snapshot covers every pool. A failed read leaves the value unknown ("—"), never a wrong total.
      const vaults = await fetchClmmVaults(chain).catch(() => null);
      for (const c of cfgs) {
        const v = vaults?.get(c.pool);
        const pr0 = prices[c.symbol0] ?? null, pr1 = prices[c.symbol1] ?? null;
        out[c.pool] = v ? clmmTvl({ vault0: v.vault0, vault1: v.vault1, decimals0: c.decimals0, decimals1: c.decimals1 }, pr0, pr1) : null;
      }
      if (live) setTvls(out);
    })();
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chain, cfgs, p0]);
  // settled: the vault read has answered (or there is nothing to read), so the locked total will not move again
  return { cfgs, tvls, settled: cfgs.every((c) => c.pool in tvls) };
}

/** One list for simple and concentrated rows: the header totals count exactly the rows the table shows. */
export function buildEntries(pools: PoolRow[] | null, prices: Record<string, number | null>, byPoolId: Record<number, PoolIndex>, cfgs: ClmmConfigFlat[], tvls: Record<string, number | null>): Entry[] {
  return [
    ...(pools ?? []).map((p) => {
      const info = tvlInfo(p, prices);
      return { ...simpleEntry(p, info?.usd ?? null, byPoolId[p.poolId]), partial: info?.partial ?? false, unpriced: info?.unpriced ?? null };
    }),
    ...cfgs.map((c) => clmmEntry(c, tvls[c.pool] ?? null)),
  ] as Entry[];
}

/** What the swap screen's facts read: the same totals as the Pools tiles. */
export function usePoolsSummary() {
  const { pools } = usePools({ open: true });
  const prices = useOraclePriceMap();
  const { data: analytics, byPoolId } = useAnalytics();
  const { cfgs, tvls, settled } = useClmmRows(prices);
  // The listed concentrated pools anyone created are counted exactly as the Pools page counts them.
  const open = useOpenClmmListed(useFeature("open-pools"));
  const entries = [...buildEntries(pools, prices, byPoolId, cfgs, tvls), ...open.rows.map((r) => openClmmEntry(r, (row: { mintA?: string; mintB?: string; symbolA: string; symbolB: string }, side: "A" | "B") => sidePrice(row, side, prices)) as Entry)];
  const totals = poolTotals(entries) as { tvl: number; anyTvl: boolean; unknown: number; count: number; pairs: number; partial: boolean };
  return { settled, pools, analytics, ...totals, clmm: cfgs.length > 0 };
}
