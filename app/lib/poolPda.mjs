// poolPda.mjs: every address of a constant-product pool, derived from (program, mint A, mint B, fee) in plain .mjs so the
// indexer can use it. It is the same derivation as lib/createPool.ts (poolPdaFor, authorityFor, lpMintFor, destFor, vaultAtaFor);
// poolPda.test.mjs pins it to a real configured pool so the two cannot drift. Seeds: program/src/processor.rs process_create_pool.
import { PublicKey } from "@solana/web3.js";

export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

const u16 = (v) => {
  if (!Number.isInteger(v) || v < 0 || v > 0xffff) throw new Error("the fee seed is a u16");
  const b = Buffer.alloc(2);
  b.writeUInt16LE(v);
  return b;
};

/** A vault is the pool authority's associated token account for the mint, under the mint's own token program. */
const vaultFor = (authority, tokenProgram, mint) =>
  PublicKey.findProgramAddressSync([authority.toBuffer(), new PublicKey(tokenProgram).toBuffer(), mint.toBuffer()], new PublicKey(ATA_PROGRAM))[0];

/**
 * @param {string} program the dex program
 * @param {string} mintA the first mint, in the order the pool was created with
 * @param {string} mintB
 * @param {number} feeBps
 * @param {string} tokenProgramA the token program that owns mint A
 * @param {string} tokenProgramB the token program that owns mint B
 * @returns {{ pool: string, authority: string, authorityBump: number, lpMint: string, destination: string, vaultA: string, vaultB: string }}
 */
export function resolvePoolAddresses(program, mintA, mintB, feeBps, tokenProgramA, tokenProgramB) {
  const prog = new PublicKey(program);
  const a = new PublicKey(mintA);
  const b = new PublicKey(mintB);
  const [pool] = PublicKey.findProgramAddressSync([Buffer.from("cp_pool"), a.toBuffer(), b.toBuffer(), u16(feeBps)], prog);
  const [authority, authorityBump] = PublicKey.findProgramAddressSync([pool.toBuffer()], prog);
  const [lpMint] = PublicKey.findProgramAddressSync([Buffer.from("cp_lp"), pool.toBuffer()], prog);
  const [destination] = PublicKey.findProgramAddressSync([Buffer.from("cp_dest"), pool.toBuffer()], prog);
  return {
    pool: pool.toBase58(), authority: authority.toBase58(), authorityBump, lpMint: lpMint.toBase58(), destination: destination.toBase58(),
    vaultA: vaultFor(authority, tokenProgramA, a).toBase58(), vaultB: vaultFor(authority, tokenProgramB, b).toBase58(),
  };
}

/** The account CreatePool mints the creator's seed LP into: PDA [cp_dest, pool] of the dex program (a classic token account owned by the creator). */
export function seedLpAddress(program, pool) {
  return PublicKey.findProgramAddressSync([Buffer.from("cp_dest"), new PublicKey(pool).toBuffer()], new PublicKey(program))[0].toBase58();
}

/** The LP mint of the pool at `pool` (PDA [cp_lp, pool] of the dex program): derived from the pool address alone, so a mint can be matched to its pool without the tokens. */
export function lpMintOf(program, pool) {
  return PublicKey.findProgramAddressSync([Buffer.from("cp_lp"), new PublicKey(pool).toBuffer()], new PublicKey(program))[0].toBase58();
}

/** The Rome external_auth PDA of an EVM address (EIP-55 or lowercase 0x...): the owner an EVM-lane create or deposit leaves its accounts under. One derivation for the app. */
export function evmExternalAuthPda(eoa, romeEvmProgramId) {
  return PublicKey.findProgramAddressSync([Buffer.from("EXTERNAL_AUTHORITY"), Buffer.from(eoa.slice(2), "hex")], new PublicKey(romeEvmProgramId))[0];
}

/** The address of a pool alone (no vaults), for a cheap check before any account is read. */
export function poolAddress(program, mintA, mintB, feeBps) {
  return PublicKey.findProgramAddressSync([Buffer.from("cp_pool"), new PublicKey(mintA).toBuffer(), new PublicKey(mintB).toBuffer(), u16(feeBps)], new PublicKey(program))[0].toBase58();
}
