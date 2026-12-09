// The site's reader of the pool accounts the indexer keeps in Postgres (table pool_accounts, indexer/poolAccounts.mjs).
// It answers like a getMultipleAccounts, plus when each account was read, so the snapshot's age is the age of the
// indexer's read. No Next.js imports: the query function is passed in.
import { SnapshotUnavailableError } from "./poolSnapshot.mjs";

/**
 * @param {(text: string, params: unknown[]) => Promise<{ rows: { address: string, data: Uint8Array | null, read_at: number }[] }>} query
 * @returns {(keys: string[], opts?: { optional?: ReadonlySet<string> }) => Promise<({ data: Uint8Array | null, readAt: number } | null)[]>} answers in key order; data null = the account
 *   does not exist. A key with no row is "not in the database yet" and fails the read, unless it is `optional` (an open pool's own account: that pool is then unreadable, the rest are served): null.
 */
export function createDbAccountReader(query) {
  return async function readAccounts(keys, opts) {
    const { rows } = await query("SELECT address, data, read_at::float8 AS read_at FROM pool_accounts WHERE address = ANY($1::text[])", [keys]);
    const by = new Map(rows.map((r) => [r.address, r]));
    return keys.map((k) => {
      const r = by.get(k);
      if (!r && opts?.optional?.has(k)) return null;
      if (!r) throw new SnapshotUnavailableError("Pool data is not in the database yet. Try again in a moment.");
      return { data: r.data ?? null, readAt: Number(r.read_at) };
    });
  };
}
