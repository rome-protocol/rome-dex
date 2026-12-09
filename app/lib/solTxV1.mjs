// solTxV1.mjs — PURE builder for SIMD-0385 **transaction v1** wires (version byte
// 0x81, 4096-byte envelope, no address lookup tables, resource limits carried in
// the MESSAGE config mask). Runtime-agnostic (kit + compat only) so node --test
// can pin it; the client transport in solTx.ts hands the wire to the wallet.
//
// Facts this encodes:
//   * ComputeBudget instructions are IGNORED on v1 — limits go in the config
//     mask, so passing one is refused (it would only add bytes and mislead).
//   * Unset v1 limits default to ZERO, not a runtime default: a wire without a
//     loaded-accounts-data-size limit fails at account loading. Both limits are
//     always set here (defaults 400k CU / 4 MiB, page-rounded).
//   * Wire = [0x81 message][num_required_sigs × 64 B] — message-first, trailing
//     signatures. wire[1] is num_required_signatures.

import {
  createTransactionMessage, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash,
  appendTransactionMessageInstructions, setTransactionMessageComputeUnitLimit, setTransactionMessageLoadedAccountsDataSizeLimit, setTransactionMessageConfig,
  compileTransaction, getBase64EncodedWireTransaction, getBase58Decoder, address, blockhash as asBlockhash, pipe,
} from "@solana/kit";
import { fromLegacyTransactionInstruction } from "@solana/compat";

export const TXV1_VERSION_BYTE = 0x81;
export const TXV1_SIZE_LIMIT = 4096;
const PAGE = 32 * 1024;
export const roundToPage = (bytes) => Math.ceil(bytes / PAGE) * PAGE;
export const DEFAULT_COMPUTE_UNIT_LIMIT = 400_000;
export const DEFAULT_LOADED_ACCOUNTS_BYTES = 4 * 1024 * 1024;
const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";

const b64ToBytes = (b64) => (typeof Buffer !== "undefined" ? Uint8Array.from(Buffer.from(b64, "base64")) : Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));

/// Build the UNSIGNED v1 wire (zeroed signature slot) for `ixs` paid by `feePayer`.
///   ixs                 web3.js TransactionInstruction[] (no ComputeBudget — refused)
///   feePayer            web3.js PublicKey or base58 string
///   blockhash / lastValidBlockHeight   from getLatestBlockhash
///   computeUnitLimit    explicit CU cap (default 400k)
///   loadedAccountsBytes explicit loaded-accounts-data-size cap (default 4 MiB), page-rounded
///   priorityFeeLamports the priority fee as ONE lamport total in the config mask (default 0: none paid)
export function buildUnsignedV1Wire({ ixs, feePayer, blockhash, lastValidBlockHeight, computeUnitLimit = DEFAULT_COMPUTE_UNIT_LIMIT, loadedAccountsBytes = DEFAULT_LOADED_ACCOUNTS_BYTES, priorityFeeLamports = 0 }) {
  for (const ix of ixs) {
    if (ix.programId.toBase58() === COMPUTE_BUDGET_PROGRAM) throw new Error("ComputeBudget instructions are ignored on a v1 transaction — pass computeUnitLimit instead");
  }
  if (!Number.isSafeInteger(priorityFeeLamports) || priorityFeeLamports < 0) throw new Error("priorityFeeLamports must be a whole number of lamports, 0 or more");
  const payer = typeof feePayer === "string" ? feePayer : feePayer.toBase58();
  const message = pipe(
    createTransactionMessage({ version: 1 }),
    (m) => setTransactionMessageFeePayer(address(payer), m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: asBlockhash(blockhash), lastValidBlockHeight: BigInt(lastValidBlockHeight) }, m),
    (m) => appendTransactionMessageInstructions(ixs.map((ix) => fromLegacyTransactionInstruction(ix)), m),
    (m) => setTransactionMessageComputeUnitLimit(computeUnitLimit, m),
    (m) => setTransactionMessageLoadedAccountsDataSizeLimit(roundToPage(loadedAccountsBytes), m),
    (m) => (priorityFeeLamports > 0 ? setTransactionMessageConfig({ priorityFeeLamports: BigInt(priorityFeeLamports) }, m) : m),
  );
  const wire = b64ToBytes(getBase64EncodedWireTransaction(compileTransaction(message)));
  if (wire[0] !== TXV1_VERSION_BYTE) throw new Error(`not a v1 wire: first byte 0x${wire[0].toString(16)}`);
  if (wire.length > TXV1_SIZE_LIMIT) throw new Error(`v1 transaction is ${wire.length} bytes, over the ${TXV1_SIZE_LIMIT}-byte envelope`);
  return wire;
}

/// A wallet returned this as a SIGNED v1 wire: same version byte, and the
/// trailing signature slot(s) filled.
export function assertSignedV1(wire) {
  if (!wire || wire[0] !== TXV1_VERSION_BYTE) throw new Error("wallet returned something that is not a v1 transaction");
  const n = wire[1];
  const sigs = wire.subarray(wire.length - 64 * n);
  if (sigs.every((b) => b === 0)) throw new Error("wallet returned an unsigned v1 transaction");
  return wire;
}

/// The transaction's signature (the fee payer's, first of the trailing slots) as base58, read from the signed
/// wire itself: it is the id the network knows the transaction by, so a send whose answer was lost can still be followed.
export const signatureFromSignedV1 = (wire) => getBase58Decoder().decode(wire.subarray(wire.length - 64 * wire[1], wire.length - 64 * wire[1] + 64));

export const bytesToBase64 = (bytes) => (typeof Buffer !== "undefined" ? Buffer.from(bytes).toString("base64") : btoa(String.fromCharCode(...bytes)));

/// A signed transaction whose blockhash has already expired (the wallet took
/// longer than the validity window — Solflare's pre-sign simulation against a
/// foreign RPC can take ~55 s; Rome devnet's window is ~150 slots ≈ 45–60 s)
/// is doomed: sending it only yields "Blockhash not found". Decide BEFORE
/// sending, from the cluster's current block height.
export const blockhashExpired = (currentBlockHeight, lastValidBlockHeight) => Number(currentBlockHeight) > Number(lastValidBlockHeight);
export const SLOW_WALLET_MESSAGE = "Your wallet took longer to approve than the transaction stays valid (about a minute). Approve the new prompt promptly — if your wallet is slow to simulate, point its Solana RPC at this chain's cluster.";

// ── Compute-unit limit sized from the SIMULATED need, not a round cap. On v1
// the requested limit is what the fee market prices (and what a block
// scheduler reserves), so a 300k cap over a 19.6k swap is pure waste. Rule:
// measured need + 20% headroom, at least a small absolute floor above the
// measurement (tiny transactions vary by more than 20% of themselves), never
// above the per-transaction hard cap.
export const CU_HEADROOM = 0.2;
export const CU_ABSOLUTE_FLOOR = 2_000;
export const CU_HARD_CAP = 1_400_000;
export function cuLimitFromSimulation(unitsConsumed) {
  const consumed = Number(unitsConsumed);
  if (!Number.isFinite(consumed) || consumed <= 0) throw new Error("compute-unit limit needs a positive simulated measurement (unitsConsumed)");
  const withHeadroom = Math.max(Math.ceil(consumed * (1 + CU_HEADROOM)), consumed + CU_ABSOLUTE_FLOOR);
  return Math.min(withHeadroom, CU_HARD_CAP);
}
