"use client";

// The concentrated pools anyone created, read from /api/clmm-pools (the site database; lib/server/openClmmBook.mjs). Nothing is read while `enabled` is false (the open-pools switch is
// off, or Show all is). The pure parts are in lib/openClmm.mjs; the paging rule is the simple pools' (lib/openPoolsTable.mjs mergeUnlisted).

import { useCallback, useEffect, useRef, useState } from "react";
import { useActiveChain } from "@/lib/chains/store";
import { clmmCreatorUrl, clmmListedUrl, clmmLookupUrl, clmmUnlistedUrl } from "./openClmm.mjs";
import { mergeUnlisted, UNLISTED_PAGE } from "./openPoolsTable.mjs";
import { readGuard } from "./poolBook.mjs";
import type { TokenFacts } from "./poolBookStore";

/** A concentrated open pool as /api/clmm-pools serves it: the names of a simple open pool's row, plus kind "clmm", the fee and spacing and the vaults. */
export interface OpenClmmRow {
  kind: "clmm"; source: "open"; pool: string; swapState: string; program: string; pairId: string; pairName: string;
  mintA: string; mintB: string; vaultA: string; vaultB: string; decimalsA: number | null; decimalsB: number | null; symbolA: string; symbolB: string;
  tokenA:
    TokenFacts;
  tokenB:
    TokenFacts;
  feePips: number; tickSpacing: number; bps: number; tier: string; listed: boolean; routable: boolean; creator: string | null;
  listing: { status: "listed" | "unlisted"; reason: string | null; tvlUsd: number | null; floorUsd: number };
}

async function readUrl(url: string): Promise<OpenClmmRow[] | null> {
  try {
    const r = await fetch(url, { cache: "no-store" });
    const body = await r.json().catch(() => null);
    return r.ok && body && body.ok === true && Array.isArray(body.pools) ? (body.pools as OpenClmmRow[]) : null;
  } catch { return null; }
}
async function readBody(url: string): Promise<{ pools: OpenClmmRow[]; unlisted?: unknown } | null> {
  try {
    const r = await fetch(url, { cache: "no-store" });
    const body = await r.json().catch(() => null);
    return r.ok && body && body.ok === true && Array.isArray(body.pools) ? body : null;
  } catch { return null; }
}

/** The book's rows for these pools (any number: asked 20 at a time), listed or not; null when a read failed (that is not "no such pool"). */
export async function fetchClmmLookup(chainId: string, addresses: string[]): Promise<OpenClmmRow[] | null> {
  const out: OpenClmmRow[] = [];
  for (let i = 0; i < addresses.length; i += 20) {
    const rows = await readUrl(clmmLookupUrl(chainId, addresses.slice(i, i + 20)));
    if (!rows) return null;
    out.push(...rows);
  }
  return out;
}

/** The listed concentrated open pools, read now and every 20 s. */
export function useOpenClmmListed(enabled: boolean): { rows: OpenClmmRow[]; loaded: boolean } {
  const { chainId } = useActiveChain();
  const [state, setState] = useState<{ key: string; rows: OpenClmmRow[] }>({ key: "", rows: [] });
  useEffect(() => {
    if (!enabled || !chainId) return;
    let live = true;
    const read = async () => {
      const rows = await readUrl(clmmListedUrl(chainId));
      if (live && rows) setState({ key: chainId, rows });
    };
    void read();
    const t = setInterval(read, 20_000);
    return () => { live = false; clearInterval(t); };
  }, [enabled, chainId]);
  const mine = enabled && state.key === chainId;
  return { rows: mine ? state.rows : [], loaded: mine };
}

export interface UnlistedClmmState { rows: OpenClmmRow[]; total: number | null; next: number; more: boolean; loading: boolean; error: boolean }
const EMPTY: UnlistedClmmState = { rows: [], total: null, next: 0, more: false, loading: false, error: false };

/** Show all: the first page of the unlisted concentrated pools when enabled, `loadMore` for the next. Another chain, or enabled off, starts again. */
export function useUnlistedClmm(enabled: boolean): UnlistedClmmState & { loadMore: () => void; retry: () => void } {
  const { chainId } = useActiveChain();
  const [state, setState] = useState<UnlistedClmmState>(EMPTY);
  const stateRef = useRef(state);
  stateRef.current = state;
  const guard = useRef(readGuard());
  const load = useCallback(async (offset: number) => {
    if (!chainId) return;
    const ticket = guard.current.begin();
    setState((s) => ({ ...(offset === 0 ? EMPTY : s), loading: true, error: false }));
    const body = await readBody(clmmUnlistedUrl(chainId, offset, UNLISTED_PAGE));
    if (!guard.current.current(ticket)) return;
    if (!body) { setState((s) => ({ ...s, loading: false, error: true })); return; }
    const m = mergeUnlisted({ rows: stateRef.current.rows, total: stateRef.current.total, next: stateRef.current.next }, body, offset);
    setState({ rows: m.rows as OpenClmmRow[], total: m.total, next: m.next, more: m.more, loading: false, error: false });
  }, [chainId]);
  useEffect(() => {
    if (!enabled || !chainId) { guard.current.begin(); setState(EMPTY); return; }
    void load(0);
    return () => { guard.current.begin(); };
  }, [enabled, chainId, load]);
  const loadMore = useCallback(() => { const s = stateRef.current; if (s.more && !s.loading) void load(s.next); }, [load]);
  const retry = useCallback(() => { const s = stateRef.current; void load(s.rows.length === 0 ? 0 : s.next); }, [load]);
  return { ...state, loadMore, retry };
}

/** Every concentrated pool one creator made, listed or not (My pools). Read when `creator` is set and `enabled`, and again every 30 s. */
export function useCreatorClmm(creator: string | null, enabled: boolean): { rows: OpenClmmRow[]; loaded: boolean; error: boolean } {
  const { chainId } = useActiveChain();
  const key = chainId && creator ? `${chainId}|${creator}` : "";
  const [state, setState] = useState<{ key: string; rows: OpenClmmRow[]; error: boolean }>({ key: "", rows: [], error: false });
  useEffect(() => {
    if (!enabled || !chainId || !creator) return;
    let live = true;
    const read = async () => {
      const rows = await readUrl(clmmCreatorUrl(chainId, creator));
      if (!live) return;
      setState((s) => (rows ? { key, rows, error: false } : { key, rows: s.key === key ? s.rows : [], error: true }));
    };
    void read();
    const t = setInterval(read, 30_000);
    return () => { live = false; clearInterval(t); };
  }, [enabled, chainId, creator, key]);
  const mine = enabled && state.key === key && key !== "";
  return { rows: mine ? state.rows : [], loaded: mine && !state.error, error: mine && state.error };
}

/**
 * The pools at `addresses` (at most 20), listed or not: the range screen's pool, the Positions page's pools. `done` says a SUCCESSFUL answer came back (the pool may be missing from it);
 * `error` says the read failed. `poll`: ask again every 15 s (a pool just created is not in the book for up to a minute), until it is there.
 */
export function useClmmLookup(addresses: string[], enabled: boolean, poll = false): { rows: OpenClmmRow[]; done: boolean; error: boolean } {
  const { chainId } = useActiveChain();
  const key = addresses.join(",");
  const [res, setRes] = useState<{ key: string; rows: OpenClmmRow[]; done: boolean; error: boolean }>({ key: "", rows: [], done: false, error: false });
  const found = useRef(0);
  useEffect(() => {
    if (!enabled || !chainId || !key) return;
    let live = true;
    found.current = 0;
    const read = async () => {
      const rows = await readUrl(clmmLookupUrl(chainId, key.split(",")));
      if (!live) return;
      setRes((s) => (rows ? { key: `${chainId}|${key}`, rows, done: true, error: false } : { key: `${chainId}|${key}`, rows: s.key === `${chainId}|${key}` ? s.rows : [], done: s.key === `${chainId}|${key}` && s.done, error: true }));
    };
    void read();
    // `poll`: ask again every 15 s until every address is in the answer (a pool just created is not in the book for up to a minute), at most 20 times.
    let ticks = 0;
    const t = poll ? setInterval(() => { if (++ticks > 20 || found.current >= key.split(",").length) { clearInterval(t!); return; } void read(); }, 15_000) : null;
    return () => { live = false; if (t) clearInterval(t); };
  }, [enabled, chainId, key, poll]);
  useEffect(() => { found.current = res.rows.length; }, [res.rows]);
  const mine = enabled && res.key === `${chainId}|${key}`;
  return { rows: mine ? res.rows : [], done: mine && res.done, error: mine && res.error };
}
