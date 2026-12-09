"use client";

// useMarketPrice — the market price of token B per token A for the create forms, from the app's own /api/price
// (UsdValue.tsx usePrice). Only a CONFIGURED token (its mint is on the chain's token list) is priced: a pasted mint whose
// on-chain symbol happens to read "SOL" is not SOL. Nothing blocks on a missing price: ratio is null and `unpriced` names
// the tokens with none.

import { usePrice } from "@/components/UsdValue";
import { marketRatio, oracleRatio } from "@/lib/startPrice.mjs";
import type { KnownToken } from "@/lib/knownTokens";
import type { Picked } from "@/components/TokenPick";

export interface MarketPrice {
  /** token B per token A at the market; null unless both have a price. */
  ratio: number | null;
  /** token B per token A at the ORACLE: null unless both tokens have an oracle price (a price estimated from a pool is not one). The create review's warning uses this. */
  oracle: number | null;
  /** symbols of the picked tokens that have no market price. */
  unpriced: string[];
  stale: boolean;
}

export function useMarketPrice(a: Picked, b: Picked, _tokens: KnownToken[]): MarketPrice {
  // By mint: usePrice prices a mint only when the chain configures it, so a pasted mint that reads "SOL" has no price.
  const pa = usePrice(a.mint), pb = usePrice(b.mint);
  const ua = pa?.price ?? null, ub = pb?.price ?? null;
  const unpriced = [a.mint && !(ua != null && ua > 0) ? a.symbol : "", b.mint && !(ub != null && ub > 0) ? b.symbol : ""].filter(Boolean);
  return { ratio: marketRatio(ua, ub), oracle: oracleRatio(pa, pb), unpriced, stale: !!(pa?.stale || pb?.stale) };
}
