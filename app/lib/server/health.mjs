// The /api/health answer. HTTP 200 with { ok: true, poolSource, chains: { "<chainId>": { snapshotAgeMs } }, indexer }
// when every served chain's pool data is at most 10 seconds old (the age of the indexer's read in the site database); HTTP 503
// with { ok: false, reason, poolSource, chains, indexer } otherwise, including before the first snapshot (snapshotAgeMs is
// null then) and when poolSource is "none" (no database in production). It holds no upstream address.
// `indexer` is { lagSeconds } (seconds since the block time of the slot the DEX indexer is complete through; null inside
// when the database cannot be read right now), or null when no indexer database is configured. A lagging indexer never
// makes the answer a 503: the site works without it.

export const HEALTH_MAX_AGE_MS = 10_000;

/**
 * @param {Record<string, number | null>} ages snapshot age in milliseconds per served chain id (null: no snapshot yet)
 * @param {number} [maxAgeMs]
 * @param {{ lagSeconds: number | null } | null} [indexer]
 * @param {"database" | "chain" | "none"} [poolSource] where the pool data comes from (lib/server/poolSnapshot.mjs poolSource)
 * @returns {{ status: number, body: { ok: boolean, reason?: string, poolSource: string, chains: Record<string, { snapshotAgeMs: number | null }>, indexer: { lagSeconds: number | null } | null } }}
 */
export function buildHealth(ages, maxAgeMs = HEALTH_MAX_AGE_MS, indexer = null, poolSource = "database") {
  const chains = {};
  const problems = [];
  if (poolSource === "none") problems.push("no pool database is configured");
  for (const [id, age] of Object.entries(ages)) {
    chains[id] = { snapshotAgeMs: age === null ? null : Math.round(age) };
    if (age === null) problems.push(`chain ${id}: no pool snapshot yet`);
    else if (age > maxAgeMs) problems.push(`chain ${id}: the pool snapshot is ${Math.round(age / 1000)} s old`);
  }
  if (Object.keys(chains).length === 0) problems.push("no chain is served");
  if (problems.length === 0) return { status: 200, body: { ok: true, poolSource, chains, indexer } };
  return { status: 503, body: { ok: false, reason: problems.join("; "), poolSource, chains, indexer } };
}
