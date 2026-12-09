// One pool snapshot per served chain in this server process. The registry lives on globalThis because
// Next.js can load this file twice, once for the boot hook (instrumentation.ts) and once for the routes, and both
// must see the same loops. The accounts come from the site database (poolSource "database": the indexer reads the chain
// once for every copy), from the chain only in local dev with no database ("chain"), and from nowhere otherwise ("none").
import { PublicKey } from "@solana/web3.js";
import type { ChainConfig } from "../chains/types";
import { chainPoolKeyGroups, chainPoolKeys, createPoolSnapshot, poolSource, snapshotGroups, SnapshotUnavailableError } from "./poolSnapshot.mjs";
import { createDbAccountReader } from "./poolDb.mjs";
import { analyticsDb } from "./analyticsDb.mjs";
import { solanaConnection } from "./solanaRpc.mjs";
import { recordSnapshotFailure } from "./appMetrics.mjs";

type Tiers = readonly { swapState: string; vaultA: string; vaultB: string; poolMint: string; source?: string }[];
/** The tiers the snapshot reads, asked at the start of every read: the configured tiers plus the listed open pools of the moment. */
type TiersNow = () => Tiers | Promise<Tiers>;
type Snapshot = ReturnType<typeof createPoolSnapshot>;
const KEY = Symbol.for("rome-dex.pool-snapshots");
const registry = ((globalThis as Record<symbol, unknown>)[KEY] ??= new Map<string, { fingerprint: string; snap: Snapshot }>()) as Map<string, { fingerprint: string; snap: Snapshot }>;

// The configured accounts of one chain entry, worked out once (chains.yaml gives the same entry until it is reloaded).
const configured = new WeakMap<object, { keys: string; groups: string[][] }>();
const configuredOf = (cfg: ChainConfig) => {
  let c = configured.get(cfg);
  if (!c) configured.set(cfg, (c = { keys: chainPoolKeys(cfg).join(","), groups: chainPoolKeyGroups(cfg) }));
  return c;
};

function accountReader(source: string, cfg: ChainConfig) {
  if (source === "database") {
    const db = analyticsDb();
    return createDbAccountReader((text: string, params: unknown[]) => db!.query(text, params));
  }
  if (source === "chain") {
    const connection = solanaConnection(cfg.solanaRpc, "confirmed");
    return (keys: string[]) => connection.getMultipleAccountsInfo(keys.map((k) => new PublicKey(k)), "confirmed");
  }
  return async () => { throw new SnapshotUnavailableError("No pool database is configured (ROME_DEX_DATABASE_URL), so there is no pool data."); };
}

/**
 * The chain's snapshot. The first call creates it and starts its loop. A changed CONFIGURED account (pool, vault or LP mint) or node address replaces it
 * (that chain answers 503 for about a second, until the new loop's first read). Open pools listed or delisted do NOT: `tiers` is a function the loop asks at
 * the start of every read, so the list of accounts changes under the running snapshot and the last good read keeps being served.
 * A listed open pool's four accounts are read together, like the indexer wrote them.
 */
export function ensureSnapshot(cfg: ChainConfig, tiers: TiersNow): Snapshot {
  const source = poolSource();
  const fingerprint = `${source}|${cfg.solanaRpc}|${configuredOf(cfg).keys}`;
  const have = registry.get(cfg.chainId);
  if (have && have.fingerprint === fingerprint) return have.snap;
  have?.snap.stop();
  const snap = createPoolSnapshot({
    tiers,
    groups: (now: Tiers) => snapshotGroups(configuredOf(cfg).groups, now),
    label: `chain ${cfg.chainId}`,
    onReadFailed: () => recordSnapshotFailure(cfg.chainId),
    readAccounts: accountReader(source, cfg),
  });
  registry.set(cfg.chainId, { fingerprint, snap });
  snap.start();
  return snap;
}

/** Stops and forgets the snapshot of every chain that is no longer in the chains file. */
export function dropSnapshotsExcept(chainIds: string[]) {
  const keep = new Set(chainIds);
  for (const [id, have] of registry) {
    if (!keep.has(id)) { have.snap.stop(); registry.delete(id); }
  }
}

/** Age of the chain's last good snapshot (null before the first) and the latest read error. */
export function snapshotStatuses(cfg: ChainConfig, tiers: TiersNow) {
  return ensureSnapshot(cfg, tiers).status();
}
