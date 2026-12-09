// How the browser reads the site's /api/clmm and /api/farm answers (strings back into bigint). Anything that is not a clean
// ok:true answer of the right shape is { ok: false }; the caller shows its "could not be read right now" text.

const big = (v) => { if (typeof v !== "string") throw new Error("not a number string"); return BigInt(v); };
const bigOrNull = (v) => (v === null ? null : big(v));
const int = (v) => { if (!Number.isInteger(v)) throw new Error("not an integer"); return v; };

function poolEntry(e) {
  if (typeof e?.pool !== "string") throw new Error("bad pool entry");
  const s = e.state;
  const state = s === null ? null : {
    isInitialized: s.isInitialized === true, bump: int(s.bump),
    feePips: int(s.feePips), tickSpacing: int(s.tickSpacing), currentTick: int(s.currentTick),
    sqrtPrice: big(s.sqrtPrice), liquidity: big(s.liquidity), positionLiquidity: big(s.positionLiquidity),
    feeGrowthGlobal0: big(s.feeGrowthGlobal0), feeGrowthGlobal1: big(s.feeGrowthGlobal1),
  };
  const tickArrays = e.tickArrays === undefined ? undefined : e.tickArrays.map((a) => ({
    start: int(a.start),
    ticks: a.ticks.map((t) => ({ tick: int(t.tick), feeGrowthOutside0: big(t.feeGrowthOutside0), feeGrowthOutside1: big(t.feeGrowthOutside1) })),
  }));
  return { pool: e.pool, state, vault0: bigOrNull(e.vault0), vault1: bigOrNull(e.vault1), ...(tickArrays ? { tickArrays } : {}) };
}

/**
 * @typedef {{ pool: string, state: { isInitialized: boolean, bump: number, feePips: number, tickSpacing: number, currentTick: number, sqrtPrice: bigint, liquidity: bigint, positionLiquidity: bigint, feeGrowthGlobal0: bigint, feeGrowthGlobal1: bigint } | null, vault0: bigint | null, vault1: bigint | null, tickArrays?: { start: number, ticks: { tick: number, feeGrowthOutside0: bigint, feeGrowthOutside1: bigint }[] }[] }} ClmmEntry
 * @typedef {{ rewardPerSecond: bigint, lastUpdateTs: bigint, accRewardPerShare: bigint, totalStaked: bigint }} FarmTotals
 */

/**
 * @param {number} status HTTP status
 * @param {any} body parsed JSON or null
 * @returns {{ ok: true, pools: ClmmEntry[] } | { ok: false }}
 */
export function parseClmmAnswer(status, body) {
  if (status !== 200 || !body || body.ok !== true || !Array.isArray(body.pools)) return { ok: false };
  try { return { ok: true, pools: body.pools.map(poolEntry) }; } catch { return { ok: false }; }
}

/**
 * @param {number} status HTTP status
 * @param {any} body parsed JSON or null
 * @returns {{ ok: true, farm: FarmTotals | null } | { ok: false }}
 */
export function parseFarmAnswer(status, body) {
  if (status !== 200 || !body || body.ok !== true || body.farm === undefined) return { ok: false };
  const f = body.farm;
  if (f === null) return { ok: true, farm: null };
  try {
    return { ok: true, farm: { rewardPerSecond: big(f.rewardPerSecond), lastUpdateTs: big(f.lastUpdateTs), accRewardPerShare: big(f.accRewardPerShare), totalStaked: big(f.totalStaked) } };
  } catch { return { ok: false }; }
}
