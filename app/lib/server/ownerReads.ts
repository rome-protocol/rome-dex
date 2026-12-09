// The guard of each per-owner chain read, one per feature, per server process. It lives on globalThis because Next.js can load this file twice.
import { createOwnerRead } from "./ownerRead.mjs";
import { readOwnerReadSettings } from "./apiSettings.mjs";

const KEY = Symbol.for("rome-dex.owner-reads");
type OwnerRead = ReturnType<typeof createOwnerRead>;

/** The guard for the reads behind a feature switch ("orders": /api/orders; "clmm": /api/clmm-positions). Its own cache and limit, so the two never use up each other's budget. */
export function ownerRead(feature: "orders" | "clmm"): OwnerRead {
  const g = globalThis as Record<symbol, Partial<Record<string, OwnerRead>> | undefined>;
  const all = (g[KEY] ??= {});
  return (all[feature] ??= createOwnerRead({ feature, env: () => process.env, settings: readOwnerReadSettings() }));
}
