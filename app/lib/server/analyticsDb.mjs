// The site's read-only view of the DEX indexer's database. One small pg pool per process, made on first
// use from ROME_DEX_DATABASE_URL; with that setting unset (local dev) there is no pool and `analyticsDb()` is null.
// The URL holds a password: it is never logged and never put in an error text.
import pg from "pg";

const KEY = Symbol.for("rome-dex.analytics-db");

/** @returns {import("pg").Pool | null} */
export function analyticsDb() {
  const url = process.env.ROME_DEX_DATABASE_URL;
  if (!url) return null;
  const g = /** @type {Record<symbol, any>} */ (globalThis);
  if (!g[KEY] || g[KEY].url !== url) {
    const pool = new pg.Pool({ connectionString: url, max: 3, statement_timeout: 10_000, connectionTimeoutMillis: 5_000 });
    pool.on("error", () => {}); // an idle connection dropping is not an error for the site: the next query connects again
    g[KEY] = { url, pool };
  }
  return g[KEY].pool;
}
