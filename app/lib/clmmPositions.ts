"use client";

// clmmPositions.ts — the device-local index of CLMM position BANDS, shared by
// the /clmm panel and the /positions page.
//
// Design (born from a live loss-of-visibility report): the chain is the truth,
// this store is only an INDEX of "bands worth checking" — every render verifies
// each band on-chain (readPosition) before showing anything, so stale entries
// self-hide and entries are safe to keep liberally. Rules that make positions
// hard to lose:
//   • keyed by owner AND pool (the old owner-only key mixed pools);
//   • recorded BEFORE submit — a landed-but-UI-errored tx stays indexed;
//   • legacy owner-only entries are merged in (chain-verified like the rest);
//   • removed only on a confirmed close, or explicitly by the user.

export type Band = { lower: number; upper: number };

const KEY = (owner: string, pool: string) => `clmm-positions:${owner}:${pool}`;
const LEGACY_KEY = (owner: string) => `clmm-positions:${owner}`;

function read(key: string): Band[] {
  try {
    const arr = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(arr) ? arr.filter((b) => Number.isInteger(b?.lower) && Number.isInteger(b?.upper)) : [];
  } catch {
    return [];
  }
}

/** Bands worth checking for (owner, pool) — pool-keyed entries ∪ legacy
 *  owner-only entries (pre-multipool). Every band is chain-verified by the
 *  caller before display, so the legacy merge can't show a wrong position. */
export function trackedBands(owner: string, pool: string): Band[] {
  const merged = [...read(KEY(owner, pool)), ...read(LEGACY_KEY(owner))];
  const seen = new Set<string>();
  return merged.filter((b) => {
    const k = `${b.lower}:${b.upper}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export function saveBand(owner: string, pool: string, b: Band): void {
  try {
    const cur = read(KEY(owner, pool));
    if (!cur.some((x) => x.lower === b.lower && x.upper === b.upper)) {
      localStorage.setItem(KEY(owner, pool), JSON.stringify([...cur, b]));
    }
  } catch { /* storage unavailable — chain state is unaffected */ }
}

export function removeBand(owner: string, pool: string, b: Band): void {
  try {
    localStorage.setItem(KEY(owner, pool), JSON.stringify(read(KEY(owner, pool)).filter((x) => !(x.lower === b.lower && x.upper === b.upper))));
    // Drop it from the legacy index too, or the merge resurrects it.
    localStorage.setItem(LEGACY_KEY(owner), JSON.stringify(read(LEGACY_KEY(owner)).filter((x) => !(x.lower === b.lower && x.upper === b.upper))));
  } catch { /* ignore */ }
}

// The positions the CHAIN lists for a wallet (the site's server reads them: GET /api/clmm-positions), added to this device's
// index, so a position opened on another browser or device shows here too. A failed read changes nothing: the device index
// still works, and "Track a position" stays the way back. One read per wallet per 20 s, shared by every screen asking.
const found = new Map<string, { at: number; p: Promise<void> }>();
// The pools the chain says the wallet holds a position in (any pool of the program, not only the configured ones), from the last good read.
const poolsFound = new Map<string, string[]>();
export function discoverBands(chainId: string, owner: string): Promise<void> {
  const key = `${chainId}:${owner}`;
  const hit = found.get(key);
  if (hit && Date.now() - hit.at < 20_000) return hit.p;
  const p = fetch(`/api/clmm-positions?chain=${encodeURIComponent(chainId)}&owner=${encodeURIComponent(owner)}`, { cache: "no-store", signal: AbortSignal.timeout(8_000) })
    .then((r) => (r.ok ? r.json() : null))
    .then((d: { bands?: { pool: string; lower: number; upper: number }[] } | null) => {
      const pools = new Set<string>();
      for (const b of d?.bands ?? []) if (typeof b?.pool === "string" && Number.isInteger(b.lower) && Number.isInteger(b.upper)) { saveBand(owner, b.pool, { lower: b.lower, upper: b.upper }); pools.add(b.pool); }
      if (d) poolsFound.set(key, [...pools]);
    })
    .catch(() => { found.delete(key); });
  found.set(key, { at: Date.now(), p });
  return p;
}

/** The pools of the wallet's positions from the last good chain read of discoverBands (empty before one, or when it failed). */
export const discoveredPools = (chainId: string, owner: string): string[] => poolsFound.get(`${chainId}:${owner}`) ?? [];
