// What /api/clmm answers: each configured CLMM pool's decoded state and its two vault amounts, taken from the pool snapshot's
// raw accounts. Numbers travel as decimal strings (a u128 does not fit a JSON number). Pure: the decoder is passed in.
import { tokenAccountAmount } from "./poolSnapshot.mjs";

const str = (v) => (v === null ? null : v.toString());

/**
 * @param {readonly { pool: string, vault0: string, vault1: string }[]} pools the chain's clmm.pools
 * @param {Map<string, Uint8Array | null>} accounts raw accounts by address (null: the account does not exist)
 * @param {(data: Uint8Array) => any} decodePool
 * @param {(data: Uint8Array) => { startTickIndex: number, ticks: { liquidityGross: bigint, feeGrowthOutside0: bigint, feeGrowthOutside1: bigint }[] }} [decodeTickArray]
 *   when given, each pool also answers its configured tick arrays (initialized ticks only), read in the same snapshot as the pool
 */
export function clmmPoolsView(pools, accounts, decodePool, decodeTickArray) {
  return pools.map((p) => {
    let state = null;
    const bytes = accounts.get(p.pool);
    if (bytes) {
      try {
        const d = decodePool(bytes);
        state = {
          isInitialized: d.isInitialized, bump: d.bump,
          feePips: d.feePips, tickSpacing: d.tickSpacing, currentTick: d.currentTick,
          sqrtPrice: d.sqrtPrice.toString(), liquidity: d.liquidity.toString(), positionLiquidity: d.positionLiquidity.toString(),
          feeGrowthGlobal0: d.feeGrowthGlobal0.toString(), feeGrowthGlobal1: d.feeGrowthGlobal1.toString(),
        };
      } catch { state = null; }
    }
    const tickArrays = [];
    for (const addr of decodeTickArray ? Object.values(p.tickArrays ?? {}) : []) {
      const data = accounts.get(addr);
      if (!data) continue;
      try {
        const arr = decodeTickArray(data);
        const ticks = [];
        arr.ticks.forEach((t, i) => {
          if (t.liquidityGross > 0n) ticks.push({ tick: arr.startTickIndex + i * p.tickSpacing, feeGrowthOutside0: t.feeGrowthOutside0.toString(), feeGrowthOutside1: t.feeGrowthOutside1.toString() });
        });
        tickArrays.push({ start: arr.startTickIndex, ticks });
      } catch { /* an array that will not decode is left out */ }
    }
    return {
      pool: p.pool,
      state,
      ...(tickArrays.length > 0 ? { tickArrays } : {}),
      vault0: str(tokenAccountAmount(accounts.get(p.vault0) ?? null)),
      vault1: str(tokenAccountAmount(accounts.get(p.vault1) ?? null)),
    };
  });
}
