"use client";
// Who a token is, on the client: its symbol, its name and whether a logo exists, read from the app's own /api/tokens (the chain's tokens,
// one read) and /api/token (any other mint, one read each). Nothing here loads an image: the logo path points at the app's own origin.
// One small store shared by every TokenIcon, so a screen draws its marks from one answer and a mark never flickers between screens.

import { useEffect, useSyncExternalStore } from "react";
import { useActiveChain } from "@/lib/chains/store";

export interface TokenIdentity { mint: string; symbol: string; name: string; logo: boolean }

type Slot<T> = { state: "loading" | "ok" | "failed"; at: number; value: T };

const RETRY_AFTER_MS = 30_000;
const lists = new Map<string, Slot<TokenIdentity[]>>();
const singles = new Map<string, Slot<TokenIdentity | null>>();
const listeners = new Set<() => void>();
let version = 0;

function bump() {
  version++;
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => { listeners.delete(l); };
};

/** The app's own address of a token's logo. */
export const logoUrl = (chainId: string, mint: string) => `/api/token/logo?chain=${encodeURIComponent(chainId)}&mint=${encodeURIComponent(mint)}`;

const stale = (s: Slot<unknown> | undefined) => !s || (s.state === "failed" && Date.now() - s.at > RETRY_AFTER_MS);

const listReads = new Map<string, Promise<void>>();

function ensureList(chainId: string): Promise<void> {
  if (!stale(lists.get(chainId))) return listReads.get(chainId) ?? Promise.resolve();
  lists.set(chainId, { state: "loading", at: Date.now(), value: [] });
  const read = fetch(`/api/tokens?chain=${encodeURIComponent(chainId)}`)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error("tokens"))))
    .then((b: { tokens?: TokenIdentity[] }) => lists.set(chainId, { state: "ok", at: Date.now(), value: Array.isArray(b.tokens) ? b.tokens : [] }))
    .catch(() => lists.set(chainId, { state: "failed", at: Date.now(), value: [] }))
    .then(bump);
  listReads.set(chainId, read);
  return read;
}

/** The identity of a mint now, waiting for the chain's token list when it is still being read (for a form that needs the name at the moment a token is picked). */
export async function readIdentity(chainId: string, mint: string): Promise<TokenIdentity | null> {
  if (!chainId) return null;
  const known = lookupIdentity(chainId, { mint });
  if (known) return known;
  await ensureList(chainId);
  return lookupIdentity(chainId, { mint });
}

function ensureMint(chainId: string, mint: string) {
  const key = `${chainId}:${mint}`;
  if (!stale(singles.get(key))) return;
  singles.set(key, { state: "loading", at: Date.now(), value: null });
  fetch(`/api/token?chain=${encodeURIComponent(chainId)}&mint=${encodeURIComponent(mint)}`)
    .then(async (r) => {
      if (r.status === 404) return singles.set(key, { state: "ok", at: Date.now(), value: null }); // not a token: a letter, and no asking again
      if (!r.ok) throw new Error("token");
      const b = (await r.json()) as TokenIdentity;
      singles.set(key, { state: "ok", at: Date.now(), value: { mint: b.mint, symbol: b.symbol, name: b.name, logo: !!b.logo } });
    })
    .catch(() => singles.set(key, { state: "failed", at: Date.now(), value: null }))
    .finally(bump);
}

/** The identity a symbol or a mint has on this chain, from what has been read so far; null until then (and when there is none). */
export function lookupIdentity(chainId: string, ref: { symbol?: string; mint?: string }): TokenIdentity | null {
  if (ref.mint) {
    const one = singles.get(`${chainId}:${ref.mint}`)?.value;
    if (one) return one;
    const inList = lists.get(chainId)?.value.find((t) => t.mint === ref.mint);
    if (inList) return inList;
  }
  const sym = ref.symbol?.trim().toLowerCase();
  if (sym) return lists.get(chainId)?.value.find((t) => t.symbol.toLowerCase() === sym) ?? null;
  return null;
}

/**
 * The identity of a token on the active chain, by mint when the screen has one, else by symbol (the chain's own tokens).
 * Starts the read when it has not been made; re-renders when the answer arrives.
 */
export function useTokenIdentity(ref: { symbol?: string; mint?: string }): { chainId: string; identity: TokenIdentity | null } {
  const { chainId } = useActiveChain();
  useSyncExternalStore(subscribe, () => version, () => 0);
  const { symbol, mint } = ref;
  useEffect(() => {
    if (!chainId) return;
    ensureList(chainId);
    // A mint the chain's own list does not carry is read on its own.
    const listed = lists.get(chainId);
    if (mint && listed?.state !== "loading" && !listed?.value.some((t) => t.mint === mint)) ensureMint(chainId, mint);
  });
  return { chainId, identity: chainId ? lookupIdentity(chainId, { symbol, mint }) : null };
}

/** For tests: forget everything read. */
export function resetTokenIdentities() {
  lists.clear();
  singles.clear();
  listReads.clear();
  bump();
}
