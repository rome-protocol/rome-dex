"use client";

// UsdValue — renders a USD value next to a token amount, but ONLY when the
// token symbol has a live oracle feed. For the test A/B pool (no feed) it
// renders nothing (graceful absence) — USD lights up automatically once the
// real wUSDC/wSOL pool is active (symbols USDC/SOL → feeds exist).
//
// `usePrices` fetches /api/price?symbols=… once per symbol set and refreshes.
// Feed-less symbols come back null; UsdValue then renders null.

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { tiersOf } from "@/lib/walletActions";
import { useActiveChain } from "@/lib/chains/store";
import { Tip } from "@/components/Tooltip";
import { fmtUsd } from "@/lib/usd.mjs";
import { countsAsPriced } from "@/lib/poolPrice.mjs";
import { configuredMintSymbols, priceEntryForMint, withMintKeys } from "@/lib/priceByMint.mjs";

export interface PriceEntry {
  price: number | null;
  decimals: number | null;
  updatedAt: number | null;
  stale: boolean | null;
  /** "pool": no oracle feed, so an estimate from the deepest pool that pairs the token with a priced one; "pool-set": the chain's named pool prices it
   *  (chains.yaml pricing.poolPrices), which counts as priced (lib/poolPrice.mjs). */
  source?: "pyth" | "gateway" | "pool" | "pool-set" | null;
}
type PriceMap = Record<string, PriceEntry | null>;

const PriceContext = createContext<PriceMap>({});
// The chain's configured tokens, mint -> symbol: the only mints that have a price (lib/priceByMint.mjs). A price follows the MINT, never a symbol a token calls itself.
const MintSymbolsContext = createContext<Map<string, string>>(new Map());
// Whether the first answer of /api/price has come (a failed read counts: "no prices" is then a fact to say, not a wait).
const PriceLoadedContext = createContext(false);

// Provider: fetches USD prices for the given symbols plus every token of the chain's pools, and refreshes on an interval. The server
// (/api/price) answers with the oracle price, or for a token with no feed an estimate from a pool (lib/poolPrice.mjs, the one rule).
export function PriceProvider({ symbols, children }: { symbols: string[]; children: React.ReactNode }) {
  const { chain, chainId } = useActiveChain();
  const [prices, setPrices] = useState<PriceMap>({});
  const [loaded, setLoaded] = useState(false);
  const feedSymbols = useMemo(() => {
    const all = new Set(symbols);
    for (const t of chain ? tiersOf(chain, []) : []) { if (t.symbolA) all.add(t.symbolA); if (t.symbolB) all.add(t.symbolB); }
    return Array.from(all);
  }, [symbols, chain]);
  const key = feedSymbols.slice().sort().join(",");

  const load = useCallback(async () => {
    if (!key || !chainId) { setPrices({}); return; }
    try {
      const res = await fetch(`/api/price?symbols=${encodeURIComponent(key)}&chain=${chainId}`, { cache: "no-store" });
      const data = await res.json();
      if (data?.prices) setPrices(data.prices as PriceMap);
    } catch { /* leave last-known prices */ }
    setLoaded(true);
  }, [key, chainId]);

  useEffect(() => {
    load();
    const id = setInterval(load, 30_000);
    return () => clearInterval(id);
  }, [load]);

  const mintSymbols = useMemo(() => configuredMintSymbols(chain) as Map<string, string>, [chain]);
  return <PriceContext.Provider value={prices}><MintSymbolsContext.Provider value={mintSymbols}><PriceLoadedContext.Provider value={loaded}>{children}</PriceLoadedContext.Provider></MintSymbolsContext.Provider></PriceContext.Provider>;
}

/**
 * The price of a token by its MINT. Only a token the chain configures is priced (through the symbol the chains file gives that mint): a token that
 * calls itself "USDC" on another mint gets none, and so does a mint with no known token (null). No price from the server → null (graceful, no USD).
 */
export function usePrice(mint: string | null | undefined): PriceEntry | null {
  const map = useContext(PriceContext);
  const mintSymbols = useContext(MintSymbolsContext);
  return priceEntryForMint(map, mintSymbols, mint);
}

/** Every known price as a number (oracle, or the pool estimate for a token without a feed), by symbol and by configured mint: one rule for every screen. */
export function usePriceMap(): Record<string, number | null> {
  const map = useContext(PriceContext);
  const mintSymbols = useContext(MintSymbolsContext);
  return useMemo(() => {
    const out: Record<string, number | null> = {};
    for (const [k, v] of Object.entries(withMintKeys(map, mintSymbols) as PriceMap)) out[k] = v?.price ?? null;
    return out;
  }, [map, mintSymbols]);
}

/** Priced tokens only (oracle, or the chain's named pool; the generic pool estimate is null here): what a pool's TVL is built from. Keyed by symbol AND by configured mint; a pool row that
 *  carries its mints is priced by mint (lib/priceByMint.mjs sidePrice), so an unconfigured mint never meets a price. */
export function useOraclePriceMap(): Record<string, number | null> {
  const map = useContext(PriceContext);
  const mintSymbols = useContext(MintSymbolsContext);
  return useMemo(() => {
    const out: Record<string, number | null> = {};
    for (const [k, v] of Object.entries(withMintKeys(map, mintSymbols) as PriceMap)) out[k] = countsAsPriced(v) ? v!.price : null;
    return out;
  }, [map, mintSymbols]);
}

/** The state of the oracle prices, for the one line above the figures: "loading", "ok", "stale" (with the oldest update, in seconds) or "none". */
export function usePriceStatus(): { state: "loading" | "ok" | "stale" | "none"; updatedAt: number | null } {
  const map = useContext(PriceContext);
  const loaded = useContext(PriceLoadedContext);
  return useMemo(() => {
    if (!loaded) return { state: "loading" as const, updatedAt: null };
    const oracle = Object.values(map).filter(countsAsPriced);
    if (oracle.length === 0) return { state: "none" as const, updatedAt: null };
    const old = oracle.filter((v) => v?.stale);
    if (old.length === 0) return { state: "ok" as const, updatedAt: null };
    const times = old.map((v) => v?.updatedAt).filter((t): t is number => typeof t === "number");
    return { state: "stale" as const, updatedAt: times.length ? Math.min(...times) : null };
  }, [map, loaded]);
}

// Convert a raw smallest-unit amount to a Number of whole tokens.
function rawToNumber(raw: string | bigint | null | undefined, decimals: number): number | null {
  if (raw == null || raw === "") return null;
  try {
    const n = typeof raw === "bigint" ? raw : BigInt(raw);
    return Number(n) / 10 ** decimals;
  } catch { return null; }
}

export { fmtUsd };

// Render "$X.XX" for a token amount, or null when the token (by its MINT) has no price / no
// amount. Always carries data-testid="usd-value" when it renders.
export default function UsdValue({
  mint,
  rawAmount,
  decimals,
  className,
  block,
}: {
  mint: string | null | undefined;
  rawAmount: string | bigint | null | undefined;
  decimals: number;
  className?: string;
  block?: boolean; // the figure sits on its own line (the tooltip wrapper must not be inline)
}) {
  const p = usePrice(mint);
  if (!p || p.price == null) return null; // not a configured token, no feed, or not yet loaded → nothing
  const tokens = rawToNumber(rawAmount, decimals);
  if (tokens == null) return null;
  const usd = tokens * p.price;
  return (
    <Tip text={p.source === "pool" ? "An estimate from the pool price" : p.source === "pool-set" ? "From the pool price" : p.stale ? "price may be stale" : undefined} align="end" block={block}>
      <span data-testid="usd-value" className={className}>
        ≈ {fmtUsd(usd)}
      </span>
    </Tip>
  );
}
