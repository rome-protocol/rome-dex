/** The facts under the swap headline, from the same totals as the Pools tiles (lib/poolsTable.mjs poolTotals). Null until everything has loaded. */
import { unpricedNote } from "./poolsTable.mjs";

export function leadFacts({ settled, pools, analytics, tvl, anyTvl, unknown, pairs, clmm, partial }) {
  if (!settled || !pools || !analytics || !anyTvl) return null;
  return {
    tvl,
    partial: partial === true,
    // pools with no price are not in the total: say so
    unpricedNote: unpricedNote(unknown),
    pairs,
    pairsLabel: pairs === 1 ? "pair" : "pairs",
    volume: analytics.totals.volumeUsd24h,
    // the 24 h volume is read from the simple pools only (a tooltip on the figure)
    volumeNote: clmm ? "Simple pools only" : null,
  };
}
