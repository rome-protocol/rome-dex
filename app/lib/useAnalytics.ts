"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useActiveChain } from "@/lib/chains/store";
import type { AnalyticsResult, PoolIndex } from "./analytics";

export type { AnalyticsResult, PoolIndex };

/**
 * Fetch analytics (volume / fees / APR) from /api/analytics.
 * Polled at a relaxed cadence (the server caches ~45s).
 * Returns a poolId→PoolIndex lookup for easy per-pool joins with usePools().
 */
export function useAnalytics(): {
  data: AnalyticsResult | null;
  byPoolId: Record<number, PoolIndex>;
  error: string | null;
  /** The server answered 503 with noDatabase: this instance has no database behind it yet (a database that cannot be read right now is an error, not this). */
  unavailable: boolean;
  /** Ask again now (the Try again button); a failed read is also retried when the browser comes back online. */
  retry: () => void;
} {
  const { chainId, chainsFailed, reloadChains } = useActiveChain();
  const loadRef = useRef<() => void>(() => {});
  const [data, setData] = useState<AnalyticsResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let cancelled = false;
    // A chain switch starts clean: Loading…, then that chain's own answer, never the previous chain's numbers.
    setData(null); setError(null); setUnavailable(false);
    const load = async () => {
      if (!chainId) return; // wait for the active chain to resolve
      try {
        const r = await fetch(`/api/analytics?chain=${chainId}`, { cache: "no-store" });
        const d = await r.json();
        if (cancelled) return;
        if (d.ok === false) { setError(d.error ?? "failed to load analytics"); setUnavailable(r.status === 503 && d.noDatabase === true); }
        else { setData(d as AnalyticsResult); setError(null); setUnavailable(false); }
      } catch (e) {
        if (!cancelled) { setError(e instanceof Error ? e.message : String(e)); setUnavailable(false); }
      }
    };
    loadRef.current = load;
    load();
    const id = setInterval(load, 45_000);
    window.addEventListener("online", load);
    return () => { cancelled = true; clearInterval(id); window.removeEventListener("online", load); };
  }, [chainId]);
  // With no chain yet (the chain list failed) there is nothing to load: ask for the chain list instead.
  const retry = useCallback(() => (chainId ? loadRef.current() : reloadChains()), [chainId, reloadChains]);

  const byPoolId: Record<number, PoolIndex> = {};
  for (const p of data?.pools ?? []) byPoolId[p.poolId] = p;
  // The chain list itself could not be read (the network is down): that is an error too, not a wait.
  return { data, byPoolId, error: error ?? (!chainId && chainsFailed ? "network" : null), unavailable, retry };
}
