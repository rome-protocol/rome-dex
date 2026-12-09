// solPriorityFee.mjs — the priority fee a Solana-wallet send pays, from what the
// network is charging right now. Pure (the RPC call is passed in), so node --test
// can pin it. On a v1 transaction the fee is ONE lamport total in the message
// config, not a price per compute unit and never a ComputeBudget instruction.

/** The most one transaction may pay in priority fee. Users pay their own Solana
 *  fees, so the cap keeps a fee spike from ever costing them more than 0.0001 SOL. */
export const MAX_PRIORITY_FEE_LAMPORTS = 100_000;

/** The share of recent non-zero fees that the transaction's price beats or matches. */
export const PRIORITY_FEE_PERCENTILE = 0.75;

/** getRecentPrioritizationFees takes at most this many accounts. */
export const MAX_FEE_ACCOUNTS = 128;

/** The writable accounts of `ixs` plus the payer, as base58 strings, without repeats. */
export function writableAccounts(ixs, feePayer) {
  const out = new Set([typeof feePayer === "string" ? feePayer : feePayer.toBase58()]);
  for (const ix of ixs) for (const k of ix.keys) if (k.isWritable) out.add(k.pubkey.toBase58());
  return [...out].slice(0, MAX_FEE_ACCOUNTS);
}

/** getRecentPrioritizationFees answer -> micro-lamports per compute unit: the 75th
 *  percentile (nearest rank) of the non-zero fees, 0 when there are none. */
export function priceFromSamples(samples) {
  const fees = (Array.isArray(samples) ? samples : [])
    .map((s) => Number(s?.prioritizationFee))
    .filter((n) => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);
  if (fees.length === 0) return 0;
  return fees[Math.max(0, Math.ceil(PRIORITY_FEE_PERCENTILE * fees.length) - 1)];
}

/** Price (micro-lamports per CU) x requested CU limit / 1,000,000, rounded up, capped. */
export function totalPriorityFee(microLamportsPerCu, computeUnitLimit) {
  const price = Number(microLamportsPerCu), cu = Number(computeUnitLimit);
  if (!(price > 0) || !(cu > 0)) return 0;
  return Math.min(Math.ceil((price * cu) / 1_000_000), MAX_PRIORITY_FEE_LAMPORTS);
}

/** Read the going price for these accounts. A failed read is a price of 0: the
 *  swap is sent without a priority fee, never blocked by it. */
export async function fetchPriorityPrice(rpc, accounts) {
  try {
    return priceFromSamples(await rpc("getRecentPrioritizationFees", [accounts]));
  } catch {
    return 0;
  }
}
