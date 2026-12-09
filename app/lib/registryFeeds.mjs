// Drift guard for the oracle feed addresses: chains.yaml must carry the registry's current ones (the chain registry, chains/<id>-<name>/oracle.json),
// unless an exception names the address the app keeps, the registry address it overrides, and why. Pure: the caller does the fetching.

const PLAIN_PAIR = /^[A-Z0-9]+\/USD$/;
const same = (a, b) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();

/**
 * The chain list of a config document: `chains` in the app's chains.yaml, `rome_dex_chains` in the deployment's group_vars
 * (the file production mounts). Throws when neither is a list, so a wrong file never passes as "no drift".
 * @param {unknown} doc
 * @returns {Array<object>}
 */
export function chainsOf(doc) {
  const list = doc?.chains ?? doc?.rome_dex_chains;
  if (!Array.isArray(list)) throw new Error("the config has no chain list: expected `chains` (chains.yaml) or `rome_dex_chains` (the deployment's group_vars)");
  return list;
}

/**
 * The part of a chain's registry record the guard compares: its status and the plain X/USD feeds that are not retired
 * (the -BOOK, -CACHED, -CACHEDPYTH and -SB variants are other adapters of the same pair).
 * @param {{ status?: string }} chainJson
 * @param {{ feeds?: Record<string, { address: string, status?: string }> }} oracleJson
 */
export function snapshotEntry(chainJson, oracleJson) {
  const feeds = {};
  for (const [pair, f] of Object.entries(oracleJson?.feeds ?? {})) {
    if (PLAIN_PAIR.test(pair) && f.status !== "retired") feeds[pair] = f.address;
  }
  return { status: chainJson?.status ?? "unknown", feeds };
}

/**
 * @param {Array<{ chainId: string | number, oracle?: { feeds?: Record<string, string> } }>} chains the app's chains
 * @param {Record<string, { status: string, feeds: Record<string, string> }>} snapshot per chain id, from snapshotEntry
 * @param {Record<string, Record<string, { address: string, registryAddress: string, reason: string }>>} exceptions what the app keeps on purpose;
 *   `registryAddress` is the registry's address the exception overrides: when the registry lists another one, the exception is re-checked (reported as drift)
 * @returns {{ drift: Array<{ chainId: string, pair: string, app: string, registry: string | null, exceptionFor?: string }>, unneededExceptions: Array<{ chainId: string, pair: string }>, skipped: string[] }}
 */
export function compareFeeds(chains, snapshot, exceptions) {
  const drift = [], unneededExceptions = [], skipped = [];
  for (const c of chains) {
    const chainId = String(c.chainId);
    const feeds = c.oracle?.feeds ?? {};
    if (Object.keys(feeds).length === 0) continue;
    const reg = snapshot[chainId];
    if (reg && reg.status !== "live") { skipped.push(chainId); continue; } // a retired chain is not served from the registry any more
    for (const [pair, app] of Object.entries(feeds)) {
      const registry = reg?.feeds?.[pair] ?? null;
      if (registry && same(app, registry)) {
        if (exceptions[chainId]?.[pair]) unneededExceptions.push({ chainId, pair });
        continue;
      }
      const ex = exceptions[chainId]?.[pair];
      if (ex && same(ex.address, app)) {
        if (same(ex.registryAddress, registry)) continue;
        drift.push({ chainId, pair, app, registry, exceptionFor: ex.registryAddress ?? null }); // the registry moved: re-check the exception
        continue;
      }
      drift.push({ chainId, pair, app, registry });
    }
  }
  return { drift, unneededExceptions, skipped };
}
