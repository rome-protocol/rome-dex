// spendable.mjs — what a wallet can really spend of a token on the Solana lane,
// and what it keeps back. Pure; the reads live in swapBalances.ts.
//
// Plain SOL is not a token account. A swap whose input is SOL wraps what it
// needs from plain SOL into the wSOL account in the same transaction (see
// walletActions solanaSwap: ensureAtaIxs + wrapSolIxs), so the SOL a person can
// put in is plain SOL + the wSOL already there, minus what the same
// transaction itself costs: rent for each token account it creates, and fees.
// (Not named spendable.ts alongside; see txWait.mjs.)

/** Rent-exempt minimum of a 165-byte SPL token account (every ATA, wSOL included), in lamports. */
export const TOKEN_ACCOUNT_RENT_LAMPORTS = 2_039_280n;
/** Kept back for the transaction fee and priority fee, 0.002 SOL. */
export const SOL_FEE_RESERVE_LAMPORTS = 2_000_000n;

/** Lamports a swap transaction keeps back: rent for each token account it will create, plus fees. */
export function solReserve(accountsToCreate) {
  const n = BigInt(Math.max(0, Math.trunc(Number(accountsToCreate) || 0)));
  return n * TOKEN_ACCOUNT_RENT_LAMPORTS + SOL_FEE_RESERVE_LAMPORTS;
}

/** Spendable SOL (lamports) = plain + wSOL - reserve, never below 0.
 *  null when either read failed: a failed read is never a zero balance. */
export function spendableSol({ plainLamports, wsolRaw, accountsToCreate }) {
  if (plainLamports == null || wsolRaw == null) return null;
  const total = plainLamports + wsolRaw - solReserve(accountsToCreate);
  return total > 0n ? total : 0n;
}

/** SOL as the wallet holds it (plain + wSOL), for the output side where nothing is spent. null on a failed read. */
export function totalSol({ plainLamports, wsolRaw }) {
  if (plainLamports == null || wsolRaw == null) return null;
  return plainLamports + wsolRaw;
}
