// tx.mjs: the keeper's transactions. Solana v1 wires only (lib/solTxV1.mjs), the keeper key as fee payer and the only signer.
// Each one is simulated first (the compute-unit limit is the measured need + 20%), so a transaction the chain would refuse is
// never sent; then signed, sent and followed until it lands, fails or its blockhash expires (lib/solConfirm.mjs).
import { sign } from "node:crypto";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { waitForLanding } from "../lib/solConfirm.mjs";
import { fetchPriorityPrice, totalPriorityFee, writableAccounts } from "../lib/solPriorityFee.mjs";
import { buildUnsignedV1Wire, bytesToBase64, CU_HARD_CAP, cuLimitFromSimulation, signatureFromSignedV1 } from "../lib/solTxV1.mjs";

const EXECUTE = Buffer.from([1]);
const CRANK_EXPIRED = Buffer.from([3]);
const meta = (k, writable) => ({ pubkey: new PublicKey(k), isSigner: false, isWritable: !!writable });
const ordersIx = (ordersProgram, keys, data) => new TransactionInstruction({ programId: new PublicKey(ordersProgram), keys, data });
export const ata = (mint, owner) => getAssociatedTokenAddressSync(new PublicKey(mint), new PublicKey(owner), true); // owners can be off-curve (an EVM user's PDA)
const createAta = (payer, mint, owner) => createAssociatedTokenAccountIdempotentInstruction(new PublicKey(payer), ata(mint, owner), new PublicKey(owner), new PublicKey(mint));

export const NATIVE_MINT = "So11111111111111111111111111111111111111112";

/**
 * Fill the next tranche: the keeper's own fee account (input token) is created if missing, then Execute. The owner's output account
 * is never created here (the owner made it when placing the order; the caller skips an order whose account is gone).
 * Account order is the orders program's (orders/src/processor.rs execute).
 * A native-SOL output follows the owner's wSOL account (`dstExists`, read by the caller): when it exists the swap pays it and
 * nothing is created for the owner; when it does not, the swap pays a wSOL account of the order PDA that the keeper funds for this one
 * transaction, and the program closes it, pays the owner plain SOL and returns the rent to the keeper (accounts 14 to 16: that
 * account, the keeper, the owner). The program reads the same state, so this choice cannot send the output anywhere else.
 */
export function fillInstructions({ keeper, ordersProgram, orderKey, order, pool, dstExists = true }) {
  const [srcMint, dstMint, srcVault, dstVault] = order.aToB ? [pool.mintA, pool.mintB, pool.vaultA, pool.vaultB] : [pool.mintB, pool.mintA, pool.vaultB, pool.vaultA];
  const keeperFee = ata(srcMint, keeper);
  const native = dstMint === NATIVE_MINT;
  const plainSol = native && !dstExists;
  const temp = plainSol ? ata(NATIVE_MINT, orderKey).toBase58() : null;
  return [
    createAta(keeper, srcMint, keeper),
    ...(plainSol ? [createAta(keeper, NATIVE_MINT, orderKey)] : []),
    ordersIx(ordersProgram, [
      meta(orderKey, true), meta(order.inputEscrow, true), meta(order.dstAta, true), meta(keeperFee, true),
      meta(pool.program), meta(pool.swapState, true), meta(pool.authority), meta(srcVault, true), meta(dstVault, true),
      meta(pool.poolMint, true), meta(srcMint), meta(dstMint), meta(TOKEN_PROGRAM_ID.toBase58()),
      ...(plainSol ? [meta(temp, true), meta(keeper, true), meta(order.owner, true)] : []),
    ], EXECUTE),
  ];
}

/**
 * Refund an expired order: its escrow goes back to the owner's account of the escrow's mint, and the rent to the owner.
 * The keeper creates nothing for the owner: a plain token needs the owner's account to exist (the caller checks), and a wSOL escrow
 * names the owner's canonical wSOL address, which the program refunds as wSOL when the account exists and as plain SOL when it does not.
 */
export function refundInstructions({ ordersProgram, orderKey, order, escrowMint }) {
  return [
    ordersIx(ordersProgram, [meta(orderKey, true), meta(order.owner, true), meta(order.inputEscrow, true), meta(ata(escrowMint, order.owner).toBase58(), true), meta(TOKEN_PROGRAM_ID.toBase58())], CRANK_EXPIRED),
  ];
}

/** The mint of a token account's raw data (the first 32 bytes), as text. */
export const mintOfTokenAccount = (data) => new PublicKey(Buffer.from(data).subarray(0, 32)).toBase58();

/** Sign a v1 wire: the message is everything before the trailing signature slots; the keeper is the only signer. */
export function signV1(wire, privateKey) {
  if (wire[1] !== 1) throw new Error(`expected one required signature, the transaction wants ${wire[1]}`);
  const at = wire.length - 64;
  const signed = Uint8Array.from(wire);
  signed.set(sign(null, wire.subarray(0, at), privateKey), at);
  return signed;
}

/**
 * Simulate, sign, send and follow one transaction. Resolves to its signature; throws with the chain's own reason otherwise.
 * @param {{ rpc: Function, key: { publicKey: PublicKey, privateKey: any }, ixs: TransactionInstruction[], now?: () => number, sleep?: (ms: number) => Promise<void> }} a
 */
export async function sendV1({ rpc, key, ixs, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const bh = (await rpc("getLatestBlockhash", [{ commitment: "confirmed" }])).value;
  const base = { ixs, feePayer: key.publicKey, blockhash: bh.blockhash, lastValidBlockHeight: bh.lastValidBlockHeight };
  const sim = (await rpc("simulateTransaction", [bytesToBase64(buildUnsignedV1Wire({ ...base, computeUnitLimit: CU_HARD_CAP })), { encoding: "base64", commitment: "confirmed", sigVerify: false, replaceRecentBlockhash: true }])).value;
  if (sim.err) throw new Error(`simulation refused it: ${(sim.logs ?? []).filter((l) => /Error|failed|custom/i.test(l)).pop() ?? JSON.stringify(sim.err)}`);
  const computeUnitLimit = cuLimitFromSimulation(sim.unitsConsumed ?? 0);
  const price = await fetchPriorityPrice((m, p) => rpc(m, p), writableAccounts(ixs, key.publicKey));
  const wire = signV1(buildUnsignedV1Wire({ ...base, computeUnitLimit, priorityFeeLamports: totalPriorityFee(price, computeUnitLimit) }), key.privateKey);
  const signature = signatureFromSignedV1(wire);
  const wireBase64 = bytesToBase64(wire);
  try {
    await rpc("sendTransaction", [wireBase64, { encoding: "base64", preflightCommitment: "confirmed" }]);
    return await waitForLanding({ rpc, signature, wireBase64, lastValidBlockHeight: bh.lastValidBlockHeight, now, sleep, onStillConfirming: () => {} });
  } catch (e) {
    throw Object.assign(new Error(e instanceof Error ? e.message : String(e)), { signature }); // the operator can look the transaction up
  }
}
