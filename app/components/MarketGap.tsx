"use client";

// "Market 93.02 USDC (pool 37% lower)": shown only when the pool's own price is more than 2 % off the oracle price of its tokens.
// Information only, nothing is blocked. A pair with no oracle price on a side shows nothing.
import { useOraclePriceMap } from "./UsdValue";
import { fmtRate, marketGap } from "@/lib/marketGap.mjs";
import { sidePrice } from "@/lib/priceByMint.mjs";

export default function MarketGap({ symbolA, symbolB, mintA, mintB, bPerA, compact = false }: { symbolA: string; symbolB: string; /** with the mints a side is priced by mint (an unconfigured token has no market price); without, by its configured symbol */ mintA?: string; mintB?: string; bPerA: number | null; /** the pool price is already on screen: say only the market */ compact?: boolean }) {
  const oracle = useOraclePriceMap();
  const sides = { symbolA, symbolB, mintA, mintB };
  const g = bPerA == null ? null : marketGap(symbolA, symbolB, bPerA, sidePrice(sides, "A", oracle) ?? NaN, sidePrice(sides, "B", oracle) ?? NaN);
  if (!g) return null;
  return (
    <div className="mkt-gap" data-testid="market-gap">
      {!compact && <>1 {g.first} = {fmtRate(g.pool)} {g.second} in this pool. </>}Market {fmtRate(g.market)} {g.second}: <b>pool {g.pct}% {g.dir}</b>.
    </div>
  );
}
