export interface PoolTier {
  pairId: string; tier: string; bps: number; swapState: string;
  program?: string; authority?: string; mintA?: string; mintB?: string;
  vaultA?: string; vaultB?: string; poolMint?: string;
  decimalsA?: number; decimalsB?: number;
  feeTradeNum?: number; feeTradeDen?: number; feeOwnerNum?: number; feeOwnerDen?: number;
}
export interface DexConfig { dexProgram: string; tiers: PoolTier[]; farm?: Record<string, unknown>; }
export interface ClmmPool {
  pool: string; mint0: string; mint1: string; vault0: string; vault1: string;
  feePips: number; tickSpacing: number; symbol0: string; symbol1: string;
  decimals0: number; decimals1: number; tickArrays: Record<string, string>;
}
export interface ClmmConfig { program: string; pools: ClmmPool[]; }
/** The orders program and the dex program its build pins; `dcaFloorBps` sets the DCA form's default floor below the market (default 100). */
export interface OrdersConfig { program: string; dexProgram: string; dcaFloorBps?: number; }
/** A token with no oracle feed priced from one named simple tier: the USD depth of the oracle-priced side below which the pool price is not used; twapSeconds 0 = spot (the only value accepted). */
export interface PoolPriceRule { mint: string; pool: string; minDepthUsd: number; twapSeconds: number; }
export interface ChainConfig {
  chainId: string; name: string;
  /** "live" (default) or "preparing"; a preparing chain is not served. */
  status: "live" | "preparing";
  /** Gas token the wallet is told about (default USDC/18). */
  nativeCurrency: { name: string; symbol: string; decimals: number }; evmRpc: string; solanaRpc: string;
  solanaCluster: string; explorerBase: string; romeEvmProgramId: string;
  /** feeds: Oracle Gateway adapters by pair; pythShard: the Pyth push-oracle shard live on the chain's Solana cluster (PDA seed; default 0, devnet 1). */
  oracle: { feeds: Record<string, string>; pythShard: number }; dex: DexConfig; clmm?: ClmmConfig;
  /** Tokens with no oracle feed that one named pool prices (source "pool-set"). */
  pricing?: { poolPrices: PoolPriceRule[] };
  /** Limit orders and DCA; absent → the orders UI is hidden. */
  orders?: OrdersConfig;
  /** The chain's folder in the chain registry (default "<chainId>-<name>" in lower case); token marks are read from it. */
  registryDir?: string;
  /** TVL floor in USD for listing an open pool by default (indexer only; default 1000). */
  openPoolFloorUsd?: number;
  /** Optional per-chain links: `bridge` puts a Bridge tab in the nav. */
  links?: { bridge?: string };
}
