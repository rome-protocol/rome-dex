// The farm account's byte layout (farm/src/state.rs FARM_LEN 202), shared by the site server (/api/farm) and the browser.
// Offsets: is_init(1) bump(1) owner, lp_mint, reward_mint, lp_vault, token_program (32 each), then
// reward_per_second@162 last_update_ts@170 acc_reward_per_share@178 total_staked@194.

export const FARM_LEN = 202;

export const leU64 = (b, off) => {
  let v = 0n;
  for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(b[off + i]);
  return v;
};
export const leU128 = (b, off) => {
  let v = 0n;
  for (let i = 15; i >= 0; i--) v = (v << 8n) | BigInt(b[off + i]);
  return v;
};
export const leI64 = (b, off) => {
  const u = leU64(b, off);
  return u >= 1n << 63n ? u - (1n << 64n) : u;
};

/**
 * @param {Uint8Array | null | undefined} bytes
 * @returns {{ rewardPerSecond: bigint, lastUpdateTs: bigint, accRewardPerShare: bigint, totalStaked: bigint } | null} null for missing or short data
 */
export function decodeFarm(bytes) {
  if (!bytes || bytes.length < FARM_LEN) return null;
  return {
    rewardPerSecond: leU64(bytes, 162),
    lastUpdateTs: leI64(bytes, 170),
    accRewardPerShare: leU128(bytes, 178),
    totalStaked: leU64(bytes, 194),
  };
}
