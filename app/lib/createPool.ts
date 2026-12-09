// createPool.ts — PURE builder for the CreatePool instruction (tag 7): create a
// NEW constant-product pool over two existing tokens with NO ephemeral signers,
// AND seed it in the same instruction. The program creates the pool
// state PDA, the LP mint PDA and the destination LP PDA internally (invoke_signed),
// then moves the creator's exact seed amounts from the creator's own token
// accounts into the vaults, then initializes the pool over what landed — so
// funding and creation are one all-or-nothing step: a pool that already exists,
// or a competing create that wins, leaves the creator holding every seed token
// and no LP. BOTH lanes use this instruction — the EVM lane via the CPI
// precompile (external_auth PDA auto-signed as payer AND as the seed-transfer
// authority). Byte-identical to the flow proven on-chain
// on both lanes (including this file's own EVM calldata).
//
// The caller pre-creates the two vaults (the authority PDA's ATAs of the two
// mints) EMPTY; the lane-specific submit lives in createPool-actions.ts.

import { ethers } from "ethers";
import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";

type Fees = { tradeNum: bigint; tradeDen: bigint; ownerNum: bigint; ownerDen: bigint };

// Fee tiers a user can pick. `feeBps` is part of the pool PDA seed so (pair, fee)
// de-duplicates; `fees` is the on-chain Fees struct (same as the seeded tiers).
export const CREATE_FEE_TIERS: ReadonlyArray<{ tier: string; feeBps: number; fees: Fees }> = [
  { tier: "0.05%", feeBps: 5, fees: { tradeNum: 5n, tradeDen: 10_000n, ownerNum: 0n, ownerDen: 10_000n } },
  { tier: "0.30%", feeBps: 30, fees: { tradeNum: 25n, tradeDen: 10_000n, ownerNum: 5n, ownerDen: 10_000n } },
  { tier: "1.00%", feeBps: 100, fees: { tradeNum: 100n, tradeDen: 10_000n, ownerNum: 0n, ownerDen: 10_000n } },
];

const u16 = (v: number): Buffer => { const b = Buffer.alloc(2); b.writeUInt16LE(v); return b; };
const u64 = (v: bigint): Buffer => { const b = Buffer.alloc(8); b.writeBigUInt64LE(v); return b; };

/// Byte length of CreatePool's instruction data without the creator's max fee.
export const CREATE_POOL_DATA_LEN = 1 + 2 + 8 + 8 + 64 + 33; // 116
/// With the trailing max fee u64 the app sends.
export const CREATE_POOL_DATA_LEN_WITH_MAX = CREATE_POOL_DATA_LEN + 8; // 124

// CreatePool data: [7][fee_bps u16][seed_a u64][seed_b u64][fees(8×u64)][curve: 0 + 32 zero][max fee u64, optional].
// No bumps — the program derives every PDA canonically. `maxCreateFeeLamports` is the most the
// creator accepts as the creation fee; the program refuses a higher live fee. Absent = no bound.
export function createPoolData(feeBps: number, seedA: bigint, seedB: bigint, fees: Fees, maxCreateFeeLamports?: bigint): Buffer {
  if (seedA <= 0n || seedB <= 0n) throw new Error("Enter a starting amount for both tokens.");
  const feesBuf = Buffer.concat([
    u64(fees.tradeNum), u64(fees.tradeDen), u64(fees.ownerNum), u64(fees.ownerDen),
    u64(0n), u64(0n), u64(0n), u64(0n), // owner-withdraw + host: 0/0 (production requires exact-equal-zero denominators)
  ]);
  const curve = Buffer.concat([Buffer.from([0]), Buffer.alloc(32)]); // ConstantProduct
  const max = maxCreateFeeLamports === undefined ? [] : [u64(maxCreateFeeLamports)];
  return Buffer.concat([Buffer.from([7]), u16(feeBps), u64(seedA), u64(seedB), feesBuf, curve, ...max]);
}

/// CreatePool refuses unless mint A < mint B, compared bytewise over the 32 pubkey bytes (Raydium
/// CPMM's rule), so each (pair, fee tier) has ONE canonical pool address. Every deriver and builder
/// here sorts through this, so a caller can pass the pair in display order (USDC/SOL) and never hit
/// the on-chain refusal. Equal mints are left alone (the program refuses them as RepeatedMint).
export function sortMints(mintA: PublicKey, mintB: PublicKey): { mintA: PublicKey; mintB: PublicKey; swapped: boolean } {
  const swapped = Buffer.compare(mintA.toBuffer(), mintB.toBuffer()) > 0;
  return { mintA: swapped ? mintB : mintA, mintB: swapped ? mintA : mintB, swapped };
}
export const mintsAreSorted = (mintA: PublicKey, mintB: PublicKey): boolean => Buffer.compare(mintA.toBuffer(), mintB.toBuffer()) < 0;

// PDA derivations (seeds per program/src/processor.rs process_create_pool). `poolPdaFor` derives from
// the SORTED pair, whatever order is passed: the one canonical address.
/** The pool PDA seeded with the two mints in EXACTLY this order. Only a read of a pool that already
 *  exists uses it (a devnet pool made before the sorted-mints rule, in the higher-mint-first order). */
export const poolPdaInOrder = (program: PublicKey, first: PublicKey, second: PublicKey, feeBps: number) =>
  PublicKey.findProgramAddressSync([Buffer.from("cp_pool"), first.toBuffer(), second.toBuffer(), u16(feeBps)], program);
export const poolPdaFor = (program: PublicKey, mintA: PublicKey, mintB: PublicKey, feeBps: number) => {
  const s = sortMints(mintA, mintB);
  return poolPdaInOrder(program, s.mintA, s.mintB, feeBps);
};
export const authorityFor = (program: PublicKey, pool: PublicKey) =>
  PublicKey.findProgramAddressSync([pool.toBuffer()], program);
export const lpMintFor = (program: PublicKey, pool: PublicKey) =>
  PublicKey.findProgramAddressSync([Buffer.from("cp_lp"), pool.toBuffer()], program);
export const destFor = (program: PublicKey, pool: PublicKey) =>
  PublicKey.findProgramAddressSync([Buffer.from("cp_dest"), pool.toBuffer()], program);
/** A vault is the authority PDA's ATA for the mint (created EMPTY by the caller; the program fills it). */
export const vaultAtaFor = (authority: PublicKey, mint: PublicKey) =>
  getAssociatedTokenAddressSync(mint, authority, true, TOKEN_PROGRAM_ID);
/** Protocol config PDA `[b"config"]` — CreatePool's gate account. */
export const configPdaFor = (program: PublicKey) =>
  PublicKey.findProgramAddressSync([Buffer.from("config")], program);

const acc = (pubkey: PublicKey, isSigner: boolean, isWritable: boolean) => ({ pubkey, isSigner, isWritable });

export interface CreatePoolArgs {
  program: PublicKey; payer: PublicKey;
  pool: PublicKey; authority: PublicKey;
  mintA: PublicKey; mintB: PublicKey; vaultA: PublicKey; vaultB: PublicKey;
  lpMint: PublicKey; destination: PublicKey;
  /** The payer's token accounts the seed is pulled from (payer signs the transfer). */
  sourceA: PublicKey; sourceB: PublicKey;
  seedA: bigint; seedB: bigint;
  feeBps: number; fees: Fees;
  /** The most the payer accepts as the creation fee (the fee they were shown); absent = no bound. */
  maxCreateFeeLamports?: bigint;
}

/// The CreatePool instruction — 16 accounts: the original 12 accounts (config PDA at
/// index 11, writable since the pool creation fee is paid into it), then the seed accounts appended at 12-15: payer's source A/B and
/// the token program owning mint A / mint B (classic SPL here — the app only
/// offers classic-SPL tokens).
export function buildCreatePoolIx(args: CreatePoolArgs): TransactionInstruction {
  // CreatePool needs mint A < mint B. When the caller passed the higher mint first, exchange every A/B
  // pair together so the seeds, vaults and sources stay with their mints. `pool` and the PDAs from it
  // come from `resolveCreatePool`, which sorts too.
  const a = sortMints(args.mintA, args.mintB).swapped
    ? { ...args, mintA: args.mintB, mintB: args.mintA, vaultA: args.vaultB, vaultB: args.vaultA, sourceA: args.sourceB, sourceB: args.sourceA, seedA: args.seedB, seedB: args.seedA }
    : args;
  const [config] = configPdaFor(a.program);
  return new TransactionInstruction({
    programId: a.program,
    keys: [
      acc(a.payer, true, true), acc(a.pool, false, true), acc(a.authority, false, false),
      acc(a.mintA, false, false), acc(a.mintB, false, false),
      acc(a.vaultA, false, true), acc(a.vaultB, false, true),
      acc(a.lpMint, false, true), acc(a.destination, false, true),
      acc(TOKEN_PROGRAM_ID, false, false), acc(SystemProgram.programId, false, false),
      acc(config, false, true), // writable: the creation fee lands here
      acc(a.sourceA, false, true), acc(a.sourceB, false, true),
      acc(TOKEN_PROGRAM_ID, false, false), acc(TOKEN_PROGRAM_ID, false, false),
    ],
    data: createPoolData(a.feeBps, a.seedA, a.seedB, a.fees, a.maxCreateFeeLamports),
  });
}

/** Resolve every account CreatePool needs from the two mints + fee tier. The pool is the canonical
 *  (sorted) one; `vaultA`/`vaultB` follow the CALLER's mintA/mintB. `exactOrder: true` takes the mints in
 *  exactly the order given: a pool that already exists in the old reverse order (creation never uses it). */
export function resolveCreatePool(program: PublicKey, mintA: PublicKey, mintB: PublicKey, feeBps: number, opts: { exactOrder?: boolean } = {}) {
  const seeded = opts.exactOrder ? { mintA, mintB } : sortMints(mintA, mintB);
  const [pool, poolBump] = poolPdaInOrder(program, seeded.mintA, seeded.mintB, feeBps);
  const [authority] = authorityFor(program, pool);
  const [lpMint, lpBump] = lpMintFor(program, pool);
  const [destination] = destFor(program, pool);
  return {
    pool, poolBump, authority, lpMint, lpBump, destination,
    vaultA: vaultAtaFor(authority, mintA), vaultB: vaultAtaFor(authority, mintB),
    /** The order the pool is seeded with, and whether that exchanged the caller's pair. */
    mints: [seeded.mintA, seeded.mintB] as [PublicKey, PublicKey], swapped: !seeded.mintA.equals(mintA),
  };
}

/** The one message both lanes show when the canonical pool already exists — a
 *  create would be refused on-chain (AlreadyInUse) before anything moves, but
 *  the honest thing is to say so before asking for a signature. */
export const POOL_EXISTS_MESSAGE = "This pool already exists. Add liquidity to it instead — use Find a pool to open it.";

// ── EVM-lane call encoding (pure) ────────────────────────────────────────────
// The complete EVM-lane create sequence as raw {to,data} calls. The action file
// only signs + sends these; the on-chain proof
// submits the SAME bytes with a fresh wallet — a true app-path proof.
//
// There is NO separate vault-funding call any more. The seed moves inside
// CreatePool, from the EVM user's external_auth PDA ATAs (the user's own token
// balances on Rome), with the PDA auto-signed by the CPI precompile as the
// transfer authority. Vault ATA creation stays a preparatory helper call (an
// empty ATA carries no value).

export const HELPER_PRECOMPILE = "0xff00000000000000000000000000000000000009";
export const CPI_PRECOMPILE_ADDR = "0xFF00000000000000000000000000000000000008";
// pool + LP mint + dest + vault rents (over-provisioning here is refunded into
// the creator's own flow, not lost).
export const BOOTSTRAP_LAMPORTS = 30_000_000n;
// The creation fee is paid from the same account, so the one top-up is sized rents + fee - balance
// (createCheck.mjs evmTopUpLamports); its gas limit is estimate + EXACT_PAD_GAS (gasEstimate.mjs).

const HELPER_IFACE = new ethers.Interface([
  "function swap_gas_to_lamports(uint64 lamports)",
  "function create_ata_for_key(bytes32 wallet, bytes32 mint)",
]);
const CPI_IFACE = new ethers.Interface([
  "function invoke(bytes32 program_id, (bytes32 pubkey, bool is_signer, bool is_writable)[] accounts, bytes data)",
]);
const eb32 = (pk: PublicKey): string => "0x" + Buffer.from(pk.toBuffer()).toString("hex");

export interface EvmCall {
  to: string; data: string; label: string;
  /** The gas-to-lamports top-up: converts about one gas per lamport, so its limit is estimate + a pad, not x1.3. */
  topUp?: boolean;
}

export interface EvmCreatePoolPlan {
  program: PublicKey;
  /** The EVM user's external_auth PDA — CreatePool payer + seed source owner. */
  owner: PublicKey;
  mintA: PublicKey; mintB: PublicKey; feeBps: number; fees: Fees;
  seedA: bigint; seedB: bigint;
  /** Lamports the one gas-to-lamports top-up converts (rents + creation fee - the PDA's balance); 0n = no top-up. */
  topUpLamports: bigint; needVaultA: boolean; needVaultB: boolean;
  /** The creation fee the person was shown: sent as the most CreatePool may charge. */
  maxCreateFeeLamports?: bigint;
}

/** Encode the EVM-lane create sequence. Returns the calls + resolved accounts. */
export function buildEvmCreatePoolCalls(p: EvmCreatePoolPlan): { calls: EvmCall[]; resolved: ReturnType<typeof resolveCreatePool> } {
  const r = resolveCreatePool(p.program, p.mintA, p.mintB, p.feeBps);
  const calls: EvmCall[] = [];
  if (p.topUpLamports > 0n) {
    calls.push({ to: HELPER_PRECOMPILE, label: "Prepare your account", topUp: true, data: HELPER_IFACE.encodeFunctionData("swap_gas_to_lamports", [p.topUpLamports]) });
  }
  if (p.needVaultA) {
    calls.push({ to: HELPER_PRECOMPILE, label: "Set up the pool's vaults", data: HELPER_IFACE.encodeFunctionData("create_ata_for_key", [eb32(r.authority), eb32(p.mintA)]) });
  }
  if (p.needVaultB) {
    calls.push({ to: HELPER_PRECOMPILE, label: "Set up the pool's vaults", data: HELPER_IFACE.encodeFunctionData("create_ata_for_key", [eb32(r.authority), eb32(p.mintB)]) });
  }
  const sourceA = getAssociatedTokenAddressSync(p.mintA, p.owner, true, TOKEN_PROGRAM_ID);
  const sourceB = getAssociatedTokenAddressSync(p.mintB, p.owner, true, TOKEN_PROGRAM_ID);
  const ix = buildCreatePoolIx({
    program: p.program, payer: p.owner, mintA: p.mintA, mintB: p.mintB, feeBps: p.feeBps, fees: p.fees,
    sourceA, sourceB, seedA: p.seedA, seedB: p.seedB, maxCreateFeeLamports: p.maxCreateFeeLamports, ...r,
  });
  calls.push({
    to: CPI_PRECOMPILE_ADDR, label: "Create and seed the pool",
    data: CPI_IFACE.encodeFunctionData("invoke", [eb32(p.program), ix.keys.map((k) => [eb32(k.pubkey), k.isSigner, k.isWritable]), "0x" + ix.data.toString("hex")]),
  });
  return { calls, resolved: r };
}
