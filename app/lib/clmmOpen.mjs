// clmmOpen.mjs: concentrated (CLMM) pools anyone creates, checked against the program's own rules. Shared by the indexer (indexer/openClmm.mjs) and the site. Browser-safe.
// A CLMM pool is created empty by InitPool (clmm/src/processor.rs): its address is the PDA of [b"pool", mint_0, mint_1, fee_pips_le], mint_0 < mint_1, its vaults are the
// pool's SPL ATAs, and (fee, spacing) must be in the program's tier table. The deployed program may predate that table (it accepts any pair), so the indexer applies it itself:
// an off-table pool is stored as refused, with the reason, and never listed.
import { PublicKey } from "@solana/web3.js";
import { b58decode } from "./base58.mjs";
import { ATA_PROGRAM, TOKEN_PROGRAM } from "./poolPda.mjs";

export const CLMM_POOL_LEN = 378; // clmm/src/state.rs POOL_LEN (220 bytes of fields + the 158-byte tick-array bitmap)
const INITIALIZED_FILTER_BYTES = "2"; // base58 of the single byte 1

/** The program's tier table (clmm/src/processor.rs POOL_TIERS; pinned by clmmOpen.test.mjs): the only (fee_pips, tick_spacing) pairs a pool may have. */
export const CLMM_POOL_TIERS = [{ feePips: 500, tickSpacing: 8 }, { feePips: 3000, tickSpacing: 64 }, { feePips: 10000, tickSpacing: 128 }];

/** The tier of a (fee, spacing) pair, or undefined when it is not in the table. */
export const tierOf = (feePips, tickSpacing) => CLMM_POOL_TIERS.find((t) => t.feePips === feePips && t.tickSpacing === tickSpacing);
/** The tier a fee has (spacing follows the fee in the table), or undefined. */
export const tierForFee = (feePips) => CLMM_POOL_TIERS.find((t) => t.feePips === feePips);

/** The getProgramAccounts filters: a pool is 378 bytes and starts with the initialized byte 1. */
export function clmmPoolFilters() {
  return [{ dataSize: CLMM_POOL_LEN }, { memcmp: { offset: 0, bytes: INITIALIZED_FILTER_BYTES } }];
}

const b58 = (bytes) => new PublicKey(bytes).toBase58();
const feeLe = (feePips) => { const b = Buffer.alloc(4); b.writeUInt32LE(feePips); return b; };

/** The pool PDA of (program, mint_0, mint_1, fee_pips). */
export function clmmPoolAddress(program, mint0, mint1, feePips) {
  return PublicKey.findProgramAddressSync([Buffer.from("pool"), new PublicKey(mint0).toBuffer(), new PublicKey(mint1).toBuffer(), feeLe(feePips)], new PublicKey(program))[0].toBase58();
}

/** The two vaults of a pool: its associated token accounts under the SPL Token program. */
export function clmmVaults(pool, mint0, mint1) {
  const ata = (mint) => PublicKey.findProgramAddressSync([new PublicKey(pool).toBuffer(), new PublicKey(TOKEN_PROGRAM).toBuffer(), new PublicKey(mint).toBuffer()], new PublicKey(ATA_PROGRAM))[0].toBase58();
  return { vault0: ata(mint0), vault1: ata(mint1) };
}

/** The pool header (state.rs layout): initialized, mints, vaults, fee and spacing. Null when the account is shorter than a pool. */
export function decodeClmmHeader(data) {
  if (!data || data.length < CLMM_POOL_LEN) return null;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return {
    isInitialized: data[0] === 1, bump: data[1],
    mint0: b58(data.subarray(2, 34)), mint1: b58(data.subarray(34, 66)), vault0: b58(data.subarray(66, 98)), vault1: b58(data.subarray(98, 130)),
    feePips: dv.getUint32(130, true), tickSpacing: dv.getUint16(134, true),
  };
}

const refuse = (why) => ({ ok: false, why, mint_a: null, mint_b: null, fee_bps: null, creator: null, routable: false });

/** Every check but the tier table: owned by the program, initialized, mints sorted, the address is the canonical PDA of the mints and fee the state names, the vaults are the pool's SPL ATAs. */
function checkShape({ address, program, state }) {
  if (!state) return { why: "no account at this address" };
  if (state.owner !== program) return { why: "not owned by the concentrated program" };
  const h = decodeClmmHeader(state.data);
  if (!h) return { why: "not a readable pool" };
  if (!h.isInitialized) return { why: "pool is not initialized" };
  if (Buffer.compare(new PublicKey(h.mint0).toBuffer(), new PublicKey(h.mint1).toBuffer()) >= 0) return { why: "the mints are not in canonical order" };
  if (clmmPoolAddress(program, h.mint0, h.mint1, h.feePips) !== address) return { why: "the address is not the canonical address of the mints and fee the state names" };
  const v = clmmVaults(address, h.mint0, h.mint1);
  if (h.vault0 !== v.vault0 || h.vault1 !== v.vault1) return { why: "a vault is not the pool's associated token account" };
  return { header: h };
}

/** The pool header when the state passes every check but the tier table, else null: the pool the program owns at its canonical address with its own vaults. */
export const clmmHeaderOf = (args) => checkShape(args).header ?? null;

/**
 * Checks one pool from its state account alone ({ data, owner }, null: no such account). ok = owned by the program, initialized, the address is the canonical PDA of the mints
 * and fee the state names (mints sorted), the vaults are the pool's SPL ATAs, and (fee, spacing) is in the tier table. A refused pool carries nothing it claims. The creator is
 * not in the state: the indexer fills it from the InitPool transaction.
 * @returns {{ ok: boolean, why: string | null, mint_a: string | null, mint_b: string | null, fee_bps: number | null, creator: string | null, routable: boolean }}
 */
export function checkClmmPool(args) {
  const s = checkShape(args);
  if (!s.header) return refuse(s.why);
  const h = s.header;
  if (!tierOf(h.feePips, h.tickSpacing)) return refuse(`fee ${h.feePips} with spacing ${h.tickSpacing} is not in the tier table`);
  return { ok: true, why: null, mint_a: h.mint0, mint_b: h.mint1, fee_bps: h.feePips / 100, creator: null, routable: true };
}

/**
 * The site's own read of a pool the book does not serve (the operator hid it, it is off the tier table, or it is not indexed yet): the state account and the two mint accounts,
 * checked like the indexer checks them. A pool off the tier table is still found (`onTable` false): Withdraw, Collect and Close are never blocked, and the add goes through
 * the "not listed" review. `none`: not a pool of this program (absent, forged, or a mint that is not an SPL Token mint).
 * @param {{ address: string, program: string, state: { data: Uint8Array, owner: string } | null, mintAccounts: ({ data: Uint8Array, owner: string } | null)[], symbolOf: (mint: string) => string }} a
 * @returns {{ status: "none" } | { status: "found", onTable: boolean, pool: object }}
 */
export function onChainClmmPool({ address, program, state, mintAccounts, symbolOf }) {
  const s = checkShape({ address, program, state });
  if (!s.header) return { status: "none" };
  const h = s.header;
  const [m0, m1] = mintAccounts ?? [];
  if (!m0 || !m1 || m0.owner !== TOKEN_PROGRAM || m1.owner !== TOKEN_PROGRAM || m0.data.length < 45 || m1.data.length < 45) return { status: "none" };
  return {
    status: "found", onTable: Boolean(tierOf(h.feePips, h.tickSpacing)),
    pool: {
      kind: "clmm", pool: address, program, mintA: h.mint0, mintB: h.mint1, symbolA: symbolOf(h.mint0), symbolB: symbolOf(h.mint1), decimalsA: m0.data[44], decimalsB: m1.data[44],
      vaultA: h.vault0, vaultB: h.vault1, feeBps: h.feePips / 100, tier: `${(h.feePips / 10_000).toFixed(2)}%`, createdSig: "", createdAt: 0,
    },
  };
}

const INIT_POOL_TAG = 0;
const INIT_POOL_PAYER_INDEX = 5; // [pool, mint_0, mint_1, vault_0, vault_1, payer, system_program]

/**
 * The payer of the InitPool instruction FOR `pool` in a transaction (getTransaction, jsonParsed): the account the program charged the rent to, whether the instruction ran at
 * the top level (Solana wallet) or inside a CPI (EVM wallet, through Rome). An InitPool of another pool (accounts[0]) does not count. Null when the transaction failed or holds
 * no InitPool of `program` for `pool`.
 */
export function initPoolPayer(tx, program, pool) {
  if (!tx || tx.meta?.err) return null;
  const all = [...(tx.transaction?.message?.instructions ?? []), ...(tx.meta?.innerInstructions ?? []).flatMap((i) => i.instructions ?? [])];
  for (const ix of all) {
    if (ix?.programId !== program || !Array.isArray(ix.accounts) || typeof ix.data !== "string") continue;
    const data = b58decode(ix.data);
    if (!data || data[0] !== INIT_POOL_TAG || data.length < 2) continue;
    if (ix.accounts[0] !== pool) continue;
    const payer = ix.accounts[INIT_POOL_PAYER_INDEX];
    if (typeof payer === "string" && payer) return payer;
  }
  return null;
}
