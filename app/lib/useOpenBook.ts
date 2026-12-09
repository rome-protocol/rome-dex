"use client";

// useOpenBook: keeps the pool book (lib/poolBookStore.ts) fresh while the open-pools switch is on for the connected wallet, and says what it holds.
// The switch on means /api/pools?open=1 (listed open pools); with "Show all" also &all=1 (the unlisted ones, the first 200). Off: nothing is read and the book is empty,
// so the swap card is exactly what it is without open pools. Several components may use the hook; one read loop runs per chain.

import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useFeature } from "@/components/Features";
import { useActiveChain } from "@/lib/chains/store";
import { readGuard } from "./poolBook.mjs";
import { bookOf, bookVersion, clearBook, setBook, setShowAllWanted, showAllWanted, subscribeBook, type BookEntry, type BookSlot, type BookTier } from "./poolBookStore";

const REFRESH_MS = 20_000;
const UNLISTED_LIMIT = 200;

const guards = new Map<string, ReturnType<typeof readGuard>>(); // per chain: only the latest read started may land
type Loop = { users: number; timer: ReturnType<typeof setInterval> | null; run: () => void };
const loops = new Map<string, Loop>();

async function readBook(chainId: string, dexProgram: string | undefined) {
  const guard = guards.get(chainId) ?? readGuard();
  guards.set(chainId, guard);
  const ticket = guard.begin();
  const all = showAllWanted();
  const url = `/api/pools?chain=${encodeURIComponent(chainId)}&open=1${all ? `&all=1&limit=${UNLISTED_LIMIT}&offset=0` : ""}`;
  try {
    const r = await fetch(url, { cache: "no-store" });
    const body = await r.json().catch(() => null);
    if (!guard.current(ticket)) return; // a newer read (Show all turned on or off) has started: this answer is for the old question
    if (!r.ok || !body || body.ok !== true || !Array.isArray(body.pools)) return; // the last book stays
    const u = body.unlisted;
    setBook(chainId, body.pools, all && u ? { total: Number(u.total) || 0, returned: Number(u.returned) || 0 } : null, dexProgram);
  } catch { /* the last book stays */ }
}

function acquire(chainId: string, dexProgram: string | undefined): () => void {
  let loop = loops.get(chainId);
  if (!loop) {
    loop = { users: 0, timer: null, run: () => { void readBook(chainId, dexProgram); } };
    loops.set(chainId, loop);
    loop.run();
    loop.timer = setInterval(() => loop!.run(), REFRESH_MS);
  }
  loop.users++;
  return () => {
    const l = loops.get(chainId);
    if (!l || --l.users > 0) return;
    if (l.timer) clearInterval(l.timer);
    loops.delete(chainId);
    guards.get(chainId)?.begin(); // a read still in flight is for nobody now
  };
}

/** Read the book of a chain again now (the swap card does when the server names a pool the browser's book does not have yet). */
export function refreshOpenBook(chainId: string): void {
  loops.get(chainId)?.run();
}

export interface OpenBook {
  /** The open-pools switch is on for this wallet. */
  enabled: boolean;
  /** The open pools to show: the listed ones, and with Show all the unlisted ones too. */
  entries: BookEntry[];
  /** The tiers of those the builders can route. */
  tradeable: BookTier[];
  /** The ones that cannot be traded now, each with its reason (Token-2022, not read yet). */
  blocked: BookEntry[];
  slot: BookSlot;
  showAll: boolean;
  setShowAll: (on: boolean) => void;
  /** Changes with every change of the book: a dependency for what is derived from it. */
  version: number;
}

export function useOpenBook(): OpenBook {
  const enabled = useFeature("open-pools");
  const { chainId, chain } = useActiveChain();
  const dexProgram = chain?.dex.dexProgram;
  const version = useSyncExternalStore(subscribeBook, bookVersion, () => 0);
  const showAll = showAllWanted();
  useEffect(() => {
    if (!chainId) return;
    if (!enabled) { guards.get(chainId)?.begin(); clearBook(chainId); return; }
    return acquire(chainId, dexProgram);
  }, [enabled, chainId, dexProgram]);
  // Show all changes what the next read asks for: read again now (not on the first render, where the loop has just read).
  const lastAll = useRef(showAll);
  useEffect(() => {
    if (lastAll.current === showAll) return;
    lastAll.current = showAll;
    if (enabled && chainId) loops.get(chainId)?.run();
  }, [enabled, chainId, showAll]);
  const slot = enabled ? bookOf(chainId) : bookOf(undefined);
  // Until the read without Show all lands, the unlisted pools of the last read are not shown.
  const entries = useMemo(() => (showAll ? slot.entries : slot.entries.filter((e) => e.tier.listed)), [slot, showAll]);
  const tradeable = useMemo(() => entries.filter((e) => e.why === null).map((e) => e.tier), [entries]);
  const blocked = useMemo(() => entries.filter((e) => e.why !== null), [entries]);
  return useMemo(() => ({ enabled, entries, tradeable, blocked, slot, showAll, setShowAll: setShowAllWanted, version }), [enabled, entries, tradeable, blocked, slot, showAll, version]);
}
