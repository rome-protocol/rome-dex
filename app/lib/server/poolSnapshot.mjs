// The pool snapshot. One per server process per served chain: every pool account the site reads (swap
// state, both vaults and the LP mint of each fee tier, plus the CLMM pools, their vaults and the farm) is read about once
// a second from `readAccounts`, one read at a time. In production that is the site database, which the indexer fills from
// Helius every 3 s (indexer/poolAccounts.mjs); only local dev without a database reads the chain itself (snapshots.ts).
// /api/pools, /api/tiers, /api/state and /api/quote answer from the last good snapshot, so a page view costs no Solana call.
// A failed read keeps the last good snapshot and never turns into a zero reserve; a pool that will not decode is null.
// Data older than POOL_DATA_MAX_AGE_MS is refused (freshView). Before the first good snapshot readers get a
// SnapshotUnavailableError (the routes answer 503). No Next.js imports: the reader of the accounts is passed in.
import { decodeSwapV2, reservesFromVaults } from "../swapState.mjs";
import { safeErrorMessage } from "./solanaRpc.mjs";

export const SNAPSHOT_INTERVAL_MS = 1_000;
/** Pool data older than this is not quoted: the site says so instead of answering from it. */
export const POOL_DATA_MAX_AGE_MS = 10_000;
/** The most keys one getMultipleAccounts call may carry. */
export const MAX_KEYS_PER_READ = 100;

/** No good snapshot yet, so there is nothing true to answer with. */
export class SnapshotUnavailableError extends Error {
  constructor(message = "Pool data is not ready yet. Try again in a moment.") {
    super(message);
    this.name = "SnapshotUnavailableError";
  }
}

/**
 * The tiers of `all` whose pool the snapshot could read. Nothing configured (`all` empty) answers an empty list, as before the snapshot
 * existed; tiers configured but none readable throws SnapshotUnavailableError (the routes answer 503).
 * @template {{ swapState: string }} T
 * @param {readonly T[]} all
 * @param {{ tiers: { get(key: string): unknown } }} snap
 * @param {string} [message]
 * @returns {T[]}
 */
export function readableTiers(all, snap, message = "No pool can be read right now. Try again in a moment.") {
  const readable = all.filter((t) => snap.tiers.get(t.swapState));
  if (all.length > 0 && readable.length === 0) throw new SnapshotUnavailableError(message);
  return readable;
}

/** An open pool (source "open"): a pool anyone created and the book lists. Its accounts may be missing or old without the configured pools suffering. */
const isOpenTier = (t) => t.source === "open";
const tierKeysOf = (t) => [t.swapState, t.vaultA, t.vaultB, t.poolMint];

/** The groups of one read: the configured groups, then one group (the pool's four accounts, read together) for each open tier of the moment. */
export function snapshotGroups(configuredGroups, tiers) {
  return [...configuredGroups, ...tiers.filter(isOpenTier).map(tierKeysOf)];
}

/** Every account to read for these tiers (then `extra`), each once, in a stable order. */
export function snapshotKeys(tiers, extra = []) {
  const keys = [];
  const seen = new Set();
  for (const k of [...tiers.flatMap((t) => [t.swapState, t.vaultA, t.vaultB, t.poolMint]), ...extra]) {
    if (!seen.has(k)) { seen.add(k); keys.push(k); }
  }
  return keys;
}

/** The accounts one chain entry needs, in groups that must be read together: each CLMM pool with its two vaults and its
 *  tick arrays (so the pool and its ticks come from one slot); every other account is a group of its own. */
export function chainPoolKeyGroups(chain) {
  const groups = snapshotKeys(chain.dex?.tiers ?? []).map((k) => [k]);
  for (const p of chain.clmm?.pools ?? []) groups.push([p.pool, p.vault0, p.vault1, ...Object.values(p.tickArrays ?? {})]);
  const farm = chain.dex?.farm?.farm;
  if (typeof farm === "string" && farm !== "") groups.push([farm]);
  return groups;
}

/** Every account one chain entry needs, each once, in a stable order. */
export function chainPoolKeys(chain) {
  return [...new Set(chainPoolKeyGroups(chain).flat())];
}

/** Where the pool accounts come from: the site database, the chain (local dev with no database only), or nowhere. */
export function poolSource(env = process.env) {
  if (env.ROME_DEX_DATABASE_URL) return "database";
  return env.NODE_ENV !== "production" ? "chain" : "none";
}

/** The view, or a SnapshotUnavailableError when its data is more than `maxAgeMs` old. */
export function freshView(view, maxAgeMs = POOL_DATA_MAX_AGE_MS) {
  if (view.ageMs > maxAgeMs) {
    throw new SnapshotUnavailableError(`Pool data is out of date right now (last read ${Math.round(view.ageMs / 1000)} s ago), so nothing is quoted. Try again in a moment.`);
  }
  return view;
}

/** Splits keys into reads of at most `size`. */
export function chunk(keys, size = MAX_KEYS_PER_READ) {
  const out = [];
  for (let i = 0; i < keys.length; i += size) out.push(keys.slice(i, i + size));
  return out;
}

/**
 * Packs key groups into reads of at most `size` keys, each key once, never splitting a group across reads (the keys of a
 * group are read in one call, so they share one slot). A group of more than `size` keys cannot fit one read: it is split
 * and `onSplit(group)` says so.
 * @param {readonly (readonly string[])[]} groups
 * @param {number} [size]
 * @param {(group: string[]) => void} [onSplit]
 * @returns {string[][]}
 */
export function chunkGroups(groups, size = MAX_KEYS_PER_READ, onSplit) {
  const placed = new Set();
  const chunks = [];
  let cur = [];
  for (const g of groups) {
    const fresh = [...new Set(g)].filter((k) => !placed.has(k));
    if (fresh.length === 0) continue;
    fresh.forEach((k) => placed.add(k));
    if (fresh.length > size) {
      onSplit?.(fresh);
      if (cur.length > 0) { chunks.push(cur); cur = []; }
      chunks.push(...chunk(fresh, size));
      continue;
    }
    if (cur.length + fresh.length > size) { chunks.push(cur); cur = []; }
    cur.push(...fresh);
  }
  if (cur.length > 0) chunks.push(cur);
  return chunks;
}

function u64At(bytes, offset) {
  let v = 0n;
  for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(bytes[offset + i]);
  return v;
}

// SPL token account: mint 0-32, owner 32-64, amount 64-72 (165 bytes; token-2022 accounts are longer).
export function tokenAccountAmount(data) {
  return data && data.length >= 165 ? u64At(data, 64) : null;
}
// The LP units the program counts in every LP computation but never mints (program MINIMUM_LP_SUPPLY: the
// virtual lock set at CreatePool). Everything the app calls "LP supply" is the mint supply plus this.
export const MINIMUM_LP_SUPPLY = 1_000n;
// SPL mint: authority option 0-4, authority 4-36, supply 36-44 (82 bytes).
export function mintSupply(data) {
  return data && data.length >= 82 ? u64At(data, 36) : null;
}

/**
 * Reads the pool numbers out of the accounts of one read. A pool whose accounts are missing or will not decode (a closed
 * pool, a tier listed before its pool exists, an old-layout pool) is a fact about that pool: its entry is null and it is
 * named in `bad`. It is never a zero, and it never takes the other pools down with it.
 * @param {readonly { swapState: string, vaultA: string, vaultB: string, poolMint: string }[]} tiers
 * @param {Map<string, { data: Uint8Array } | null>} accounts account address to its account (null when it does not exist)
 * @returns {{ pools: Map<string, { reserveA: bigint, reserveB: bigint, lpSupply: bigint, feesAccruedA: bigint, feesAccruedB: bigint } | null>, bad: { swapState: string, why: string }[] }}
 */
export function decodeSnapshot(tiers, accounts) {
  const pools = new Map();
  const bad = [];
  for (const t of tiers) {
    try {
      const state = accounts.get(t.swapState);
      let decoded = null;
      try { decoded = state ? decodeSwapV2(state.data) : null; } catch { decoded = null; }
      if (!decoded || !decoded.isInitialized) throw new Error("the pool account is missing or unreadable");
      const a = tokenAccountAmount(accounts.get(t.vaultA)?.data);
      const b = tokenAccountAmount(accounts.get(t.vaultB)?.data);
      if (a === null || b === null) throw new Error("a vault account is missing or unreadable");
      const minted = mintSupply(accounts.get(t.poolMint)?.data);
      if (minted === null) throw new Error("the LP mint account is missing or unreadable");
      const lp = minted + MINIMUM_LP_SUPPLY; // the supply the program prices LP on
      const { reserveA, reserveB, feesAccruedA, feesAccruedB } = reservesFromVaults({ vaultA: a, vaultB: b, decoded });
      pools.set(t.swapState, { reserveA, reserveB, lpSupply: lp, feesAccruedA, feesAccruedB });
    } catch (e) {
      pools.set(t.swapState, null);
      bad.push({ swapState: t.swapState, why: e instanceof Error ? e.message : String(e) });
    }
  }
  return { pools, bad };
}

/**
 * @param {object} opts
 * @typedef {{ swapState: string, vaultA: string, vaultB: string, poolMint: string }} SnapTier
 * @param {readonly SnapTier[] | (() => readonly SnapTier[] | Promise<readonly SnapTier[]>)} opts.tiers the pools to decode; a function is asked at the start of every read
 * @param {readonly string[]} [opts.keys] every account to read (default: the tiers' four); only the tiers are decoded
 * @param {readonly (readonly string[])[] | ((tiers: readonly any[]) => readonly (readonly string[])[] | Promise<readonly (readonly string[])[]>)} [opts.groups] the same accounts in groups that are read together (default: one each); a function takes the tiers of that read
 * @param {(keys: string[], opts: { optional: ReadonlySet<string> }) => Promise<({ data: Uint8Array | null, readAt?: number } | null)[]>} opts.readAccounts one read, answers in key order; readAt = unix ms the account was read.
 *   `optional` names the keys that belong to open pools only: the reader answers null for one it does not have, instead of failing the read.
 * @param {string} [opts.label] names the chain in log lines
 * @param {number} [opts.intervalMs]
 * @param {() => number} [opts.now]
 * @param {(line: string) => void} [opts.log]
 * @param {() => void} [opts.onReadFailed] called once for every failed read (metrics)
 */
export function createPoolSnapshot({ tiers: tiersOpt, keys, groups: groupsOpt, readAccounts, label = "chain", intervalMs = SNAPSHOT_INTERVAL_MS, now = Date.now, log = (l) => console.warn(l), onReadFailed }) {
  // `tiers` and `groups` may be functions (sync or async), asked at the start of every read: the list of pools can change while the snapshot
  // runs (open pools are listed and delisted) and the next read simply takes the new list. The snapshot is never replaced for it, so the last
  // good read keeps being served and nothing answers 503 in between. `groups` then takes the tiers of that read.
  const tiersOf = typeof tiersOpt === "function" ? tiersOpt : () => tiersOpt;
  const groupsFor = (t) => (typeof groupsOpt === "function" ? groupsOpt(t) : groupsOpt ?? [...(keys ?? snapshotKeys(t))].map((k) => [k]));
  /** @type {{ at: number, tiers: ReturnType<typeof decodeSnapshot>["pools"], bad: ReturnType<typeof decodeSnapshot>["bad"], accounts: Map<string, Uint8Array | null>, openReadAt: Map<string, number> } | null} */
  let good = null;
  /** @type {{ message: string, at: number } | null} */
  let lastError = null;
  let inflight = null;
  let running = false;
  let timer = null;
  let loggedFailing = false;
  const loggedBad = new Set(); // pools already reported as unreadable, so each is logged once

  async function readOnce() {
    const tiers = await tiersOf();
    const groups = await groupsFor(tiers);
    // The age of the data, and whether a read fails, are the CONFIGURED accounts' business. An open pool comes and goes (listed, delisted, hidden, its
    // price feed down); when the indexer stops reading one the book still lists, its rows go old, and that must cost that pool only, never the chain.
    const core = new Set(tiers.filter((t) => !isOpenTier(t)).flatMap(tierKeysOf));
    const optional = new Set(tiers.filter(isOpenTier).flatMap(tierKeysOf).filter((k) => !core.has(k)));
    const accounts = new Map();
    const readAts = [];
    const parts = chunkGroups(groups, MAX_KEYS_PER_READ, (g) => log(`[pool-snapshot] ${label}: ${g[0]} with its accounts is ${g.length} keys, more than one read, so they may come from different slots`));
    const answers = await Promise.all(parts.map((p) => readAccounts(p, { optional })));
    parts.forEach((p, i) => {
      if (!Array.isArray(answers[i]) || answers[i].length !== p.length) throw new Error("the read returned the wrong number of accounts");
      p.forEach((k, j) => {
        const e = answers[i][j];
        if (e && !optional.has(k)) readAts.push(e.readAt);
        accounts.set(k, e && e.data ? e : null);
      });
    });
    // An open pool is readable only while ALL its accounts are there and none is older than the limit; otherwise it is left out (named in `bad`).
    const t0 = now();
    const openReadAt = new Map(); // each served open pool's oldest account read time, so its age can be checked again when the snapshot is served
    for (const t of tiers) {
      if (!isOpenTier(t)) continue;
      const gone = tierKeysOf(t).some((k) => { const e = accounts.get(k); return !e || (typeof e.readAt === "number" && t0 - e.readAt > POOL_DATA_MAX_AGE_MS); });
      if (gone) { accounts.set(t.swapState, null); continue; }
      const times = tierKeysOf(t).map((k) => accounts.get(k)?.readAt);
      if (times.every((x) => typeof x === "number")) openReadAt.set(t.swapState, Math.min(...times));
    }
    // Answers that say when they were read (the database) set the age of the data; otherwise it is when this read landed.
    const at = readAts.length > 0 && readAts.every((x) => typeof x === "number") ? Math.min(...readAts) : null;
    const raw = new Map([...accounts].map(([k, e]) => [k, e ? e.data : null]));
    return { ...decodeSnapshot(tiers, accounts), at, accounts: raw, openReadAt };
  }

  /** Reads now, one read at a time: a call while a read is running waits for that read. Never throws. */
  function refresh() {
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        // Stamped when the read lands, not when it started: a slow first upstream must not make good data look old.
        const fresh = await readOnce();
        good = { at: fresh.at ?? now(), tiers: fresh.pools, bad: fresh.bad, accounts: fresh.accounts, openReadAt: fresh.openReadAt };
        const stillBad = new Set(fresh.bad.map((b) => b.swapState));
        for (const b of fresh.bad) {
          if (!loggedBad.has(b.swapState)) { loggedBad.add(b.swapState); log(`[pool-snapshot] ${label}: pool ${b.swapState} cannot be read (${b.why}); the other pools are served`); }
        }
        for (const k of [...loggedBad]) if (!stillBad.has(k)) loggedBad.delete(k);
        if (loggedFailing) { loggedFailing = false; log(`[pool-snapshot] ${label}: reading again`); }
      } catch (e) {
        lastError = { message: safeErrorMessage(e), at: now() };
        try { onReadFailed?.(); } catch { /* a metrics fault never changes the snapshot */ }
        if (!loggedFailing) { loggedFailing = true; log(`[pool-snapshot] ${label}: read failed${good ? ", serving the last good snapshot" : ""}: ${lastError.message}`); }
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  }

  /** Starts the loop: a read now, then one about every `intervalMs`. The timer does not keep the process alive. */
  function start() {
    if (running) return;
    running = true;
    const tick = async () => {
      const began = now();
      await refresh();
      if (!running) return;
      timer = setTimeout(tick, Math.max(0, intervalMs - (now() - began)));
      timer.unref?.();
    };
    void tick();
  }

  function stop() {
    running = false;
    if (timer) clearTimeout(timer);
    timer = null;
  }

  /** The last good snapshot with its age, or null before the first one. `error` is the latest failed read, if any. */
  function read() {
    if (!good) return null;
    // An open pool is held to the age limit when the snapshot is served too (a read that fails leaves the last good one in place, and its open pools must not
    // be quoted at more than the limit while the configured pools are refused at it). The stored snapshot is not changed; the answer is a copy.
    const t0 = now();
    const stale = [...good.openReadAt].filter(([, readAt]) => t0 - readAt > POOL_DATA_MAX_AGE_MS).map(([k]) => k);
    const tiers = stale.length === 0 ? good.tiers : new Map([...good.tiers].map(([k, v]) => [k, stale.includes(k) ? null : v]));
    return {
      ageMs: Math.max(0, t0 - good.at),
      tiers,
      accounts: good.accounts,
      unreadable: [...good.bad.map((b) => b.swapState), ...stale.filter((k) => !good.bad.some((b) => b.swapState === k))],
      error: lastError && lastError.at >= good.at ? { message: lastError.message, ageMs: Math.max(0, now() - lastError.at) } : null,
    };
  }

  /** What a chain's health check needs: the age of the last good snapshot (null before the first) and the latest error. */
  function status() {
    const r = read();
    return { ageMs: r ? r.ageMs : null, error: r ? r.error : lastError ? { message: lastError.message, ageMs: Math.max(0, now() - lastError.at) } : null };
  }

  return { refresh, start, stop, read, status };
}
