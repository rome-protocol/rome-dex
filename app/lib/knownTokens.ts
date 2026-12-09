// knownTokens.ts — the curated token list the create-pool dropdown offers,
// derived from the active chain's live pool config (chain.dex.tiers). Users pick a
// known token OR paste any SPL mint (decimals fetched on-chain); this just
// seeds the convenient options so the common case is a dropdown, not a paste.
// A pasted mint that is on this list gets the list's symbol and decimals (components/TokenPick.tsx).

import type { ChainConfig } from "./chains/types";

export interface KnownToken { symbol: string; mint: string; decimals: number; }

// chains.yaml tiers carry `symbols: {A,B}` (not on the PoolTier type); read it
// loosely, falling back to the pairId split ("USDC-SOL" → USDC / SOL).
type TierRow = {
  pairId?: string;
  symbols?: { A?: string; B?: string };
  mintA?: string; mintB?: string; decimalsA?: number; decimalsB?: number;
};

/** Curated tokens for `chain`, deduped by mint, sorted by symbol. */
export function knownTokens(chain: ChainConfig): KnownToken[] {
  const by: Record<string, KnownToken> = {};
  for (const r of (chain.dex.tiers as unknown as TierRow[])) {
    const [pa, pb] = (r.pairId ?? "").split("-");
    const a = r.symbols?.A ?? pa, b = r.symbols?.B ?? pb;
    if (a && r.mintA && r.decimalsA != null) by[r.mintA] = { symbol: a, mint: r.mintA, decimals: r.decimalsA };
    if (b && r.mintB && r.decimalsB != null) by[r.mintB] = { symbol: b, mint: r.mintB, decimals: r.decimalsB };
  }
  // The concentrated pools' tokens too: a token that only a CLMM pool lists is still a configured token.
  // (On the devnet chains this includes the deployer-only tRDA / tRDB proof pool. Accepted: no mainnet entry exists in
  // chains.yaml yet; a mainnet entry must not list a proof pool.)
  for (const c of chain.clmm?.pools ?? []) {
    if (c.symbol0 && c.mint0 && c.decimals0 != null && !by[c.mint0]) by[c.mint0] = { symbol: c.symbol0, mint: c.mint0, decimals: c.decimals0 };
    if (c.symbol1 && c.mint1 && c.decimals1 != null && !by[c.mint1]) by[c.mint1] = { symbol: c.symbol1, mint: c.mint1, decimals: c.decimals1 };
  }
  return Object.values(by).sort((x, y) => x.symbol.localeCompare(y.symbol));
}
