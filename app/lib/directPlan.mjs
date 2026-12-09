// directPlan.mjs — pure decisions for the EVM lane. An EVM wallet calls the dex
// program directly through the CPI precompile (one Solana leg, v1 transactions).
// This file only decides WHICH token accounts must be created first; the
// sending lives in directPath.ts. (Not named directPath: a .ts and a
// .mjs with one basename make webpack pick the .mjs for extensionless imports.)

/** Mints whose token account (owned by the user's external_auth PDA) the
 *  instruction needs to exist: swap = output token; add = LP, then A and B;
 *  remove = A and B. */
export function requiredMints(op, dir, pool) {
  if (op === "swap") return [String(dir === "AtoB" ? pool.mintB : pool.mintA)];
  if (op === "add") return [String(pool.poolMint), String(pool.mintA), String(pool.mintB)];
  if (op === "remove") return [String(pool.mintA), String(pool.mintB)];
  throw new Error(`unknown op ${op}`);
}

/** { create: mints that still need a token account }.
 *  `existing` = mints whose token account was read as present. */
export function planDirect({ op, dir, pool, existing }) {
  const have = new Set([...existing].map(String));
  return { create: requiredMints(op, dir, pool).filter((m) => !have.has(m)) };
}

/** A token account counts as present only when the token program owns it. A
 *  bare system account at the ATA address (anyone can send it lamports) is NOT
 *  a token account: create_ata is idempotent and still fixes it. */
export function isTokenAccount(info, tokenProgramId) {
  return Boolean(info?.owner && tokenProgramId && info.owner.equals(tokenProgramId));
}
