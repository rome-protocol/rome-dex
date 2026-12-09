"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useOraclePriceMap } from "@/components/UsdValue";
import { poolTvl } from "./poolTvl.mjs";
import { sidePrice } from "./priceByMint.mjs";
import { useActiveChain } from "@/lib/chains/store";
import { interpretPoolsAnswer, nextPoolsState } from "./poolsAnswer.mjs";
import { openPoolsUrl } from "./openPoolsTable.mjs";
import { useFeature } from "@/components/Features";
import type { TokenFacts } from "./poolBookStore";

export interface PoolRow {
  pairId: string;
  pairName: string;
  poolId: number;
  tier: string;
  bps: number;
  program: string;
  swapState: string;
  reserveA: string;
  reserveB: string;
  lpSupply: string;
  feesAccruedA: string;
  feesAccruedB: string;
  decimalsA: number;
  decimalsB: number;
  symbolA: string;
  symbolB: string;
  // Said only when the server has the open-pools switch on (app/api/pools). A row that has mints is priced by mint, never by its symbol.
  source?: "config" | "open";
  /** false only for an unlisted open pool (?all=1): it is in no headline total. */
  listed?: boolean;
  mintA?: string;
  mintB?: string;
  vaultA?: string | null;
  vaultB?: string | null;
  poolMint?: string;
  authority?: string | null;
  /** false: a token is not classic SPL (Token-2022), so the app trades nothing through this pool. */
  routable?: boolean;
  /** An open pool: who made it, what its tokens are, and why it is listed or not. An unlisted pool has no reserves in the list (they are null). */
  creator?: string | null;
  tokenA?: TokenFacts | null;
  tokenB?: TokenFacts | null;
  listing?: { status: "listed" | "unlisted"; reason: string | null; tvlUsd: number | null; floorUsd?: number };
  /** An open pool read on chain that the indexer has not recorded yet (lib/unindexedPool.mjs): shown as "Indexing…". */
  indexing?: boolean;
}

const NETWORK_DOWN = "Could not reach the network. Trying again shortly.";

/**
 * Fetch live per-tier pool state from /api/pools. `open`: with the open-pools switch on for the wallet, the listed open pools join the list (they count in the
 * totals like any listed pool); the unlisted ones never come with it (lib/useUnlistedPools.ts). Off, or without `open`: the configured pools only, as before.
 */
export function usePools(opts: { open?: boolean } = {}): { pools: PoolRow[] | null; error: string | null; retry: () => void } {
  const { chainId, chainsFailed, reloadChains } = useActiveChain();
  const openFeature = useFeature("open-pools");
  const open = !!opts.open && openFeature;
  const loadRef = useRef<() => void>(() => {});
  const [pools, setPools] = useState<PoolRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const poolsRef = useRef<PoolRow[] | null>(null);

  useEffect(() => {
    // A chain switch happens in place: start the new chain empty, so the old
    // chain's pools never show next to an error note for the new one.
    poolsRef.current = null;
    setPools(null);
    setError(null);
    let cancelled = false;
    const load = async () => {
      if (!chainId) return; // wait for the active chain to resolve
      let answer: ReturnType<typeof interpretPoolsAnswer>;
      try {
        const r = await fetch(openPoolsUrl(chainId, open), { cache: "no-store" });
        const body = await r.json().catch(() => null);
        answer = interpretPoolsAnswer(r.status, body);
      } catch (e) {
        answer = { ok: false, error: NETWORK_DOWN }; // the browser's own text ("Failed to fetch", "Load failed") is not for the screen
      }
      if (cancelled) return;
      // A good answer clears an earlier error; an error keeps the last good list.
      const next = nextPoolsState({ pools: poolsRef.current, error: null }, answer);
      poolsRef.current = next.pools;
      setPools(next.pools);
      setError(next.error);
    };
    loadRef.current = load;
    load();
    const id = setInterval(load, 20_000);
    window.addEventListener("online", load);
    return () => {
      cancelled = true;
      clearInterval(id);
      window.removeEventListener("online", load);
    };
  }, [chainId, open]);
  // With no chain yet (the chain list failed) there is nothing to load: ask for the chain list instead.
  const retry = useCallback(() => (chainId ? loadRef.current() : reloadChains()), [chainId, reloadChains]);

  // The chain list itself could not be read (the network is down): say so instead of waiting forever.
  return { pools, error: error ?? (!chainId && chainsFailed ? NETWORK_DOWN : null), retry };
}

/** A pool's priced value (lib/poolTvl.mjs): both sides priced adds them; one priced side counts alone and is `partial`, `unpriced` naming the other token. */
export interface TvlInfo { usd: number; partial: boolean; unpriced: string | null }

/** Pure TVL of a simple pool from oracle prices: the PRICED value. null when neither token has an oracle price. */
export function tvlInfo(pool: PoolRow, oracleBySymbol: Record<string, number | null>): TvlInfo | null {
  // The oracle map holds each configured token under its symbol and its mint; a row with mints is priced by mint (an unconfigured mint has no price).
  const a = sidePrice(pool, "A", oracleBySymbol), b = sidePrice(pool, "B", oracleBySymbol);
  const v = poolTvl(pool, typeof a === "number" ? a : null, typeof b === "number" ? b : null);
  return v && { usd: v.usd, partial: v.partial, unpriced: v.unpriced === "A" ? pool.symbolA : v.unpriced === "B" ? pool.symbolB : null };
}

export function tvlUsd(pool: PoolRow, oracleBySymbol: Record<string, number | null>): number | null {
  return tvlInfo(pool, oracleBySymbol)?.usd ?? null;
}

/** A pool's TVL on its own screens, with whether it is partial (one token has no oracle price). Null while prices load. */
export function usePoolTvlInfo(pool: PoolRow | null | undefined): TvlInfo | null {
  const oracle = useOraclePriceMap();
  return pool ? tvlInfo(pool, oracle) : null;
}

export function usePoolTvl(pool: PoolRow | null | undefined): number | null {
  return usePoolTvlInfo(pool)?.usd ?? null;
}
