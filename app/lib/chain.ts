// Server-side pool read layer for rome-dex: pool reserves, LP supply and per-tier
// state for a GIVEN chain (resolved per-request from ?chain via lib/chains/server.mjs).
// Key-less: all writes (swap / add / remove) sign only with the user's connected
// wallet on the client. Tiers come from the active ChainConfig (chains.yaml ->
// cfg.dex.tiers).
//
// Nothing here calls Solana while a request is served: every number comes from the
// pool snapshot (lib/server/poolSnapshot.mjs), which one loop per chain refreshes
// about once a second. Before the first good snapshot these functions throw
// SnapshotUnavailableError (the routes answer 503), never zeros.
import type { ChainConfig } from "./chains/types";
import { readChains } from "./chains/server.mjs";
import { dropSnapshotsExcept, ensureSnapshot, snapshotStatuses } from "./server/snapshots";
import { freshView, readableTiers, SnapshotUnavailableError } from "./server/poolSnapshot.mjs";
import { openBook, openServing } from "./server/openPools";
import { loadOpenTiers } from "./server/openBook.mjs";

// A pool of one pair at one fee tier. Every entry carries its pair identity so
// the app is multi-pair — see each chain's dex.tiers in chains.yaml.
export interface PoolInfo {
  program: string;
  swapState: string;
  authority: string;
  mintA: string;
  mintB: string;
  vaultA: string;
  vaultB: string;
  poolMint: string;
}
export interface TierPool extends PoolInfo {
  pairId: string;
  pairName: string;
  poolId: number;
  tier: string;
  bps: number;
  feeTradeNum: number;
  feeTradeDen: number;
  feeOwnerNum: number;
  feeOwnerDen: number;
  decimalsA: number;
  decimalsB: number;
  symbols?: { A?: string; B?: string };
  symbolA?: string;
  symbolB?: string;
  /** Set on an open pool (lib/server/openBook.mjs); a configured tier has none of these. */
  source?: "open";
  listed?: boolean;
  routable?: boolean;
  creator?: string | null;
  listing?: { status: string; reason: string | null; tvlUsd: number | null };
  tokenA?: OpenToken;
  tokenB?: OpenToken;
}
/** What the site knows of one token of an open pool. */
export interface OpenToken { mint: string; symbol: string; name: string | null; decimals: number | null; tokenProgram: string | null; verified: boolean; lookalikeOf: string | null; configured: boolean }

const symOf = (t: TierPool) => ({
  A: t.symbols?.A ?? t.symbolA ?? "A",
  B: t.symbols?.B ?? t.symbolB ?? "B",
});

// Normalize a chain's raw dex.tiers into full TierPool entries: fill
// pairId/pairName/poolId/decimals when absent so the app tolerates both the
// multi-pair shape and a legacy single-pair one. (Was the module-level TIERS
// build; now per-chain.) The runtime entries carry every field (chains.yaml
// dex.tiers), so the cast is safe.
//
// Built once per chain entry: readChains() hands out the same entries until chains.yaml is reloaded, so the routes (several call this on
// every request) read one shared list instead of rebuilding every tier object each time. The list is typed readonly: copy it before sorting or adding.
const builtTiers = new WeakMap<ChainConfig, readonly TierPool[]>();
export function buildTiers(cfg: ChainConfig): readonly TierPool[] {
  const kept = builtTiers.get(cfg);
  if (kept) return kept;
  const raw = (cfg.dex.tiers ?? []) as unknown as TierPool[];
  const built = raw.map((t) => {
    const s = symOf(t);
    return {
      ...t,
      pairId: t.pairId ?? `${s.A}-${s.B}`,
      pairName: t.pairName ?? `${s.A} / ${s.B}`,
      poolId: t.poolId ?? t.bps,
      decimalsA: t.decimalsA ?? 6,
      decimalsB: t.decimalsB ?? 9,
    };
  });
  builtTiers.set(cfg, built);
  return built;
}

// The configured tiers plus the listed open pools, as the database last said (lib/server/openBook.mjs; the book is empty with the open-pools switch off).
// One array per chain until the listed pools change, so callers can keep it. Typed readonly: copy it before sorting or adding.
const booked = new WeakMap<ChainConfig, { listed: unknown; tiers: readonly TierPool[] }>();
export function bookTiers(cfg: ChainConfig): readonly TierPool[] {
  const base = buildTiers(cfg);
  const listed = openBook().listed(cfg) as TierPool[];
  if (listed.length === 0) return base;
  const kept = booked.get(cfg);
  if (kept && kept.listed === listed) return kept.tiers;
  const tiers = [...base, ...listed];
  booked.set(cfg, { listed, tiers });
  return tiers;
}

/** The tiers a request is answered from: with open pools (the switch is on for this request) or the configured ones only, exactly as before. */
export const tiersFor = (cfg: ChainConfig, open: boolean): readonly TierPool[] => (open ? bookTiers(cfg) : buildTiers(cfg));

/** The tiers the pool snapshot reads, asked at the start of every one of its reads: the book is refreshed here (a database read, at most every 10 s) when the switch is on. */
async function snapshotTiers(cfg: ChainConfig): Promise<readonly TierPool[]> {
  const mode = openServing();
  if (mode === "off") return buildTiers(cfg);
  // A slow database read must not hold back the configured pools' read: wait a moment, then go on with the list as it was (the read finishes in the background).
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([loadOpenTiers(openBook(), cfg, mode), new Promise<void>((done) => { timer = setTimeout(done, 2_000); timer.unref?.(); })]);
  if (timer) clearTimeout(timer);
  return bookTiers(cfg);
}

export function defaultPairId(cfg: ChainConfig): string {
  return buildTiers(cfg)[0]?.pairId ?? "USDC-SOL";
}

// The default pool for a chain = its default pair's 0.30% tier (historical default).
function defaultPool(tiers: readonly TierPool[]): TierPool {
  const pid = tiers[0]?.pairId ?? "USDC-SOL";
  return (
    tiers.find((t) => t.pairId === pid && t.tier === "0.30%") ??
    tiers.find((t) => t.pairId === pid) ??
    tiers[0]
  );
}

// Fees (BigInt) for a tier entry — the shape lib/quote.ts consumes.
export function tierFees(t: TierPool) {
  return {
    tradeNum: BigInt(t.feeTradeNum), tradeDen: BigInt(t.feeTradeDen),
    ownerNum: BigInt(t.feeOwnerNum), ownerDen: BigInt(t.feeOwnerDen),
  };
}

/** What one snapshot says about one pool. */
export interface PoolNumbers {
  reserveA: bigint; reserveB: bigint; lpSupply: bigint; feesAccruedA: bigint; feesAccruedB: bigint;
}
/** The last good snapshot of a chain's pools, and how old it is. */
export interface PoolSnapshotView {
  ageMs: number;
  /** By swap state address. null: that pool's accounts exist in the read but cannot be decoded (or are missing). */
  tiers: Map<string, PoolNumbers | null>;
  /** The raw accounts of the last read, by address (null: the account does not exist). */
  accounts: Map<string, Uint8Array | null>;
}

/** The chain's last good snapshot. Throws SnapshotUnavailableError before the first one, and when its data is more than 10 s old. */
export function readSnapshot(cfg: ChainConfig): PoolSnapshotView {
  const r = ensureSnapshot(cfg, () => snapshotTiers(cfg)).read();
  if (!r) throw new SnapshotUnavailableError();
  return freshView(r);
}

function numbersOf(snap: PoolSnapshotView, swapState: string): PoolNumbers {
  const n = snap.tiers.get(swapState);
  if (!n) throw new SnapshotUnavailableError(`Pool ${swapState} cannot be read right now.`);
  return n;
}

// Live state for one pool (defaults to the chain's default pool). The reserves are
// LP-owned: vault balance minus the accrued SwapV2 protocol-fee counter, clamped at
// zero (lib/swapState.mjs reservesFromVaults, applied when the snapshot is built, so
// quotes and tier routing can never see the counter-included number).
export async function poolState(cfg: ChainConfig, p?: TierPool, snap: PoolSnapshotView = readSnapshot(cfg)) {
  const pool = p ?? defaultPool(buildTiers(cfg));
  const s = symOf(pool);
  const n = numbersOf(snap, pool.swapState);
  return {
    pairId: pool.pairId, pairName: pool.pairName, poolId: pool.poolId,
    tier: pool.tier, bps: pool.bps,
    program: pool.program, swapState: pool.swapState,
    reserveA: n.reserveA.toString(), reserveB: n.reserveB.toString(), lpSupply: n.lpSupply.toString(),
    feesAccruedA: n.feesAccruedA.toString(), feesAccruedB: n.feesAccruedB.toString(),
    decimalsA: pool.decimalsA, decimalsB: pool.decimalsB,
    symbolA: s.A, symbolB: s.B,
    snapshotAgeMs: snap.ageMs,
  };
}

// LP-owned reserves of a pair's fee tiers. Powers /api/tiers best-price selection.
// Defaults to the chain's default pair; pass a pairId to scope.
export async function tierStates(cfg: ChainConfig, pairId?: string, snap: PoolSnapshotView = readSnapshot(cfg), open = false) {
  const pid = pairId ?? defaultPairId(cfg);
  // A tier whose pool cannot be read is left out; the other tiers of the pair still answer.
  // No tier configured for the pair: an empty list. Tiers configured but none readable: 503.
  // `open`: the listed open pools of the pair are tiers too (they join a configured pair when they pair the same mints in the same order).
  const tiers = readableTiers(tiersFor(cfg, open).filter((t) => t.pairId === pid), snap, `No pool of ${pid} can be read right now.`);
  return tiers.map((t) => {
    const n = numbersOf(snap, t.swapState);
    return { tier: t.tier, bps: t.bps, swapState: t.swapState, source: t.source ?? ("config" as const), reserveA: n.reserveA, reserveB: n.reserveB, fees: tierFees(t) };
  });
}

/** Starts the snapshot loop of every served chain and stops the loop of a chain that is no longer served. Called once when the server boots (instrumentation.ts). */
export function startAllSnapshots() {
  const chains = readChains();
  dropSnapshotsExcept(chains.map((c: ChainConfig) => c.chainId));
  for (const cfg of chains) ensureSnapshot(cfg, () => snapshotTiers(cfg));
}

/** The age of each served chain's snapshot in ms (null before the first good one), for /api/health. */
export function snapshotAges(): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  const chains = readChains();
  dropSnapshotsExcept(chains.map((c: ChainConfig) => c.chainId));
  for (const cfg of chains) out[cfg.chainId] = snapshotStatuses(cfg, () => snapshotTiers(cfg)).ageMs;
  return out;
}

// Decimals for a pair (chain's default pair if omitted) — /api/tiers metadata.
export function pairDecimals(cfg: ChainConfig, pairId?: string, open = false) {
  const pid = pairId ?? defaultPairId(cfg);
  const tiers = tiersFor(cfg, open);
  const t = tiers.find((x) => x.pairId === pid) ?? defaultPool(tiers);
  return { decimalsA: t.decimalsA, decimalsB: t.decimalsB, symbolA: symOf(t).A, symbolB: symOf(t).B };
}
