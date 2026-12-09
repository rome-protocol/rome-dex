// The guard in front of a per-owner chain read (/api/orders, /api/clmm-positions): the feature switch, a per-client limit, and a short cache
// per key (one shared load per key at a time). No Next.js imports, so node --test pins it.
import { featureServed } from "../features.mjs";
import { createRateLimiter } from "./rateLimit.mjs";
import { createStaleCache } from "./staleCache.mjs";

/**
 * @param {{ feature: string, env: () => Record<string, string | undefined>, settings: { ttlMs: number, maxEntries: number, perMinute: number }, now?: () => number }} o
 */
export function createOwnerRead({ feature, env, settings, now }) {
  const allow = createRateLimiter({ max: settings.perMinute, windowMs: 60_000, now });
  // staleMs equals ttlMs: a copy past its TTL is never served, a failed load is an error.
  const cache = createStaleCache({ ttlMs: settings.ttlMs, staleMs: settings.ttlMs, maxEntries: settings.maxEntries, now });
  return {
    /** The refusal to answer with before any read (404 when the feature is off, 429 over the client's limit), or null. */
    gate(client) {
      if (!featureServed(env(), feature)) return { status: 404, error: "Not found" };
      if (!allow(client)) return { status: 429, error: "Too many requests" };
      return null;
    },
    /** @template T @param {string} key @param {() => Promise<T>} load @returns {Promise<T>} */
    read: (key, load) => cache.get(key, load),
  };
}
