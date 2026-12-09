/**
 * orders.ts — Solana-lane client for the native rome-dex orders program
 * (limit orders + DCA). The program id is the chain's `orders.program` (chains.yaml); proven on-chain.
 * This module mirrors the proven flow byte-for-byte:
 *   • instruction encodings  (Place tag 0, Cancel tag 2)
 *   • account layouts        (Place = 11, Cancel = 5)
 *   • the 230-byte Order account parse (the keeper's parseOrder)
 *
 * Solana lane only: the connected Solana wallet pubkey is the order owner
 * and the fee payer; escrows are ATAs owned by the order PDA (off-curve). No
 * keys held here — signing is delegated to the wallet, and the app submits the
 * signed tx to Rome's substrate RPC itself (never signAndSendTransaction, which
 * would broadcast to the wallet-default public cluster where the pool doesn't exist).
 *
 * Order tracking: the chain is the source (discoverOrders: the orders the
 * connected wallet owns, listed by the site's server: GET /api/orders). Placed order
 * PDAs are also kept in localStorage keyed by chain and owner, so a fresh order
 * is listed before the chain read catches up. Live state comes from
 * getMultipleAccountsInfo.
 */

import {
  Connection,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
  createAssociatedTokenAccountIdempotentInstruction,
} from "@solana/spl-token";
import { ethers } from "ethers";
import { CPI_PRECOMPILE, evmPdaFor, evmSigner, buildEvmCalldata, type Pool } from "./walletActions";
import { resolveGas } from "./gas";
import { sendAndConfirm, markSetup } from "./txWait.mjs";
import { isNativeMint, wrapSolIxs } from "./solPrep";
import { closeWsolIfNativeIxs } from "./solUnwrap.mjs";
import { ataBalance, ataBalanceOrStop, evmGasBalance } from "./balances";
import { checkEvmSequence, sequenceSteps, mainStepGasBound, BALANCE_NOT_READ_TEXT } from "./swapCheck.mjs";
import { mergePdas } from "./orderDiscover.mjs";
import { requireEvmProvider } from "./evmWallet";
import { getActiveSolWallet } from "./solWallet";
import { signAndSendSolana } from "./solTx";
import type { ChainConfig } from "./chains/types";
import { ordersProgramOf } from "./ordersProgram.mjs";
import { evmOrderSetupSteps } from "./ordersSetup.mjs";

// ---- program constants (mirror the on-chain orders flow) ----
/** The chain's orders program (chains.yaml `orders.program`); throws when the chain has none. */
export const ordersProgramKey = (chain: ChainConfig): PublicKey => new PublicKey(ordersProgramOf(chain));
export const TOKEN_PROGRAM = TOKEN_PROGRAM_ID;
export const SYSTEM_PROGRAM = SystemProgram.programId;

/** On-chain cap on the keeper fee (bps). The program rejects anything above. */
export const MAX_KEEPER_FEE_BPS = 50;
/** Default keeper fee the app places orders with: 0.10%. */
export const KEEPER_FEE_BPS = 10;
/** Default order lifetime: 7 days. */
export const DEFAULT_EXPIRY_SECS = 7 * 24 * 60 * 60;

/** Packed Order account size (orders/src/state.rs). */
export const ORDER_LEN = 230;

/** Order status byte (offset 2). */
export enum OrderStatus {
  Open = 0,
  Filled = 1,
  Cancelled = 2,
  Expired = 3,
}

// ---- little-endian scalar encoders (mirror the harness) ----
function u64le(v: bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(v);
  return b;
}
function i64le(v: bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(v);
  return b;
}
function u16le(v: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(v);
  return b;
}

export interface PlaceFields {
  nonce: bigint;
  bump: number;
  aToB: boolean;
  amountInTotal: bigint;
  trancheIn: bigint;
  minOutPerTranche: bigint;
  intervalSecs: bigint;
  expiryTs: bigint;
  keeperFeeBps: number;
}

/**
 * Place instruction data (tag 0). Byte-for-byte identical to the harness:
 * [0] + u64(nonce) + u8(bump) + u8(aToB) + u64(amountInTotal) + u64(trancheIn)
 *     + u64(minOutPerTranche) + u64(intervalSecs) + i64(expiryTs) + u16(keeperFeeBps)
 */
export function placeData(o: PlaceFields): Buffer {
  return Buffer.concat([
    Buffer.from([0]),
    u64le(o.nonce),
    Buffer.from([o.bump]),
    Buffer.from([o.aToB ? 1 : 0]),
    u64le(o.amountInTotal),
    u64le(o.trancheIn),
    u64le(o.minOutPerTranche),
    u64le(o.intervalSecs),
    i64le(o.expiryTs),
    u16le(o.keeperFeeBps),
  ]);
}

/** Cancel instruction data (tag 2). */
export function cancelData(): Buffer {
  return Buffer.from([2]);
}

/** CloseFilled instruction data (tag 4): refunds any escrow residue and returns the rent of a filled order to its owner. */
export function closeFilledData(): Buffer {
  return Buffer.from([4]);
}

// ---- PDA + escrow derivation ----

/** Order PDA: ["order", owner, u64le(nonce)]. */
export function orderPda(owner: PublicKey, nonce: bigint, ordersProgram: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("order"), owner.toBuffer(), u64le(nonce)],
    ordersProgram,
  );
}

/** Escrow ATA — owned by the order PDA (off-curve owner). */
export function escrowFor(mint: PublicKey, pda: PublicKey): PublicKey {
  return getAssociatedTokenAddressSync(mint, pda, true);
}

/**
 * A user's own ATA for a mint. `allowOwnerOffCurve: true` because the owner is
 * a Solana wallet on the Solana lane (on-curve) BUT the EVM lane's owner is the
 * external_auth PDA (off-curve) — the derived address is identical either way;
 * the flag only skips the on-curve assertion that would otherwise throw
 * TokenOwnerOffCurveError for the PDA case.
 */
export function ownerAta(mint: PublicKey, owner: PublicKey): PublicKey {
  return getAssociatedTokenAddressSync(mint, owner, true);
}

// ---- Order account parse (mirror the keeper's parseOrder offsets) ----

export interface ParsedOrder {
  isInitialized: boolean;
  bump: number;
  status: number; // 0 Open, 1 Filled, 2 Cancelled, 3 Expired
  owner: string;
  pool: string; // swapState
  inputEscrow: string;
  outputEscrow: string;
  dstAta: string;
  nonce: bigint;
  aToB: boolean;
  amountInTotal: bigint;
  remainingIn: bigint;
  trancheIn: bigint;
  minOutPerTranche: bigint;
  intervalSecs: bigint;
  lastExecTs: bigint;
  expiryTs: bigint;
  keeperFeeBps: number;
}

export function parseOrder(buf: Buffer): ParsedOrder {
  const pk = (o: number) => new PublicKey(buf.subarray(o, o + 32)).toBase58();
  return {
    isInitialized: buf[0] === 1,
    bump: buf[1],
    status: buf[2],
    owner: pk(3),
    pool: pk(35),
    inputEscrow: pk(67),
    outputEscrow: pk(99),
    dstAta: pk(131),
    nonce: buf.readBigUInt64LE(163),
    aToB: buf[171] === 1,
    amountInTotal: buf.readBigUInt64LE(172),
    remainingIn: buf.readBigUInt64LE(180),
    trancheIn: buf.readBigUInt64LE(188),
    minOutPerTranche: buf.readBigUInt64LE(196),
    intervalSecs: buf.readBigUInt64LE(204),
    lastExecTs: buf.readBigInt64LE(212),
    expiryTs: buf.readBigInt64LE(220),
    keeperFeeBps: buf.readUInt16LE(228),
  };
}

// ---- shared Solana-lane submit (sign via wallet, submit to SOL_RPC) ----

/**
 * Build → wallet-sign → submit → confirm one Solana tx. The wallet SIGNS only;
 * the app submits to Rome's substrate RPC (chain.solanaRpc). Mirrors the
 * swap/liquidity lane in walletActions.ts.
 */
async function submitSolanaTx(chain: ChainConfig, ixs: TransactionInstruction[], feePayer: PublicKey, onSign?: () => void, onStillConfirming?: (signature: string) => void): Promise<string> {
  if (!getActiveSolWallet()) throw new Error("Solana wallet not connected");
  return signAndSendSolana({ solanaRpc: chain.solanaRpc, cluster: chain.solanaCluster, feePayer, ixs, onSign, onStillConfirming });
}

// ---- place ----

export interface PlaceOrderParams {
  /** Connected Solana wallet pubkey (base58) — order owner + fee payer. */
  ownerPubkey: string;
  /** The pool this order routes through (resolved from the chain's dex.tiers). */
  pool: Pool;
  /** true = sell mintA for mintB. */
  aToB: boolean;
  amountInTotal: bigint;
  /** Per-fill input. Equals amountInTotal for a one-shot limit order. */
  trancheIn: bigint;
  /** Floor per tranche (dst smallest unit). Above zero: the orders program refuses 0. */
  minOutPerTranche: bigint;
  /** DCA cadence. 0 = one-shot (fill as soon as the limit is reachable). */
  intervalSecs: bigint;
  /** Override the default 0.10% keeper fee (bps, ≤ MAX_KEEPER_FEE_BPS). */
  keeperFeeBps?: number;
  /** Override the default now+7d expiry (unix seconds). */
  expiryTs?: bigint;
  /** Flow-tracking callback: the wallet prompt is about to open. */
  onSign?: () => void;
  /** Called with the signature when 20 s pass without a result; the wait goes on and may still end in success. */
  onConfirming?: (signature: string) => void;
}

export interface PlaceOrderResult {
  signature: string;
  pda: string;
  nonce: bigint;
}

/**
 * Place a limit / DCA order on the Solana lane. The input escrow ATA and the owner's output ATA are
 * created in-flow (idempotent, the owner pays) as part of the same tx: the keeper never pays an owner's
 * token-account rent, and skips an order whose output account is missing. A SOL output is left as
 * it is: with no wSOL account the owner is paid plain SOL and the keeper pays no rent. Returns the tx
 * signature + the order PDA + nonce so the caller can persist it.
 */
export async function placeOrder(chain: ChainConfig, params: PlaceOrderParams): Promise<PlaceOrderResult> {
  const owner = new PublicKey(params.ownerPubkey);
  const nonce = BigInt(Date.now());
  const srcMint = params.aToB ? params.pool.mintA : params.pool.mintB;
  const ownerSrc = ownerAta(srcMint, owner);
  // Selling SOL: the wSOL account is topped up from plain SOL in this same transaction (the swap does the same, walletActions
  // solanaSwap), so plain SOL is enough. For any other token ownerSrc must already hold the input.
  const wrap = isNativeMint(srcMint) ? wrapSolIxs(owner, params.amountInTotal, await ataBalanceOrStop(chain.solanaRpc, ownerSrc)) : [];
  const { ixs, pda } = placeOrderIxs(owner, ordersProgramKey(chain), nonce, params, wrap);
  const signature = await submitSolanaTx(chain, ixs, owner, params.onSign, params.onConfirming);
  return { signature, pda: pda.toBase58(), nonce };
}

/**
 * The instructions of a Solana-lane placement, in order: (selling SOL) the wSOL account and its top-up `wrap`, the input escrow,
 * the owner's output ATA (not for a SOL output), Place, and (selling SOL) the wSOL close.
 */
export function placeOrderIxs(owner: PublicKey, ordersProgram: PublicKey, nonce: bigint, params: Omit<PlaceOrderParams, "ownerPubkey">, wrap: TransactionInstruction[]): { ixs: TransactionInstruction[]; pda: PublicKey } {
  const { pool, aToB, amountInTotal, trancheIn, minOutPerTranche, intervalSecs } = params;
  const [pda, bump] = orderPda(owner, nonce, ordersProgram);

  const srcMint = aToB ? pool.mintA : pool.mintB;
  const dstMint = aToB ? pool.mintB : pool.mintA;

  const inEscrow = escrowFor(srcMint, pda);
  const ownerSrc = ownerAta(srcMint, owner);
  const ownerDst = ownerAta(dstMint, owner);

  const keeperFeeBps = params.keeperFeeBps ?? KEEPER_FEE_BPS;
  const expiryTs = params.expiryTs ?? BigInt(Math.floor(Date.now() / 1000) + DEFAULT_EXPIRY_SECS);

  // In-flow creation (idempotent): the (input) PDA-owned escrow and the owner's output ATA.
  const prep: TransactionInstruction[] = [];
  if (isNativeMint(srcMint)) {
    prep.push(createAssociatedTokenAccountIdempotentInstruction(owner, ownerSrc, owner, srcMint));
    prep.push(...wrap);
  }
  prep.push(createAssociatedTokenAccountIdempotentInstruction(owner, inEscrow, pda, srcMint));
  if (!isNativeMint(dstMint)) prep.push(createAssociatedTokenAccountIdempotentInstruction(owner, ownerDst, owner, dstMint));

  const acc = (pubkey: PublicKey, isSigner: boolean, isWritable: boolean) => ({ pubkey, isSigner, isWritable });
  const place = new TransactionInstruction({
    programId: ordersProgram,
    keys: [
      acc(pda, false, true),       // order
      acc(owner, true, false),     // owner (authority)
      acc(inEscrow, false, true),  // input escrow (the sole escrow now)
      acc(ownerSrc, false, true),  // owner source ATA (debited)
      acc(ownerDst, false, false), // owner dest ATA (recorded as dstAta)
      acc(srcMint, false, false),
      acc(dstMint, false, false),
      acc(pool.swapState, false, false),
      acc(owner, true, true),      // payer = owner (rent for the order account)
      acc(TOKEN_PROGRAM, false, false),
      acc(SYSTEM_PROGRAM, false, false),
    ],
    data: placeData({ nonce, bump, aToB, amountInTotal, trancheIn, minOutPerTranche, intervalSecs, expiryTs, keeperFeeBps }),
  });

  // Selling SOL: the wSOL account is closed after the order is placed, so the wrap's leftover is plain SOL.
  return { ixs: [...prep, place, ...closeWsolIfNativeIxs(owner, [srcMint])], pda };
}

// ---- cancel ----

/** Everything cancelOrder needs from a tracked/parsed order row. */
export interface CancelableOrder {
  pda: string;
  inputEscrow: string;
  aToB: boolean;
  pool: Pool;
}

export interface CancelOrderParams {
  ownerPubkey: string;
  order: CancelableOrder;
}

/**
 * Cancel an open order — refunds the remaining input escrow to the owner's
 * source ATA. Only the owner can cancel (they sign). The refund ATA is ensured
 * in-flow (idempotent) so a since-closed ATA can't strand the refund.
 */
export function cancelOrderIxs(ownerPubkey: string, order: CancelableOrder, ordersProgram: PublicKey): TransactionInstruction[] {
  return closeOrderIxs(ownerPubkey, order, ordersProgram, cancelData());
}

/**
 * Close a filled order — the program returns the escrow's and the order account's rent to the owner, who paid it.
 * CloseFilled takes the accounts of Cancel and needs no signature; the owner sends it and pays the transaction fee.
 */
export function closeFilledOrderIxs(ownerPubkey: string, order: CancelableOrder, ordersProgram: PublicKey): TransactionInstruction[] {
  return closeOrderIxs(ownerPubkey, order, ordersProgram, closeFilledData());
}

function closeOrderIxs(ownerPubkey: string, order: CancelableOrder, ordersProgram: PublicKey, data: Buffer): TransactionInstruction[] {
  const owner = new PublicKey(ownerPubkey);
  const srcMint = order.aToB ? order.pool.mintA : order.pool.mintB;
  const ownerSrc = ownerAta(srcMint, owner);
  const pda = new PublicKey(order.pda);
  const inEscrow = new PublicKey(order.inputEscrow);

  const acc = (pubkey: PublicKey, isSigner: boolean, isWritable: boolean) => ({ pubkey, isSigner, isWritable });
  const prep = createAssociatedTokenAccountIdempotentInstruction(owner, ownerSrc, owner, srcMint);
  const cancel = new TransactionInstruction({
    programId: ordersProgram,
    keys: [
      acc(pda, false, true),      // order
      acc(owner, true, true),     // owner (authority + rent-reclaim dest)
      acc(inEscrow, false, true), // input escrow
      acc(ownerSrc, false, true), // owner source ATA (refunded)
      acc(TOKEN_PROGRAM, false, false),
    ],
    data,
  });
  // A refund of SOL arrives as wSOL: the account is closed after, so the refund is plain SOL. An order that sold another token closes nothing.
  return [prep, cancel, ...closeWsolIfNativeIxs(owner, [srcMint])];
}

/** Close a filled order on the Solana lane: the rent comes back to the owner. */
export async function closeFilledOrder(chain: ChainConfig, params: CancelOrderParams): Promise<string> {
  return submitSolanaTx(chain, closeFilledOrderIxs(params.ownerPubkey, params.order, ordersProgramKey(chain)), new PublicKey(params.ownerPubkey));
}

export async function cancelOrder(chain: ChainConfig, params: CancelOrderParams): Promise<string> {
  return submitSolanaTx(chain, cancelOrderIxs(params.ownerPubkey, params.order, ordersProgramKey(chain)), new PublicKey(params.ownerPubkey));
}

// ---- EVM lane (the EVM wallet via the CPI precompile) ----
// The order owner is the EVM user's external_auth PDA (Rome auto-signs it). A
// wallet-only the EVM wallet user creates the sole (input) order-PDA-owned escrow via
// HELPER create_ata_for_key (raw-pubkey owner) — a raw
// ATA-program CPI would NOT emulate on the EVM lane (only Rome's native HELPER
// precompile does). Then Place goes through the CPI precompile. The owner's dst
// ATA is made at placement when it is missing (the owner pays; the keeper never pays an owner's token-account rent).
// Rent of every account the helper creates: the Rome program's operator signer fronts it, but the program
// meters the signer's lamport drop of each helper CPI (state/origin.rs invoke_signed refund_to_signer ->
// add_fee) and GasTransfer charges fee - refund x gas price to the sending EVM wallet
// (vm/vm.rs gas_transfer). So the user pays it in gas; no operator subsidy.
// Proven end-to-end wallet-only on-chain.
const HELPER_ADDRESS = "0xff00000000000000000000000000000000000009";
const HELPER_IFACE = new ethers.Interface([
  "function create_ata(address user, bytes32 mint)",
  "function create_ata_for_key(bytes32 wallet, bytes32 mint)",
  "function swap_gas_to_lamports(uint64 lamports)",
]);
const b32 = (pk: PublicKey) => "0x" + pk.toBuffer().toString("hex");

// A brand-new EVM user's external_auth PDA holds ZERO SOL (gas funding doesn't
// materialize as PDA lamports), but Place pays the order-account rent from that
// PDA. So a cold PDA must first convert a little gas → SOL lamports (self-paid,
// no operator subsidy; one-time — the PDA keeps the balance for later orders).
// Warm PDAs (already funded) skip this. Threshold covers ~a few orders' rent.
const PDA_RENT_FLOOR = 3_000_000n;   // top up when the PDA is below this
const PDA_RENT_TOPUP = 10_000_000n;  // ~0.01 SOL → ~6 orders of 230-byte rent


async function evmSend(chain: ChainConfig, eoa: string, to: string, data: string): Promise<string> {
  const signer = await evmSigner(chain);
  const { maxFeePerGas, maxPriorityFeePerGas, gasLimit } = await resolveGas({ from: eoa, to, data }, chain.evmRpc);
  return sendAndConfirm(signer, { to, data, type: 2, maxFeePerGas, maxPriorityFeePerGas, gasLimit, value: 0n }, chain.evmRpc);
}

/**
 * The setup transactions (HELPER calldata) a placement needs first, from real chain reads — one place for the
 * flow and the pre-check, so they never disagree (the look-ahead, previewOrderEvm, counts the same steps):
 *   • a cold external_auth PDA is funded once with a little SOL (Place pays the order account's rent from it);
 *   • the order's input escrow, when it does not exist (a fresh nonce makes it new every time);
 *   • the owner's output account, when it does not exist (the keeper never pays an owner's token-account rent; for SOL it is
 *     the wSOL account: an EVM user's SOL is wSOL there, and a SOL fill or refund pays it, plain lamports only when none exists).
 * The decision itself is evmOrderSetupSteps (lib/ordersSetup.mjs).
 */
async function evmSetupCalls(conn: Connection, owner: PublicKey, pda: PublicKey, srcMint: PublicKey, inEscrow: PublicKey, dstMint: PublicKey, ownerDst: PublicKey): Promise<string[]> {
  const [inInfo, dstInfo] = await conn.getMultipleAccountsInfo([inEscrow, ownerDst]);
  const pdaLamports = BigInt(await conn.getBalance(owner));
  const steps: string[] = evmOrderSetupSteps({ pdaLamports, floor: PDA_RENT_FLOOR, inEscrowExists: !!inInfo, dstAtaExists: !!dstInfo });
  return steps.map((step) =>
    step === "fund" ? HELPER_IFACE.encodeFunctionData("swap_gas_to_lamports", [PDA_RENT_TOPUP])
    : step === "escrow" ? HELPER_IFACE.encodeFunctionData("create_ata_for_key", [b32(pda), b32(srcMint)])
    : HELPER_IFACE.encodeFunctionData("create_ata_for_key", [b32(owner), b32(dstMint)]));
}

// checkEvmSequence names the action in its reason texts ("this order may use ..."); its type lists only the swap family.
const ORDER_ACTION = "order" as never;

export type OrderPrecheck = { ok: true } | { ok: false; reason: string };

/**
 * The check an EVM-lane placement runs BEFORE its first wallet prompt (swapCheck.checkEvmSequence): the whole
 * sequence — the account funding, the escrow account, then the order — must be payable with what the wallet
 * holds, so a shortfall found at the last step never costs the person the earlier ones.
 *   • the token: the sell amount against the balance of the wallet's Rome account (where the order spends from);
 *   • the gas token: every step's gas limit x max fee. The setup steps are estimated now; the order itself cannot
 *     be (the escrow it needs does not exist yet) and takes the fixed bound of swapCheck.mjs (Rome answers
 *     21,000 for every call through the CPI precompile; not re-measured for Place itself).
 * A failed gas estimate throws (GasEstimateError): nothing has been sent and toTxStatus words it.
 */
export async function precheckOrderEvm(chain: ChainConfig, p: { eoa: string; pool: Pool; aToB: boolean; amount: bigint; symbol: string; decimals: number }): Promise<OrderPrecheck> {
  const owner = evmPdaFor(p.eoa, chain.romeEvmProgramId);
  const srcMint = p.aToB ? p.pool.mintA : p.pool.mintB;
  const dstMint = p.aToB ? p.pool.mintB : p.pool.mintA;
  const [balance, gasBalance] = await Promise.all([
    ataBalance(chain.solanaRpc, ownerAta(srcMint, owner)),
    evmGasBalance(chain.evmRpc, p.eoa),
  ]);
  if (balance == null || gasBalance == null) return { ok: false, reason: BALANCE_NOT_READ_TEXT };
  const inputs = [{ symbol: p.symbol, decimals: p.decimals, balance, spend: p.amount }];
  const chainGas = { symbol: chain.nativeCurrency.symbol, decimals: chain.nativeCurrency.decimals, balance: gasBalance };
  // A token shortfall is decided before any fee read.
  const early = checkEvmSequence({ inputs, gas: { ...chainGas, steps: [] }, action: ORDER_ACTION });
  if (!early.ok) return { ok: false, reason: early.reason };

  // The setup the flow will send, from the same reads the flow itself makes (a stand-in nonce: the escrow is new either way).
  const [pda] = orderPda(owner, BigInt(Date.now()), ordersProgramKey(chain));
  const setup = await evmSetupCalls(new Connection(chain.solanaRpc, "confirmed"), owner, pda, srcMint, escrowFor(srcMint, pda), dstMint, ownerAta(dstMint, owner));
  const estimated = await Promise.all(setup.map((data) => resolveGas({ from: p.eoa, to: HELPER_ADDRESS, data }, chain.evmRpc)));
  if (setup.length === 0) return { ok: true }; // not reachable with a fresh nonce; the token was checked above
  // The funding step's own gas estimate (resolveGas) is the cost counted for it, as the pool flows' pre-check does.
  const steps = sequenceSteps({
    setup: estimated.map((g) => ({ gasLimit: g.gasLimit, maxFeePerGas: g.maxFeePerGas })),
    main: null,
    bound: mainStepGasBound(),
  });
  const r = checkEvmSequence({ inputs, gas: { ...chainGas, steps }, action: ORDER_ACTION });
  return r.ok ? { ok: true } : { ok: false, reason: r.reason };
}

export interface PlaceOrderEvmParams extends Omit<PlaceOrderParams, "ownerPubkey" | "onSign"> {
  /** Connected EVM EOA (0x…). The order owner is its external_auth PDA. */
  eoa: string;
  /** Progress callback for the multi-tx flow (account prep → place). */
  onProgress?: (msg: string) => void;
  /** Flow-tracking stage callback: setup → the account-setup prompt(s) are
   *  about to open; place → the order prompt is about to open. */
  onStage?: (stage: "setup" | "place") => void;
  /** Called right before the order transaction is sent, so the caller can save the
   *  order to its tracked list first. If the confirmation wait then runs out, the
   *  order is already listed and can be cancelled. */
  onBeforePlace?: (o: { pda: string; nonce: bigint; owner: string }) => void;
  /** Called after each setup transaction (account funding, escrow) has landed, so a later failure can say it did. */
  onSetupLanded?: () => void;
}

export interface PlaceOrderEvmResult {
  txHash: string;
  pda: string;
  nonce: bigint;
  /** Order owner (external_auth PDA, base58) — the localStorage tracking key. */
  owner: string;
}

/**
 * Place a limit / DCA order on the EVM lane. Creates the sole (input)
 * order-PDA-owned escrow (create_ata_for_key) via HELPER, then Place via the CPI
 * precompile. The owner's output ATA is created here when it is missing (the user's own
 * account and cost: the keeper never pays it, and a SOL output reaches the EVM balance as wSOL).
 * Returns the owner PDA so the caller tracks the order under it (the open-orders
 * table reads EVM orders by external_auth PDA).
 */
export async function placeOrderEvm(chain: ChainConfig, params: PlaceOrderEvmParams): Promise<PlaceOrderEvmResult> {
  const { eoa, pool, aToB, amountInTotal, trancheIn, minOutPerTranche, intervalSecs } = params;
  const owner = evmPdaFor(eoa, chain.romeEvmProgramId); // order owner = external_auth PDA
  const ordersProgram = ordersProgramKey(chain);
  const nonce = BigInt(Date.now());
  const [pda, bump] = orderPda(owner, nonce, ordersProgram);

  const srcMint = aToB ? pool.mintA : pool.mintB;
  const dstMint = aToB ? pool.mintB : pool.mintA;
  const inEscrow = escrowFor(srcMint, pda);
  const ownerSrc = ownerAta(srcMint, owner);
  const ownerDst = ownerAta(dstMint, owner);

  const keeperFeeBps = params.keeperFeeBps ?? KEEPER_FEE_BPS;
  const expiryTs = params.expiryTs ?? BigInt(Math.floor(Date.now() / 1000) + DEFAULT_EXPIRY_SECS);

  // Provision ONLY what doesn't already exist, to minimize wallet prompts.
  // Rome's ~1.4M atomic CU ceiling means an ATA-create can't bundle with the
  // place, so it's its own tx. Fee-from-input has a single escrow (the input), so a
  // fresh placement is 1 escrow-create + 1 place = 2 prompts, plus one when the
  // owner's output account is missing.
  const conn = new Connection(chain.solanaRpc, "confirmed");
  const creates = await evmSetupCalls(conn, owner, pda, srcMint, inEscrow, dstMint, ownerDst);
  const total = creates.length + 1; // + the place tx
  if (creates.length) params.onStage?.("setup");
  for (let i = 0; i < creates.length; i++) {
    params.onProgress?.(`Setting up accounts (${i + 1}/${total})…`);
    await evmSend(chain, eoa, HELPER_ADDRESS, creates[i]).catch((e) => { throw markSetup(e); });
    params.onSetupLanded?.();
  }

  params.onStage?.("place");
  params.onProgress?.(`Placing order (${total}/${total})…`);
  const acc = (pubkey: PublicKey, isSigner: boolean, isWritable: boolean) => ({ pubkey, isSigner, isWritable });
  const keys = [
    acc(pda, false, true),        // order
    acc(owner, true, false),      // owner = external_auth PDA (auto-signed)
    acc(inEscrow, false, true),   // input escrow (the sole escrow now)
    acc(ownerSrc, false, true),
    acc(ownerDst, false, false),
    acc(srcMint, false, false),
    acc(dstMint, false, false),
    acc(pool.swapState, false, false),
    acc(owner, true, true),       // payer = external_auth PDA (auto-signed)
    acc(TOKEN_PROGRAM, false, false),
    acc(SYSTEM_PROGRAM, false, false),
  ];
  const calldata = buildEvmCalldata(keys, placeData({ nonce, bump, aToB, amountInTotal, trancheIn, minOutPerTranche, intervalSecs, expiryTs, keeperFeeBps }), ordersProgram);
  params.onBeforePlace?.({ pda: pda.toBase58(), nonce, owner: owner.toBase58() });
  const txHash = await evmSend(chain, eoa, CPI_PRECOMPILE, calldata);
  return { txHash, pda: pda.toBase58(), nonce, owner: owner.toBase58() };
}

export interface OrderEvmPreview {
  /** Cold external_auth PDA → a one-time account-funding prompt precedes setup. */
  needsPdaTopup: boolean;
  /** Total wallet prompts this placement will take (setup(s) + the order). */
  prompts: number;
}

/**
 * Look-ahead for an EVM-lane placement, from REAL chain reads — so the strip can
 * state an honest prompt count before the user commits. A fresh nonce means a
 * brand-new input escrow every time, so the escrow-setup prompt is always one; a
 * cold PDA (below the rent floor) adds a one-time funding prompt; the order is
 * the last. Mirrors exactly what placeOrderEvm decides at execution time.
 */
export async function previewOrderEvm(chain: ChainConfig, eoa: string, order?: { pool: Pool; aToB: boolean }): Promise<OrderEvmPreview> {
  const conn = new Connection(chain.solanaRpc, "confirmed");
  const owner = evmPdaFor(eoa, chain.romeEvmProgramId);
  const pdaLamports = BigInt(await conn.getBalance(owner));
  const needsPdaTopup = pdaLamports < PDA_RENT_FLOOR;
  if (!order) return { needsPdaTopup, prompts: 1 /* escrow setup */ + (needsPdaTopup ? 1 : 0) + 1 /* place */ };
  const srcMint = order.aToB ? order.pool.mintA : order.pool.mintB;
  const dstMint = order.aToB ? order.pool.mintB : order.pool.mintA;
  const [pda] = orderPda(owner, BigInt(Date.now()), ordersProgramKey(chain));
  const setup = await evmSetupCalls(conn, owner, pda, srcMint, escrowFor(srcMint, pda), dstMint, ownerAta(dstMint, owner));
  return { needsPdaTopup, prompts: setup.length + 1 /* place */ };
}

/** Cancel an order on the EVM lane (owner = external_auth PDA, via CPI precompile). */
export async function cancelOrderEvm(chain: ChainConfig, params: { eoa: string; order: CancelableOrder }): Promise<string> {
  return closeOrderEvm(chain, params, cancelData());
}

/** Close a filled order on the EVM lane: the rent comes back to the owner's external_auth PDA. */
export async function closeFilledOrderEvm(chain: ChainConfig, params: { eoa: string; order: CancelableOrder }): Promise<string> {
  return closeOrderEvm(chain, params, closeFilledData());
}

async function closeOrderEvm(chain: ChainConfig, params: { eoa: string; order: CancelableOrder }, data: Buffer): Promise<string> {
  const { eoa, order } = params;
  const owner = evmPdaFor(eoa, chain.romeEvmProgramId);
  const srcMint = order.aToB ? order.pool.mintA : order.pool.mintB;
  const ownerSrc = ownerAta(srcMint, owner);
  const acc = (pubkey: PublicKey, isSigner: boolean, isWritable: boolean) => ({ pubkey, isSigner, isWritable });
  const keys = [
    acc(new PublicKey(order.pda), false, true),
    acc(owner, true, true), // owner (authority + rent-reclaim dest)
    acc(new PublicKey(order.inputEscrow), false, true),
    acc(ownerSrc, false, true),
    acc(TOKEN_PROGRAM, false, false),
  ];
  const calldata = buildEvmCalldata(keys, data, ordersProgramKey(chain));
  return evmSend(chain, eoa, CPI_PRECOMPILE, calldata);
}

// ---- read live order state ----

export type OrderWithPda = ParsedOrder & { pda: string };

/**
 * Hydrate live state for a set of order PDAs. Uses getMultipleAccountsInfo
 * (the browser's /rpc allows no account-index reads). Filters to accounts actually
 * owned by the orders program and order-sized.
 */
export async function readOrders(chain: ChainConfig, pdaStrings: string[]): Promise<OrderWithPda[]> {
  if (!pdaStrings.length) return [];
  const conn = new Connection(chain.solanaRpc, "confirmed");
  const pubkeys = pdaStrings.map((s) => new PublicKey(s));
  const ordersProgram = ordersProgramKey(chain);
  const out: OrderWithPda[] = [];
  for (let at = 0; at < pubkeys.length; at += 100) { // the node answers at most 100 accounts per call
    const chunk = pubkeys.slice(at, at + 100);
    const infos = await conn.getMultipleAccountsInfo(chunk);
    infos.forEach((info, i) => {
      if (info && info.owner.equals(ordersProgram) && info.data.length === ORDER_LEN) {
        out.push({ ...parseOrder(info.data as Buffer), pda: chunk[i].toBase58() });
      }
    });
  }
  return out;
}

// ---- finding a wallet's orders ----

const DISCOVER_TIMEOUT_MS = 15_000;

/**
 * The order accounts a wallet owns, read from the chain — not only the ones this browser placed. `owner` is the order
 * owner: the Solana wallet, or the EVM wallet's external_auth PDA. The account-index read (getProgramAccounts with an
 * owner filter) is made by the site's server (/api/orders): the browser's own RPC allows only cheap reads. The caller
 * reads the accounts' live state with readOrders. Throws when the server could not read the chain.
 */
export async function discoverOrders(chain: ChainConfig, owner: string): Promise<string[]> {
  const res = await fetch(`/api/orders?chain=${encodeURIComponent(chain.chainId)}&owner=${encodeURIComponent(owner)}`, {
    cache: "no-store", signal: AbortSignal.timeout(DISCOVER_TIMEOUT_MS),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !Array.isArray(data?.pdas)) throw new Error(typeof data?.error === "string" ? data.error : `orders ${res.status}`);
  return data.pdas.filter((k: unknown): k is string => typeof k === "string");
}

/**
 * Order PDAs of a wallet: the chain's answer plus this browser's own records (a fresh order shows before the chain read catches
 * up). `chainRead` is false when the server's read failed and only this browser's records are returned: orders placed from
 * another browser or device are then missing, and the caller says so.
 */
export async function ordersOfWallet(chain: ChainConfig, owner: string): Promise<{ pdas: string[]; chainRead: boolean }> {
  const mine = loadTrackedOrders(owner, chain.chainId).map((o) => o.pda);
  let found: string[] = [];
  let chainRead = true;
  try {
    found = await discoverOrders(chain, owner);
  } catch (e) {
    if (!mine.length) throw e; // nothing local to show either: say the read failed
    chainRead = false;
  }
  return { pdas: mergePdas(mine, found), chainRead };
}

// ---- order tracking (localStorage, keyed by chain and owner pubkey) ----

/**
 * A placed order the app remembers locally. Only the PDA matters now: the order's pool, side and kind are read from
 * the chain account. The other fields stay for what older versions saved.
 */
export interface StoredOrder {
  pda: string;
  nonce: string; // stringified bigint
  pairId: string;
  tier: string;
  aToB: boolean;
  kind: "limit" | "dca";
  placedAt: number; // ms epoch
}

const LS_PREFIX = "rome-dex:orders:";
const lsKey = (owner: string, chainId?: string) => (chainId ? `${LS_PREFIX}${chainId}:${owner}` : LS_PREFIX + owner);

/**
 * Every tracked order PDA for an owner on a chain. Records an older version saved without a chain are read too:
 * an order of another chain is never shown, because the order's own pool decides what it is drawn with (OpenOrders).
 * Safe on SSR / disabled storage.
 */
export function loadTrackedOrders(owner: string | null | undefined, chainId?: string): StoredOrder[] {
  if (!owner || typeof window === "undefined") return [];
  const read = (key: string): StoredOrder[] => {
    try {
      const raw = window.localStorage.getItem(key);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? (arr as StoredOrder[]) : [];
    } catch {
      return [];
    }
  };
  const keyed = chainId ? read(lsKey(owner, chainId)) : [];
  return [...keyed, ...read(lsKey(owner)).filter((o) => !keyed.some((k) => k.pda === o.pda))];
}

/** Append a placed order (newest first) under the chain, de-duped by PDA. */
export function saveTrackedOrder(owner: string, order: StoredOrder, chainId?: string): void {
  if (!owner || typeof window === "undefined") return;
  try {
    const cur = loadTrackedOrders(owner, chainId);
    if (cur.some((o) => o.pda === order.pda)) return;
    const own = JSON.parse(window.localStorage.getItem(lsKey(owner, chainId)) ?? "[]");
    window.localStorage.setItem(lsKey(owner, chainId), JSON.stringify([order, ...(Array.isArray(own) ? own : [])]));
  } catch {
    // storage full / disabled — tracking is best-effort, never blocks placement.
  }
}
