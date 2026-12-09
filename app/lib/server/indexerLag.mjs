// How far behind the DEX indexer is: seconds since the block time of the slot it is complete
// through (indexed_through.block_time). Read from the indexer's database, at most once every 10 seconds per process, and
// kept for /api/metrics (which must not wait on a database). Without ROME_DEX_DATABASE_URL there is no lag to report.
import { analyticsDb } from "./analyticsDb.mjs";

const TTL_MS = 10_000;

/**
 * @param {{ query: (text: string) => Promise<{ rows: any[] }>, now?: () => number, ttlMs?: number }} deps
 */
export function createLagReader({ query, now = Date.now, ttlMs = TTL_MS }) {
  /** @type {{ at: number, lagSeconds: number | null } | null} */
  let last = null;
  /** @type {Promise<number | null> | null} */
  let inFlight = null;
  async function fetchLag() {
    try {
      const row = (await query("SELECT block_time FROM indexed_through LIMIT 1")).rows[0];
      const t = row?.block_time == null ? null : Number(row.block_time);
      return t === null ? null : Math.max(0, Math.floor(now() / 1000) - t);
    } catch {
      return null; // the database cannot be read right now
    }
  }
  return {
    /** The lag in seconds; null when it is unknown. Reads the database at most once per ttl. */
    async read() {
      if (last && now() - last.at < ttlMs) return last.lagSeconds;
      inFlight ??= fetchLag().then((lagSeconds) => { last = { at: now(), lagSeconds }; return lagSeconds; }).finally(() => { inFlight = null; });
      return inFlight;
    },
    /** The last lag read, without waiting; undefined before the first read. */
    last: () => last?.lagSeconds,
  };
}

/**
 * How many unresolved actions the indexer has written, by reason (unresolved_actions), read at most once per ttl, for
 * /api/metrics (rome_dex_indexer_unresolved_total). Null when the table cannot be read (the series is then left out).
 * @param {{ query: (text: string) => Promise<{ rows: any[] }>, now?: () => number, ttlMs?: number }} deps
 */
export function createUnresolvedReader({ query, now = Date.now, ttlMs = TTL_MS }) {
  /** @type {{ at: number, counts: Record<string, number> | null } | null} */
  let last = null;
  /** @type {Promise<Record<string, number> | null> | null} */
  let inFlight = null;
  async function fetchCounts() {
    try {
      const rows = (await query("SELECT reason, count(*)::int AS n FROM unresolved_actions GROUP BY reason")).rows;
      // Every known reason is there from the start, at 0: a series that appears with its first row would make that first event invisible to rate() and increase().
      return { unknown_hash: 0, unrecoverable_signature: 0, unreadable_instruction: 0, ...Object.fromEntries(rows.map((r) => [String(r.reason), Number(r.n)])) };
    } catch {
      return null;
    }
  }
  return {
    async read() {
      if (last && now() - last.at < ttlMs) return last.counts;
      inFlight ??= fetchCounts().then((counts) => { last = { at: now(), counts }; return counts; }).finally(() => { inFlight = null; });
      return inFlight;
    },
    last: () => last?.counts,
  };
}

const KEY = Symbol.for("rome-dex.indexer-lag");
const UNRESOLVED_KEY = Symbol.for("rome-dex.indexer-unresolved");
function reader() {
  const db = analyticsDb();
  if (!db) return null;
  const g = /** @type {Record<symbol, any>} */ (globalThis);
  return (g[KEY] ??= createLagReader({ query: (text) => db.query(text) }));
}

/**
 * For /api/health: null when no indexer database is configured, otherwise { lagSeconds } (null inside when unknown).
 * Never waits on the database: it is the value the background watcher last read, so a database outage cannot slow the
 * health check down.
 */
export function indexerLagForHealth() {
  const r = reader();
  return r ? { lagSeconds: r.last() ?? null } : null;
}

/** For /api/metrics: the last lag read (undefined when there is none). */
export const lastIndexerLag = () => reader()?.last();

function unresolvedReader() {
  const db = analyticsDb();
  if (!db) return null;
  const g = /** @type {Record<symbol, any>} */ (globalThis);
  return (g[UNRESOLVED_KEY] ??= createUnresolvedReader({ query: (text) => db.query(text) }));
}

/** For /api/metrics: the last unresolved counts read by reason (undefined when there are none). */
export const lastUnresolved = () => unresolvedReader()?.last() ?? undefined;

/** Reads the lag (and the unresolved counts) every 10 seconds in the background. Does nothing without a database. */
export function startIndexerLagWatcher() {
  const r = reader();
  if (!r) return;
  const g = /** @type {Record<symbol, any>} */ (globalThis);
  if (g[Symbol.for("rome-dex.indexer-lag.timer")]) return;
  const u = unresolvedReader();
  const readAll = () => { void r.read(); void u?.read(); };
  readAll();
  g[Symbol.for("rome-dex.indexer-lag.timer")] = setInterval(readAll, TTL_MS).unref();
}
