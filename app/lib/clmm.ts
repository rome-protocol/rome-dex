"use client";

// CLMM config + pool reads for the app. Pool accounts come from the active chain's clmm config (ALL pools — the /clmm
// picker selects one; pools[0] is the default) plus device-local created/found pools resolved on demand.
// A configured pool's state and vault amounts are read from the site (/api/clmm, the indexer's snapshot); only a device
// pool, which the indexer does not know, is read from the chain through /rpc.

import { Connection, PublicKey } from "@solana/web3.js";
import type { ChainConfig } from "./chains/types";
import type { MyPool } from "./myPools";
import { tickArrayPdaFor } from "./clmm-create";
import { RpcReadError, AccountMissingError } from "./rpcRead.mjs";
import {
  decodePool, sqrtPriceToPrice, tickToPrice, TICK_ARRAY_SIZE, type ClmmPool,
} from "./clmm-quote";
import { parseClmmAnswer } from "./clmmAnswer.mjs";

// A read that fails on the network is NOT "the account does not exist": the two
// throw different errors (RpcReadError vs AccountMissingError) so the screen can
// say which. The raw network error is dropped (it can carry the RPC address).
async function readAccount(conn: Connection, pk: PublicKey, what: string) {
  let info;
  try { info = await conn.getAccountInfo(pk); } catch { throw new RpcReadError(""); }
  if (!info) throw new AccountMissingError(what);
  return info;
}
async function readAccounts(conn: Connection, pks: PublicKey[]) {
  try { return await conn.getMultipleAccountsInfo(pks); } catch { throw new RpcReadError(""); }
}

/** Flattened CLMM config for ONE pool (program + the pool's fields). */
export function clmmConfig(chain: ChainConfig) {
  if (!chain.clmm) return null;
  return {
    program: chain.clmm.program,
    ...chain.clmm.pools[0],
  };
}

export type ClmmConfigFlat = NonNullable<ReturnType<typeof clmmConfig>>;

/** ALL of the chain's config pools, flattened (picker order = config order). */
export function clmmPools(chain: ChainConfig): ClmmConfigFlat[] {
  if (!chain.clmm) return [];
  const { program } = chain.clmm;
  return chain.clmm.pools.map((p) => ({ program, ...p }));
}

/** Resolve a device-local created/found CLMM pool (myPools entry) into the same
 *  flat config shape the panel uses: tick spacing + current tick come from the
 *  pool account, and the initialized tick arrays around the price are derived
 *  (deterministic PDAs + one getMultipleAccounts probe — never a program scan). */
export async function resolveDevicePool(chain: ChainConfig, entry: MyPool): Promise<ClmmConfigFlat> {
  if (entry.kind !== "clmm") throw new Error("not a clmm pool");
  const conn = new Connection(chain.solanaRpc, "confirmed");
  const program = new PublicKey(entry.program);
  const poolPk = new PublicKey(entry.pool);
  const info = await readAccount(conn, poolPk, "This pool");
  const pool = decodePool(info.data);
  const span = TICK_ARRAY_SIZE * pool.tickSpacing;
  const center = Math.floor(pool.currentTick / span) * span;
  const starts = [center - 2 * span, center - span, center, center + span, center + 2 * span];
  const pdas = starts.map((s) => tickArrayPdaFor(program, poolPk, s)[0]);
  const infos = await readAccounts(conn, pdas);
  const tickArrays: Record<string, string> = {};
  infos.forEach((ai, i) => { if (ai) tickArrays[String(starts[i])] = pdas[i].toBase58(); });
  return {
    program: entry.program,
    pool: entry.pool,
    mint0: entry.mintA, mint1: entry.mintB,
    vault0: entry.vaultA, vault1: entry.vaultB,
    feePips: entry.feeBps * 100,
    tickSpacing: pool.tickSpacing,
    symbol0: entry.symbolA, symbol1: entry.symbolB,
    decimals0: entry.decimalsA, decimals1: entry.decimalsB,
    tickArrays,
  };
}

export interface ClmmPoolState extends ClmmPool {
  /** Human price (token1 per token0), decimals-adjusted. */
  price: number;
}

/** The site's answer for the chain's configured pools. RpcReadError when it could not be read (503 when its data is stale). */
async function fetchConfiguredPools(chain: ChainConfig) {
  let status = 0;
  let body: unknown = null;
  try {
    const res = await fetch(`/api/clmm?chain=${encodeURIComponent(chain.chainId)}`, { cache: "no-store" });
    status = res.status;
    body = await res.json().catch(() => null);
  } catch {
    throw new RpcReadError("");
  }
  const a = parseClmmAnswer(status, body);
  if (!a.ok) throw new RpcReadError("");
  return a.pools;
}

const isConfigured = (chain: ChainConfig, cfg: ClmmConfigFlat) => !!chain.clmm?.pools.some((p) => p.pool === cfg.pool);

/** A configured pool's snapshot entry, with its state present. */
async function configuredEntry(chain: ChainConfig, cfg: ClmmConfigFlat) {
  const entry = (await fetchConfiguredPools(chain)).find((p) => p.pool === cfg.pool);
  if (!entry) throw new RpcReadError("");
  if (!entry.state) throw new AccountMissingError("This pool");
  return { state: entry.state, tickArrays: entry.tickArrays ?? [] };
}

/** Read the live pool. A configured pool comes from the site's snapshot, a device pool from the chain. Throws
 *  AccountMissingError when the pool is not there, RpcReadError when it could not be read. */
export async function fetchClmmPool(chain: ChainConfig, cfgIn?: ClmmConfigFlat): Promise<ClmmPoolState> {
  const cfg = cfgIn ?? clmmConfig(chain);
  if (!cfg) throw new Error("no clmm on this chain");
  let pool: ClmmPool;
  if (isConfigured(chain, cfg)) {
    pool = (await configuredEntry(chain, cfg)).state;
  } else {
    const conn = new Connection(chain.solanaRpc, "confirmed");
    pool = decodePool((await readAccount(conn, new PublicKey(cfg.pool), "This pool")).data);
  }
  return { ...pool, price: sqrtPriceToPrice(pool.sqrtPrice, cfg.decimals0, cfg.decimals1) };
}

/** A configured pool with its tick arrays, both from ONE snapshot (one slot), so the pool's fee growth and a band's edge
 *  ticks never come from different moments. Null for a device pool, which the site does not know. */
export async function fetchConfiguredPoolWithTicks(chain: ChainConfig, cfg: ClmmConfigFlat) {
  if (!isConfigured(chain, cfg)) return null;
  const { state, tickArrays } = await configuredEntry(chain, cfg);
  return { pool: { ...state, price: sqrtPriceToPrice(state.sqrtPrice, cfg.decimals0, cfg.decimals1) } as ClmmPoolState, tickArrays };
}

/** Both vault amounts of every configured pool, by pool address (null: that vault could not be read). */
export async function fetchClmmVaults(chain: ChainConfig): Promise<Map<string, { vault0: bigint | null; vault1: bigint | null }>> {
  const pools = await fetchConfiguredPools(chain);
  return new Map(pools.map((p) => [p.pool, { vault0: p.vault0, vault1: p.vault1 }]));
}

/** The pool's providable price window (from ITS tick arrays — each pool's
 *  arrays are seeded around its own price), for the read view. */
export function poolBandPrices(chain: ChainConfig, cfgIn?: ClmmConfigFlat): { lower: number; upper: number } {
  const cfg = cfgIn ?? clmmConfig(chain);
  if (!cfg) throw new Error("no clmm on this chain");
  const starts = Object.keys(cfg.tickArrays).map(Number);
  if (starts.length === 0) return { lower: 0, upper: 0 }; // a pool with no price-range account yet has no providable band
  const span = 88 * cfg.tickSpacing;
  return {
    lower: tickToPrice(Math.min(...starts), cfg.decimals0, cfg.decimals1),
    upper: tickToPrice(Math.max(...starts) + span - cfg.tickSpacing, cfg.decimals0, cfg.decimals1),
  };
}
