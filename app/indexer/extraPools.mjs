// extraPools.mjs (switch analytics-pools): the pools the indexer follows beyond the chains file's simple tiers, so Analytics can count them.
//   - the chains file's concentrated pools (chain.clmm.pools)
//   - the LISTED open simple pools and the LISTED open concentrated pools of each chain (open_listing: both tokens verified and priced, priced value at or above the floor, not hidden)
// Each is one entry shaped like pools.mjs buildPools' (swapState, vaults, mints, decimals, program, romeEvm, RPCs) plus: extra, kind ("simple" | "clmm"), spec (how the program's
// instructions read: CLMM_SPEC for a concentrated pool, the default for a simple one), noEstimate (never valued from its own rate) and priceCtx (what prices its mints: the first chain
// that lists it decides, as buildPools does for the configured pools). A pool is followed once per address whatever the number of chains that list it. Their rows go to
// pool_actions (migration 007), never `actions`, so Civitas is untouched. The pool set is read again from the database as pools are listed or unlisted; a pool listed later
// is read from its first transaction (the feed lists its own signatures until it is clean: programFeed.mjs).
import { solanaClusterRomeEvmIds } from "../lib/chains/core.mjs";
import { clmmVaults } from "../lib/clmmOpen.mjs";
import { featureOn } from "../lib/features.mjs";
import { resolvePoolAddresses, TOKEN_PROGRAM } from "../lib/poolPda.mjs";
import { configuredMintSymbols } from "../lib/priceByMint.mjs";
import { poolSetRules } from "../lib/poolPrice.mjs";
import { CLMM_SPEC } from "../lib/indexer-core.mjs";
import { openPoolsEnabled } from "./openPools.mjs";

/** Whether the analytics-pools switch is plainly on for this indexer. */
export const analyticsPoolsOn = (env = process.env) => featureOn(env, "analytics-pools");

const common = (chains, chain) => ({
  extra: true, noEstimate: true,
  romeEvm: solanaClusterRomeEvmIds(chains, chain), orders: chain.orders?.program, chainId: String(chain.chainId), solanaRpc: chain.solanaRpc, evmRpc: chain.evmRpc, feeds: chain.oracle?.feeds ?? {}, pythShard: chain.oracle?.pythShard,
  priceCtx: { symbols: configuredMintSymbols(chain), evmRpc: chain.evmRpc, feeds: chain.oracle?.feeds ?? {}, solanaRpc: chain.solanaRpc, pythShard: chain.oracle?.pythShard, poolSet: poolSetRules(chain) },
});

/**
 * Every extra pool of the served chains, once. Empty (and the store is not asked) with the switch off. Open pools need open-pools on too.
 * @param {{ chains: any[], store: { openListedForIndex(chainId: string, cluster: string, program: string): Promise<any[]> }, env?: Record<string, string | undefined> }} a
 */
export async function extraPoolList({ chains, store, env = process.env }) {
  if (!analyticsPoolsOn(env)) return [];
  const open = openPoolsEnabled(env);
  const configured = new Set(chains.flatMap((c) => [...(c.dex?.tiers ?? []).map((t) => t.swapState), ...(c.clmm?.pools ?? []).map((p) => p.pool)]));
  const seen = new Set();
  const out = [];
  const add = (p) => { if (seen.has(p.swapState)) return; seen.add(p.swapState); out.push(p); };

  for (const chain of chains) {
    if (!chain.solanaCluster) continue;
    for (const c of chain.clmm?.pools ?? []) {
      if (!Number.isInteger(c.decimals0) || !Number.isInteger(c.decimals1)) continue;
      add({ ...common(chains, chain), swapState: c.pool, vaultA: c.vault0, vaultB: c.vault1, mintA: c.mint0, mintB: c.mint1, symbolA: c.symbol0, symbolB: c.symbol1, decimalsA: c.decimals0, decimalsB: c.decimals1, program: chain.clmm.program, kind: "clmm", spec: CLMM_SPEC });
    }
  }
  if (!open) return out;

  for (const chain of chains) {
    if (!chain.solanaCluster) continue;
    const chainId = String(chain.chainId);
    if (chain.dex?.dexProgram) {
      for (const r of await store.openListedForIndex(chainId, chain.solanaCluster, chain.dex.dexProgram)) {
        if (configured.has(r.address) || r.dec_a == null || r.dec_b == null) continue;
        const a = resolvePoolAddresses(chain.dex.dexProgram, r.mint_a, r.mint_b, Number(r.fee_bps), r.tp_a ?? TOKEN_PROGRAM, r.tp_b ?? TOKEN_PROGRAM);
        add({ ...common(chains, chain), swapState: r.address, vaultA: a.vaultA, vaultB: a.vaultB, poolMint: a.lpMint, mintA: r.mint_a, mintB: r.mint_b, decimalsA: r.dec_a, decimalsB: r.dec_b, program: chain.dex.dexProgram, kind: "simple" });
      }
    }
    if (chain.clmm?.program) {
      for (const r of await store.openListedForIndex(chainId, chain.solanaCluster, chain.clmm.program)) {
        if (configured.has(r.address) || r.dec_a == null || r.dec_b == null) continue;
        const v = clmmVaults(r.address, r.mint_a, r.mint_b);
        add({ ...common(chains, chain), swapState: r.address, vaultA: v.vault0, vaultB: v.vault1, mintA: r.mint_a, mintB: r.mint_b, decimalsA: r.dec_a, decimalsB: r.dec_b, program: chain.clmm.program, kind: "clmm", spec: CLMM_SPEC });
      }
    }
  }
  return out;
}

/**
 * Puts the extra pools into the feed groups (id `${solanaRpc}|${program}`, as main.mjs builds them), in place: the previous extras leave every group, the configured pools stay,
 * and a group that does not exist yet is made by `makeGroup(extra)`. The feeds hold these `pools` arrays, so the next pass reads the new set.
 * @param {Map<string, { pools: any[] }>} groups
 * @param {any[]} extras
 * @param {(extra: any) => { pools: any[] }} makeGroup
 */
export function placeExtras(groups, extras, makeGroup) {
  for (const g of groups.values()) {
    const keep = g.pools.filter((p) => !p.extra);
    g.pools.splice(0, g.pools.length, ...keep);
  }
  for (const e of extras) {
    const id = `${e.solanaRpc}|${e.program}`;
    let g = groups.get(id);
    if (!g) groups.set(id, (g = makeGroup(e)));
    g.pools.push(e);
  }
}
