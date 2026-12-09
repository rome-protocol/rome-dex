// The price lookup behind GET /api/price, apart from Next.js so node --test pins it: a short per-symbol cache, one shared upstream read
// for callers that miss on the same symbols at the same moment, a timeout on that read, and the last-known price (or null) when it fails.
// Moved out of the route unchanged in behaviour; the route builds one resolver and calls it as before.
import { createSingleFlight } from "./singleFlight.mjs";

/** @typedef {{ price: number | null, decimals: number | null, updatedAt: number | null, stale: boolean | null, source: string | null } | null} PriceEntry */

function withTimeout(p, ms) {
  let timer;
  const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("price upstream timeout")), ms); });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

/**
 * @template [E=any]
 * @param {{
 *   fetchPrices: (symbols: string[], evmRpc: string, feeds: Record<string, string>, solanaRpc: string, pythShard: number) => Promise<Record<string, E | null>>,
 *   ttlMs: number, timeoutMs: number, maxEntries?: number, now?: () => number,
 * }} o
 * @returns {(list: string[], chainId: string, evmRpc: string, feeds: Record<string, string>, solanaRpc: string, pythShard: number) => Promise<Record<string, E | null>>}
 */
export function createPriceResolver({ fetchPrices, ttlMs, timeoutMs, maxEntries = 1000, now = Date.now }) {
  /** @type {Map<string, { v: E | null, at: number }>} key: `${chainId}:${symbol}`; never more than maxEntries, the oldest write goes first */
  const cache = new Map();
  const keep = (key, v, at) => {
    cache.delete(key); // re-insert last: Map order is oldest first
    cache.set(key, { v, at });
    while (cache.size > maxEntries) cache.delete(cache.keys().next().value);
  };
  // Callers that miss on the same symbols while one upstream read is running share that read (a page-load burst, or the moment the cache
  // expires, used to send one read per caller). Nothing is kept here: the cache above keeps the answer.
  const flight = createSingleFlight();

  /** Resolve prices for `list` on a chain: fresh cache hits return instantly; misses go upstream under a timeout; a slow or failed
   *  upstream falls back to cached (even if stale) or null, and never hangs. */
  return async function resolve(list, chainId, evmRpc, feeds, solanaRpc, pythShard) {
    const t = now();
    /** @type {Record<string, E | null>} */
    const out = {};
    /** @type {string[]} */
    const misses = [];
    for (const s of list) {
      const hit = cache.get(`${chainId}:${s}`);
      if (hit && t - hit.at < ttlMs) out[s] = hit.v;
      else misses.push(s);
    }
    if (misses.length) {
      // The read is keyed on the sorted, de-duplicated names, so the same symbols in another order share it. Answers are keyed by symbol.
      const names = [...new Set(misses)].sort();
      try {
        const fresh = await flight(JSON.stringify([chainId, names]), async () => {
          const got = await withTimeout(fetchPrices(names, evmRpc, feeds, solanaRpc, pythShard), timeoutMs);
          const at = now();
          for (const s of names) keep(`${chainId}:${s}`, got[s] ?? null, at);
          return got;
        });
        for (const s of misses) out[s] = fresh[s] ?? null;
      } catch {
        // Slow or failed upstream: last-known (even if past the TTL), else null. Bounded.
        for (const s of misses) out[s] = cache.get(`${chainId}:${s}`)?.v ?? null;
      }
    }
    return out;
  };
}
