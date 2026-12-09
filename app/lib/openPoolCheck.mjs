// openPoolCheck.mjs: the one check of a constant-product pool against the derivation of its address, shared by the indexer (indexer/openPools.mjs) and the pool page's
// on-chain read of a pool the indexer has not recorded yet (lib/unindexedPool.mjs). Browser-safe: no server imports.
import { PublicKey } from "@solana/web3.js";
import { poolAddress, resolvePoolAddresses, TOKEN_PROGRAM, TOKEN_2022_PROGRAM } from "./poolPda.mjs";
import { decodeSwapV2, poolMatchesDerivation } from "./swapState.mjs";

const MINT_MIN_LEN = 82;
const SPL_TOKEN_ACCOUNT_OWNER_OFFSET = 32;

const b58 = (bytes) => new PublicKey(bytes).toBase58();
export const refuse = (why) => ({ ok: false, why, mint_a: null, mint_b: null, fee_bps: null, creator: null, routable: false });

/** The checks that need only the state account. Returns { reject } or what the state names. */
export function inspectState(address, program, state) {
  if (!state) return { reject: "no account at this address" };
  if (state.owner !== program) return { reject: "not owned by the dex program" };
  const decoded = decodeSwapV2(state.data);
  if (!decoded) return { reject: "not a readable pool" };
  if (!decoded.isInitialized) return { reject: "pool is not initialized" };
  if (decoded.curveType !== 0) return { reject: "not a constant-product pool" };
  const term = (n, d) => (d === 0n ? 0n : (n * 10000n) / d);
  const feeBig = term(decoded.fees.tradeNum, decoded.fees.tradeDen) + term(decoded.fees.ownerNum, decoded.fees.ownerDen);
  if (feeBig > 0xffffn) return { reject: "the fee is not a u16" };
  const feeBps = Number(feeBig);
  const mintA = b58(decoded.tokenAMint);
  const mintB = b58(decoded.tokenBMint);
  if (poolAddress(program, mintA, mintB, feeBps) !== address) return { reject: "the address is not the canonical address of the mints and fee the state names" };
  return { decoded, mintA, mintB, feeBps };
}

const isTokenProgram = (p) => p === TOKEN_PROGRAM || p === TOKEN_2022_PROGRAM;

/**
 * Checks one pool. `state`, `dest`, `mintAccountA`, `mintAccountB` are { data, owner } as read from the chain (null: no such account).
 * ok = the pool is exactly what the derivation says; a refused pool carries no mints, fee or creator.
 * @returns {{ ok: boolean, why: string | null, mint_a: string | null, mint_b: string | null, fee_bps: number | null, creator: string | null, routable: boolean }}
 */
export function checkPool({ address, program, state, dest, mintAccountA, mintAccountB }) {
  const s = inspectState(address, program, state);
  if (s.reject) return refuse(s.reject);
  for (const m of [mintAccountA, mintAccountB]) {
    if (!m) return refuse("a mint account is missing");
    if (!isTokenProgram(m.owner) || m.data.length < MINT_MIN_LEN) return refuse("a mint is not an SPL token mint");
  }
  // findPool also passes the curated tier's fee split (tierFees); this check does not. The production program build pins that exact
  // split at CreatePool (program constraints), so for a pool the program accepted the split check adds nothing.
  const r = resolvePoolAddresses(program, s.mintA, s.mintB, s.feeBps, mintAccountA.owner, mintAccountB.owner);
  const verdict = poolMatchesDerivation(s.decoded, {
    mintA: new PublicKey(s.mintA).toBytes(), mintB: new PublicKey(s.mintB).toBytes(),
    vaultA: new PublicKey(r.vaultA).toBytes(), vaultB: new PublicKey(r.vaultB).toBytes(), lpMint: new PublicKey(r.lpMint).toBytes(),
    authorityBump: r.authorityBump, feeBps: s.feeBps,
  });
  if (!verdict.ok) return refuse(verdict.reason);
  const creator = dest && isTokenProgram(dest.owner) && dest.data.length >= SPL_TOKEN_ACCOUNT_OWNER_OFFSET + 32
    ? b58(dest.data.subarray(SPL_TOKEN_ACCOUNT_OWNER_OFFSET, SPL_TOKEN_ACCOUNT_OWNER_OFFSET + 32)) : null;
  const routable = mintAccountA.owner === TOKEN_PROGRAM && mintAccountB.owner === TOKEN_PROGRAM && b58(s.decoded.tokenProgramId) === TOKEN_PROGRAM;
  return { ok: true, why: null, mint_a: s.mintA, mint_b: s.mintB, fee_bps: s.feeBps, creator, routable };
}

