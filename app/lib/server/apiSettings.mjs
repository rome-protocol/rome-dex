// The settings of the app's own API limits, read from the environment with a default each: the /api/price cache and symbol count, and the
// per-owner chain reads (/api/orders, /api/clmm-positions). No Next.js imports, so node --test pins it.
import { intFromEnv } from "./solanaRpc.mjs";

export const PRICE_DEFAULTS = Object.freeze({ ttlMs: 15_000, maxEntries: 500, maxSymbols: 50 });
export const OWNER_READ_DEFAULTS = Object.freeze({ ttlMs: 10_000, maxEntries: 2_000, perMinute: 60 });

export const readPriceSettings = (env = process.env) => ({
  ttlMs: intFromEnv(env, "PRICE_CACHE_TTL_MS", PRICE_DEFAULTS.ttlMs),
  maxEntries: intFromEnv(env, "PRICE_CACHE_MAX_ENTRIES", PRICE_DEFAULTS.maxEntries),
  maxSymbols: intFromEnv(env, "PRICE_MAX_SYMBOLS", PRICE_DEFAULTS.maxSymbols),
});

export const readOwnerReadSettings = (env = process.env) => ({
  ttlMs: intFromEnv(env, "OWNER_READ_CACHE_TTL_MS", OWNER_READ_DEFAULTS.ttlMs),
  maxEntries: intFromEnv(env, "OWNER_READ_CACHE_MAX_ENTRIES", OWNER_READ_DEFAULTS.maxEntries),
  perMinute: intFromEnv(env, "OWNER_READ_MAX_PER_MINUTE", OWNER_READ_DEFAULTS.perMinute),
});
