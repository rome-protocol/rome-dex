"use client";

// The unlisted open pools of the active chain, read a page at a time (/api/pools?all=1&limit&offset). Used by the Pools table's Show all and, to find one pool by
// its address, by the pool page. Nothing is read while `enabled` is false (the open-pools switch is off, or Show all is). Pure parts: lib/openPoolsTable.mjs.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useActiveChain } from "@/lib/chains/store";
import { creatorUrl, mergeUnlisted, poolLookupUrl, unlistedUrl, UNLISTED_PAGE } from "./openPoolsTable.mjs";
import { findOpenRow, entryReview, clmmEntryReview, clmmTokenFacts } from "./openPoolPage.mjs";
import { configuredMintSymbols } from "./priceByMint.mjs";
import { tokenFacts } from "./useOnChainPool";
import type { MyPool } from "./myPools";
import { readGuard } from "./poolBook.mjs";
import type { PoolRow } from "./usePools";
import type { OpenReview } from "@/components/TradeMyPool";

export interface UnlistedState { rows: PoolRow[]; total: number | null; next: number; more: boolean; loading: boolean; error: boolean }
const EMPTY: UnlistedState = { rows: [], total: null, next: 0, more: false, loading: false, error: false };

async function readUrl(url: string): Promise<any | null> { // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    const r = await fetch(url, { cache: "no-store" });
    const body = await r.json().catch(() => null);
    return r.ok && body && body.ok === true && Array.isArray(body.pools) ? body : null;
  } catch { return null; }
}

const readPage = (chainId: string, offset: number, limit: number) => readUrl(unlistedUrl(chainId, offset, limit));

/** Show all: the first page when enabled, `loadMore` for the next. Another chain, or enabled off, starts again. */
export function useUnlistedPools(enabled: boolean): UnlistedState & { loadMore: () => void; retry: () => void } {
  const { chainId } = useActiveChain();
  const [state, setState] = useState<UnlistedState>(EMPTY);
  const stateRef = useRef(state);
  stateRef.current = state;
  const guard = useRef(readGuard());

  const load = useCallback(async (offset: number) => {
    if (!chainId) return;
    const ticket = guard.current.begin();
    setState((s) => ({ ...(offset === 0 ? EMPTY : s), loading: true, error: false }));
    const body = await readPage(chainId, offset, UNLISTED_PAGE);
    if (!guard.current.current(ticket)) return; // another chain, or a newer read: this answer is for an old question
    if (!body) { setState((s) => ({ ...s, loading: false, error: true })); return; }
    const m = mergeUnlisted({ rows: stateRef.current.rows, total: stateRef.current.total, next: stateRef.current.next }, body, offset);
    setState({ rows: m.rows as PoolRow[], total: m.total, next: m.next, more: m.more, loading: false, error: false });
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

export interface CreatorPools { rows: PoolRow[]; loaded: boolean; error: boolean; retry: () => void }

/**
 * Every open pool one creator made, listed or not (/api/pools?open=1&creator=<address>): the My pools view, and what the Pools page uses to know which of the device's
 * "Pools you created" are indexed already. Read when `creator` is set and `enabled`, and again every 30 s. The rows carry the creator the indexer stored.
 */
export function useCreatorPools(creator: string | null, enabled: boolean): CreatorPools {
  const { chainId } = useActiveChain();
  const [state, setState] = useState<{ key: string; rows: PoolRow[]; error: boolean }>({ key: "", rows: [], error: false });
  const [attempt, setAttempt] = useState(0);
  const key = chainId && creator ? `${chainId}|${creator}` : "";
  useEffect(() => {
    if (!enabled || !chainId || !creator) return;
    let live = true;
    const read = async () => {
      const body = await readUrl(creatorUrl(chainId, creator));
      if (!live) return;
      setState((s) => (body ? { key, rows: body.pools as PoolRow[], error: false } : { key, rows: s.key === key ? s.rows : [], error: true }));
    };
    void read();
    const t = setInterval(read, 30_000);
    return () => { live = false; clearInterval(t); };
  }, [enabled, chainId, creator, key, attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const mine = enabled && state.key === key && key !== "";
  return { rows: mine ? state.rows : [], loaded: mine && !state.error, error: mine && state.error, retry };
}

/**
 * One open pool by its address (swapState), for the pool page: the pool is not in the listed rows, so the server is asked for that one pool (one indexed read,
 * /api/pools?open=1&pool=<address>), never for a scan of the pages. `row` is the pool; `done` says a SUCCESSFUL answer came back (found or not); `error` says the read
 * failed (then `done` stays false, so a row the page holds stays and the page never says the pool is missing); `retry` reads again.
 */
export function useUnlistedPool(key: string, enabled: boolean, poll = false): { row: PoolRow | undefined; done: boolean; error: boolean; retry: () => void } {
  const { chainId } = useActiveChain();
  const [res, setRes] = useState<{ row: PoolRow | undefined; done: boolean; error: boolean }>({ row: undefined, done: false, error: false });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setRes({ row: undefined, done: false, error: false });
    if (!enabled || !chainId) return;
    let live = true;
    (async () => {
      const body = await readUrl(poolLookupUrl(chainId, key));
      if (!live) return;
      setRes(body ? { row: findOpenRow(body.pools, key) as PoolRow | undefined, done: true, error: false } : { row: undefined, done: false, error: true });
    })();
    return () => { live = false; };
  }, [key, enabled, chainId, attempt]);
  // `poll`: the chain read has found the pool and the book does not hold it yet (the page shows it from the chain): ask again every 15 s, without clearing what is shown, until the indexer has it.
  useEffect(() => {
    if (!poll || !enabled || !chainId || !res.done || res.row) return;
    let live = true;
    const t = setInterval(async () => {
      const body = await readUrl(poolLookupUrl(chainId, key));
      const row = body ? (findOpenRow(body.pools, key) as PoolRow | undefined) : undefined;
      if (live && row) setRes({ row, done: true, error: false });
    }, 15_000);
    return () => { live = false; clearInterval(t); };
  }, [poll, enabled, chainId, key, res.done, res.row]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { ...res, retry };
}

/**
 * The review of a trade on a pool of the device's "Pools you created" (lib/openPoolPage.mjs entryReview): looked up in `book` (the pools list), else by its address.
 * `enabled` off (the open-pools switch off, a concentrated pool): no lookup, no review. While the reads are out the state is "loading".
 */
export function useEntryReview(key: string, book: PoolRow[] | null, enabled: boolean): { state: "loading" | "ready"; row: PoolRow | null; review: OpenReview | undefined } {
  const inList = !!book?.some((r) => r.swapState === key);
  const lookup = useUnlistedPool(key, enabled && !!book && !inList);
  if (!enabled) return { state: "ready", row: null, review: undefined };
  return entryReview({ rows: book, lookup, key }) as { state: "loading" | "ready"; row: PoolRow | null; review: OpenReview | undefined };
}

type TokenApi = Awaited<ReturnType<typeof tokenFacts>>;

/**
 * The review of a trade on a CONCENTRATED pool of the device's "Pools you created" (lib/openPoolPage.mjs clmmEntryReview). A pool the chain's config names keeps the plain path;
 * any other is reviewed as unlisted, with the facts of its two tokens read from /api/token (one read each, for a mint the config does not name). A read that fails leaves the
 * token Unverified. `enabled` off (the open-pools switch off, a simple pool): no read, no review. While the reads are out the state is "loading".
 */
export function useClmmEntryReview(entry: MyPool, enabled: boolean, listingUnknown = false): { state: "loading" | "ready"; row: PoolRow | null; review: OpenReview | undefined } {
  const { chain } = useActiveChain();
  const on = enabled && entry.kind === "clmm" && !!chain;
  const configuredPool = !!chain?.clmm?.pools.some((p) => p.pool === entry.pool);
  const configured = useMemo(() => configuredMintSymbols(chain) as Map<string, string>, [chain]);
  const need = on && !configuredPool;
  const [api, setApi] = useState<{ key: string; a: TokenApi; b: TokenApi } | null>(null);
  const key = `${chain?.chainId}|${entry.pool}|${entry.mintA}|${entry.mintB}`;
  useEffect(() => {
    if (!need || !chain) return;
    let live = true;
    const read = (mint: string) => (configured.has(mint) ? Promise.resolve(null) : tokenFacts(chain.chainId, mint));
    void Promise.all([read(entry.mintA), read(entry.mintB)]).then(([a, b]) => { if (live) setApi({ key, a, b }); });
    return () => { live = false; };
  }, [need, chain, configured, entry.mintA, entry.mintB, key]);
  if (!on) return { state: "ready", row: null, review: undefined };
  const got = api?.key === key ? api : null;
  const side = (mint: string, symbol: string, decimals: number, a: TokenApi) => clmmTokenFacts({ mint, symbol, decimals, configured, api: a });
  return clmmEntryReview({
    configured: configuredPool,
    listingUnknown,
    a: got ? side(entry.mintA, entry.symbolA, entry.decimalsA, got.a) : undefined,
    b: got ? side(entry.mintB, entry.symbolB, entry.decimalsB, got.b) : undefined,
  }) as { state: "loading" | "ready"; row: PoolRow | null; review: OpenReview | undefined };
}
