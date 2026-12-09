/**
 * walletActions.ts — client-side transaction builders for both wallet lanes.
 *
 * EVM lane:
 *   Encodes a CPI invoke() call to 0xFF..08. The connected EOA's external_auth
 *   PDA is authority (index 2). Rome auto-signs via the PDA bump.
 *
 * Solana lane:
 *   Builds a plain Solana Transaction mirroring exactly the account layout of the
 *   proven on-chain swap. The connected Solana wallet pubkey is user_transfer_authority
 *   (signer at account index 2), using the user's own ATAs.
 *
 * No keys are held here — all signing is delegated to the wallet.
 */

import { PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddress, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { ethers } from "ethers";
import { resolveGas } from "./gas";
import { sendAndConfirm } from "./txWait.mjs";
import { isNativeMint, swapPrepIxs } from "./solPrep";
import { evmExternalAuthPda } from "./poolPda.mjs";
import { depositData, withdrawData, evmDepositInvoke, evmWithdrawInvoke, solanaDepositIxs, solanaWithdrawIxs } from "./openLiquidity.mjs";
import { getActiveSolWallet } from "./solWallet";
import { signAndSendSolana } from "./solTx";
import { requireEvmProvider } from "./evmWallet";
import { ataBalanceOrStop } from "./balances";
import { buildSwapMetas, buildDepositMetas, buildWithdrawMetas } from "./dexMetas.mjs";
import type { ChainConfig } from "./chains/types";
import { mergeTiers, groupPairs, pickTier } from "./poolBook.mjs";
import { bookTiersOf, type BookTier, type TokenFacts } from "./poolBookStore";

// ---- chain-agnostic constants ----
export const CPI_PRECOMPILE = "0xFF00000000000000000000000000000000000008";
const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const TOKEN = TOKEN_PROGRAM_ID;

// Pool constants — a decoded fee-tier pool of a specific pair (mirror
// chain.ts / the active chain's dex.tiers). Every pool carries its pair identity
// so the app is multi-pair: the same tier label (e.g. "0.30%") exists across
// pairs, so resolution is always (pairId, tier), and `poolId` is the
// globally-unique route id.
export interface Pool {
  pairId: string;
  pairName: string;
  poolId: number;
  tier: string;
  bps: number;
  program: PublicKey;
  swapState: PublicKey;
  authority: PublicKey;
  mintA: PublicKey;
  mintB: PublicKey;
  vaultA: PublicKey;
  vaultB: PublicKey;
  poolMint: PublicKey;
  symbolA: string;
  symbolB: string;
  decimalsA: number;
  decimalsB: number;
  /** "open" for a pool anyone created (lib/poolBook.mjs); absent for a configured pool. */
  source?: "config" | "open";
  /** false only for an open pool that is not listed by default (it shows under Show all). */
  listed?: boolean;
  /** What the pools list says about each token of an open pool (verified, look-alike). */
  tokenA?: TokenFacts | null;
  tokenB?: TokenFacts | null;
}

interface RawTier {
  pairId?: string; pairName?: string; poolId?: number;
  tier: string; bps: number; program: string; swapState: string; authority: string;
  mintA: string; mintB: string; vaultA: string; vaultB: string; poolMint: string;
  decimalsA?: number; decimalsB?: number;
  symbols?: { A?: string; B?: string }; symbolA?: string; symbolB?: string;
  source?: "config" | "open"; listed?: boolean; tokenA?: TokenFacts | null; tokenB?: TokenFacts | null;
}

const symA = (t: RawTier) => t.symbols?.A ?? t.symbolA ?? "A";
const symB = (t: RawTier) => t.symbols?.B ?? t.symbolB ?? "B";

function decodePool(t: RawTier): Pool {
  const a = symA(t), b = symB(t);
  return {
    pairId: t.pairId ?? `${a}-${b}`,
    pairName: t.pairName ?? `${a} / ${b}`,
    poolId: t.poolId ?? t.bps,
    tier: t.tier, bps: t.bps,
    program: new PublicKey(t.program), swapState: new PublicKey(t.swapState), authority: new PublicKey(t.authority),
    mintA: new PublicKey(t.mintA), mintB: new PublicKey(t.mintB),
    vaultA: new PublicKey(t.vaultA), vaultB: new PublicKey(t.vaultB),
    poolMint: new PublicKey(t.poolMint),
    symbolA: a, symbolB: b,
    decimalsA: t.decimalsA ?? 6, decimalsB: t.decimalsB ?? 9,
    ...(t.source ? { source: t.source, listed: t.listed !== false, tokenA: t.tokenA ?? null, tokenB: t.tokenB ?? null } : {}),
  };
}

// Every pool across every pair for a chain: the configured tiers in config order (ordered by pair, then bps), then the open pools of the pool book
// (lib/poolBookStore.ts, filled by useOpenBook while the open-pools switch is on for the wallet). `book` is the open pools to add; by default the chain's
// book as the browser holds it, so every builder sees the pool the card shows. Empty book (switch off): exactly the configured tiers.
export function tiersOf(chain: ChainConfig, book: BookTier[] = bookTiersOf(chain.chainId)): Pool[] {
  return mergeTiers(chain.dex.tiers as unknown as RawTier[], book as unknown as RawTier[]).map(decodePool);
}

// A tradeable pair = its identity + the set of fee-tier pools that exist for it.
export interface Pair {
  pairId: string;
  pairName: string;
  symbolA: string;
  symbolB: string;
  decimalsA: number;
  decimalsB: number;
  mintA: PublicKey;
  mintB: PublicKey;
  tiers: Pool[];
  /** "open" when every pool of the market is one anyone created; a configured market is "config". Two markets can share a name: this tells them apart. */
  source: "config" | "open";
  /** false when every pool of the market is unlisted (shown only under Show all). */
  listed: boolean;
  /** The token facts of an open market (verified, look-alike); undefined for a configured one. */
  tokenA?: TokenFacts;
  tokenB?: TokenFacts;
}

// Derive the pair list for a chain (dedup by pairId, preserving first-seen order): the configured markets, then the markets of the open pools in `book`.
export function pairsOf(chain: ChainConfig, book?: BookTier[]): Pair[] {
  return groupPairs(tiersOf(chain, book)) as Pair[];
}

// The chain's own default market, never an open one.
export function defaultPairId(chain: ChainConfig): string {
  return pairsOf(chain, [])[0]?.pairId ?? "USDC-SOL";
}

// The market a pairId names, or undefined: an unknown id is not answered with the first market (the card would show one market and quote another).
export function pairById(chain: ChainConfig, pairId?: string | null, book?: BookTier[]): Pair | undefined {
  return pairsOf(chain, book).find((p) => p.pairId === pairId);
}

// Symbols for the default pair (home hero + LegStrip).
export function poolSymbols(chain: ChainConfig): { A: string; B: string } {
  const first = pairsOf(chain, [])[0];
  return { A: first?.symbolA ?? "A", B: first?.symbolB ?? "B" };
}

// Resolve (pairId, tier) to a pool, or undefined. Defaults: the default pair, then its 0.30% tier. A pair or a tier that is not in the book is not answered
// with another pool (it used to be the 0.30% tier, silently): a trade goes to the pool the person reviewed, or to none.
// `expectSwapState` pins the pool the person reviewed: a pool at that (pair, tier) with another swapState is not answered (lib/poolBook.mjs pickTier).
export function findPoolForTier(chain: ChainConfig, tier?: string | null, pairId?: string | null, book?: BookTier[], expectSwapState?: string | null): Pool | undefined {
  return pickTier(tiersOf(chain, book), defaultPairId(chain), tier, pairId, expectSwapState) as Pool | undefined;
}

export const POOL_NOT_FOUND_TEXT = "That pool is not in your list. Reload the page.";

// The same, for a trade: a pool that is not there stops it.
export function poolForTier(chain: ChainConfig, tier?: string | null, pairId?: string | null, book?: BookTier[], expectSwapState?: string | null): Pool {
  const pool = findPoolForTier(chain, tier, pairId, book, expectSwapState);
  if (!pool) throw new Error(POOL_NOT_FOUND_TEXT);
  return pool;
}

// ---- encoding helpers ----
function u64le(v: bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(v);
  return b;
}

export function swapExactInData(amountIn: bigint, minOut: bigint): Buffer {
  return Buffer.concat([Buffer.from([1]), u64le(amountIn), u64le(minOut)]);
}
export function swapExactOutData(amountOut: bigint, maxIn: bigint): Buffer {
  return Buffer.concat([Buffer.from([6]), u64le(amountOut), u64le(maxIn)]);
}
// Deposit and withdraw data live in openLiquidity.mjs (one encoder for configured and open pools).
export { depositData, withdrawData };

// ---- PDA derivation ----

/** Derive the external_auth PDA for an EVM EOA (EIP-55 or lowercase 0x... accepted). */
export function evmPdaFor(eoa: string, romeEvmProgramId: string): PublicKey {
  return evmExternalAuthPda(eoa, romeEvmProgramId);
}

/** Derive an ATA for `owner` (PublicKey) and `mint` (PublicKey). */
export async function ataFor(owner: PublicKey, mint: PublicKey): Promise<PublicKey> {
  return getAssociatedTokenAddress(mint, owner, true, TOKEN_PROGRAM_ID, ATA_PROGRAM);
}

// ---- SwapV2 account layouts (pure builders in dexMetas.mjs; mirrors
// sdk/rome-dex.ts — keep both in sync on any account-list change) ----

export type AccMeta = { pubkey: PublicKey; isSigner: boolean; isWritable: boolean };

export function buildSwapAccounts(
  dir: "AtoB" | "BtoA",
  authority: PublicKey,
  srcAta: PublicKey,
  dstAta: PublicKey,
  pool: Pool,
): AccMeta[] {
  return buildSwapMetas(dir, authority, srcAta, dstAta, pool, TOKEN);
}

export function buildDepositAccounts(
  authority: PublicKey,
  uA: PublicKey,
  uB: PublicKey,
  uLp: PublicKey,
  pool: Pool,
): AccMeta[] {
  return buildDepositMetas(authority, uA, uB, uLp, pool, TOKEN);
}

export function buildWithdrawAccounts(
  authority: PublicKey,
  uLp: PublicKey,
  uA: PublicKey,
  uB: PublicKey,
  pool: Pool,
): AccMeta[] {
  return buildWithdrawMetas(authority, uLp, uA, uB, pool, TOKEN);
}

// ============================================================
// EVM LANE — the EVM wallet signs an eth_sendTransaction to 0xFF..08
// ============================================================

const cpiIface = new ethers.Interface([
  "function invoke(bytes32 program,(bytes32,bool,bool)[] accounts,bytes data)",
]);

function b32(pk: PublicKey): string {
  return "0x" + Buffer.from(pk.toBuffer()).toString("hex");
}

/** Build invoke() calldata for the CPI precompile targeting `program`. */
export function buildEvmCalldata(accounts: AccMeta[], data: Buffer, program: PublicKey): string {
  const accs = accounts.map((a) => [b32(a.pubkey), a.isSigner, a.isWritable] as [string, boolean, boolean]);
  return cpiIface.encodeFunctionData("invoke", [b32(program), accs, "0x" + data.toString("hex")]);
}

/**
 * Ensure the connected EVM wallet is on `chain`'s network, switching (or adding,
 * on 4902) as needed. Called on chain-switch and, through evmSigner, before every
 * EVM-lane send so a tx never lands on the wrong network. Throws if the user
 * rejects the switch, or if the wallet only added the network and stayed on its old one.
 */
export async function ensureEvmNetwork(chain: ChainConfig): Promise<void> {
  const eth = requireEvmProvider();
  const hexId = "0x" + Number(chain.chainId).toString(16);
  // Already there: no prompt. A wallet that cannot answer is asked to switch below.
  const onChain = async () => { try { return Number(await eth.request({ method: "eth_chainId" })) === Number(chain.chainId); } catch { return false; } };
  if (await onChain()) return;
  try {
    await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hexId }] });
  } catch (e: unknown) {
    if ((e as { code?: number })?.code === 4902) {
      await eth.request({
        method: "wallet_addEthereumChain",
        params: [{
          chainId: hexId,
          chainName: `Rome ${chain.name}`,
          rpcUrls: [chain.evmRpc],
          nativeCurrency: chain.nativeCurrency,
          blockExplorerUrls: [chain.explorerBase.replace(/\/tx$/, "")],
        }],
      });
      // Some wallets add the network but stay on the old one: stop here, and say what to do (it was not a cancel).
      if (!(await onChain())) throw Object.assign(new Error(`Your wallet is still on another network. Switch it to Rome ${chain.name} and try again.`), { code: "WRONG_NETWORK" });
    } else {
      throw e;
    }
  }
}

/** The connected EVM wallet's signer for `chain`: the wallet is moved to that network first. The one way every EVM send gets its signer. */
export async function evmSigner(chain: ChainConfig) {
  await ensureEvmNetwork(chain);
  const provider = new ethers.BrowserProvider(requireEvmProvider(), { chainId: Number(chain.chainId), name: chain.name.toLowerCase() });
  return provider.getSigner();
}

export interface EvmSwapParams {
  /** The active chain config. */
  chain: ChainConfig;
  /** Connected EOA (0x...). */
  eoa: string;
  dir: "AtoB" | "BtoA";
  mode: "exactIn" | "exactOut";
  /** Fee-tier label (e.g. "0.05%"); defaults to the 0.30% tier. */
  tier?: string;
  /** Pair id (e.g. "USDC-SOL"); defaults to the default pair. */
  pairId?: string;
  /** The pool the person reviewed (base58 swapState): the builder refuses a pool at this (pair, tier) that is not it, so it never re-looks-up another pool. */
  expectSwapState?: string;
  amountIn?: bigint;   // exactIn
  minOut?: bigint;     // exactIn
  amountOut?: bigint;  // exactOut
  maxIn?: bigint;      // exactOut
  /** User-chosen priority tip (gwei). Omitted → congestion-aware network default. */
  priorityFeeGwei?: number;
}

/** The literal CPI calldata an EVM-lane swap sends (pure; the harness submits the same bytes). */
export async function evmSwapCalldata(params: EvmSwapParams): Promise<string> {
  const { chain, eoa, dir, mode, tier, pairId, amountIn, minOut, amountOut, maxIn, expectSwapState } = params;
  // Route to the selected pair + fee tier's pool (the one reviewed, when pinned).
  const pool = poolForTier(chain, tier, pairId, undefined, expectSwapState);
  // Derive authority PDA for EOA
  const pda = evmPdaFor(eoa, chain.romeEvmProgramId);
  // Use PDA's ATAs as src/dst (same as server-side chain.ts)
  const srcMint = dir === "AtoB" ? pool.mintA : pool.mintB;
  const dstMint = dir === "AtoB" ? pool.mintB : pool.mintA;
  const srcAta = await ataFor(pda, srcMint);
  const dstAta = await ataFor(pda, dstMint);

  const accounts = buildSwapAccounts(dir, pda, srcAta, dstAta, pool);
  const data = mode === "exactIn"
    ? swapExactInData(amountIn!, minOut ?? 0n)
    : swapExactOutData(amountOut!, maxIn ?? 0n);
  return buildEvmCalldata(accounts, data, pool.program);
}

/**
 * Execute a swap via EVM lane.
 * Returns the EVM tx hash on success.
 */
export async function evmSwap(params: EvmSwapParams): Promise<string> {
  const { chain, eoa, priorityFeeGwei } = params;
  const calldata = await evmSwapCalldata(params);

  // Use ethers BrowserProvider to send through the EVM wallet
  const signer = await evmSigner(chain);
  const { maxFeePerGas, maxPriorityFeePerGas, gasLimit } = await resolveGas({ from: eoa, to: CPI_PRECOMPILE, data: calldata, priorityFeeGwei }, chain.evmRpc);
  return sendAndConfirm(signer, {
    to: CPI_PRECOMPILE,
    data: calldata,
    type: 2,
    maxFeePerGas,
    maxPriorityFeePerGas,
    gasLimit,
    value: 0n,
  }, chain.evmRpc);
}

export interface SolanaSwapParams {
  /** The active chain config. */
  chain: ChainConfig;
  /** Connected the Solana wallet public key (base58). */
  userPubkey: string;
  dir: "AtoB" | "BtoA";
  mode: "exactIn" | "exactOut";
  /** Fee-tier label (e.g. "0.05%"); defaults to the 0.30% tier. */
  tier?: string;
  /** Pair id (e.g. "USDC-SOL"); defaults to the default pair. */
  pairId?: string;
  /** The pool the person reviewed (base58 swapState): the builder refuses a pool at this (pair, tier) that is not it, so it never re-looks-up another pool. */
  expectSwapState?: string;
  amountIn?: bigint;   // exactIn
  minOut?: bigint;     // exactIn
  amountOut?: bigint;  // exactOut
  maxIn?: bigint;      // exactOut
  /** Flow-tracking callback: the wallet prompt is about to open. */
  onStage?: (stage: "sign") => void;
  /** Called with the signature when 20 s pass without a result; the wait goes on and may still end in success. */
  onConfirming?: (signature: string) => void;
}

// ============================================================
// SOLANA LANE — the Solana wallet signs a native Solana Transaction
// ============================================================

/**
 * Execute a swap via Solana lane.
 * The connected pubkey is the user_transfer_authority (signer at idx 2).
 * The user's own ATAs are used as src/dst.
 * Returns the Solana tx signature on success.
 */
export async function solanaSwap(params: SolanaSwapParams): Promise<string> {
  const { chain, userPubkey, dir, mode, tier, pairId, amountIn, minOut, amountOut, maxIn, expectSwapState } = params;
  if (!getActiveSolWallet()) throw new Error("Solana wallet not connected");

  // Route to the selected pair + fee tier's pool (the one reviewed, when pinned).
  const pool = poolForTier(chain, tier, pairId, undefined, expectSwapState);
  const authority = new PublicKey(userPubkey);
  const srcMint = dir === "AtoB" ? pool.mintA : pool.mintB;
  const dstMint = dir === "AtoB" ? pool.mintB : pool.mintA;
  const srcAta = await ataFor(authority, srcMint);
  const dstAta = await ataFor(authority, dstMint);

  const accounts = buildSwapAccounts(dir, authority, srcAta, dstAta, pool);
  const data = mode === "exactIn"
    ? swapExactInData(amountIn!, minOut ?? 0n)
    : swapExactOutData(amountOut!, maxIn ?? 0n);

  // In-flow account prep (brand-new-wallet rule): ensure the destination ATA (and source, when it's wSOL), wrap plain SOL to cover a native
  // input, and end with a close of the wSOL account whenever SOL is paid or received, so the leftover and the SOL output are plain SOL (solUnwrap.mjs).
  // Idempotent — no-ops for returning users. One builder for the card and the inline trade of a pool: solPrep.swapPrepIxs.
  const { pre: prepIxs, post: unwrapIxs } = swapPrepIxs({
    owner: authority, srcMint, dstMint, spend: mode === "exactIn" ? amountIn! : maxIn ?? 0n,
    srcBalance: isNativeMint(srcMint) ? await ataBalanceOrStop(chain.solanaRpc, srcAta) : null,
  });

  const ix = new TransactionInstruction({
    programId: pool.program,
    keys: accounts,
    data,
  });

  // v1 transport: the wallet signs a SIMD-0385 v1 wire (Wallet Standard), the
  // app submits to Rome's substrate RPC and confirms (lib/solTx.ts).
  const signature = await signAndSendSolana({
    solanaRpc: chain.solanaRpc, cluster: chain.solanaCluster, feePayer: authority,
    ixs: [...prepIxs, ix, ...unwrapIxs], onSign: () => params.onStage?.("sign"), onStillConfirming: params.onConfirming,
  });
  return signature;
}

// ============================================================
// EVM LANE — Deposit / Withdraw (the EVM wallet)
// ============================================================

export interface EvmDepositParams {
  /** The pool the person reviewed, used as is (an open pool: lib/openLiquidity.mjs openPoolOf). Without it the pool is looked up by (pair, tier). */
  pool?: Pool;
  chain: ChainConfig;
  eoa: string;
  tier?: string;
  pairId?: string;
  lp: bigint;
  maxA: bigint;
  maxB: bigint;
  /** User-chosen priority tip (gwei). Omitted → congestion-aware network default. */
  priorityFeeGwei?: number;
}

/** The literal CPI calldata an EVM-lane add-liquidity sends. */
export async function evmDepositCalldata(params: EvmDepositParams): Promise<string> {
  const { chain, eoa, tier, pairId, lp, maxA, maxB } = params;
  const pool = params.pool ?? poolForTier(chain, tier, pairId);
  const owner = evmPdaFor(eoa, chain.romeEvmProgramId);
  const { accounts, data } = evmDepositInvoke({ pool, owner, lp, maxA, maxB });
  return buildEvmCalldata(accounts, data, pool.program);
}

export async function evmDeposit(params: EvmDepositParams): Promise<string> {
  const { chain, eoa, priorityFeeGwei } = params;
  const calldata = await evmDepositCalldata(params);

  const signer = await evmSigner(chain);
  const { maxFeePerGas, maxPriorityFeePerGas, gasLimit } = await resolveGas({ from: eoa, to: CPI_PRECOMPILE, data: calldata, priorityFeeGwei }, chain.evmRpc);
  return sendAndConfirm(signer, {
    to: CPI_PRECOMPILE,
    data: calldata,
    type: 2,
    maxFeePerGas,
    maxPriorityFeePerGas,
    gasLimit,
    value: 0n,
  }, chain.evmRpc);
}

export interface EvmWithdrawParams {
  /** The pool the person reviewed, used as is (an open pool: lib/openLiquidity.mjs openPoolOf). Without it the pool is looked up by (pair, tier). */
  pool?: Pool;
  chain: ChainConfig;
  eoa: string;
  tier?: string;
  pairId?: string;
  lp: bigint;
  minA: bigint;
  minB: bigint;
  /** The LP token account burned from (base58); the user's LP ATA when omitted. The creator's seed LP is in the pool's creation account (lib/lpHolding.mjs). */
  source?: string;
  /** User-chosen priority tip (gwei). Omitted → congestion-aware network default. */
  priorityFeeGwei?: number;
}

/** The literal CPI calldata an EVM-lane remove-liquidity sends. */
export async function evmWithdrawCalldata(params: EvmWithdrawParams): Promise<string> {
  const { chain, eoa, tier, pairId, lp, minA, minB, source } = params;
  const pool = params.pool ?? poolForTier(chain, tier, pairId);
  const owner = evmPdaFor(eoa, chain.romeEvmProgramId);
  const { accounts, data } = evmWithdrawInvoke({ pool, owner, lp, minA, minB, source });
  return buildEvmCalldata(accounts, data, pool.program);
}

export async function evmWithdraw(params: EvmWithdrawParams): Promise<string> {
  const { chain, eoa, priorityFeeGwei } = params;
  const calldata = await evmWithdrawCalldata(params);

  const signer = await evmSigner(chain);
  const { maxFeePerGas, maxPriorityFeePerGas, gasLimit } = await resolveGas({ from: eoa, to: CPI_PRECOMPILE, data: calldata, priorityFeeGwei }, chain.evmRpc);
  return sendAndConfirm(signer, {
    to: CPI_PRECOMPILE,
    data: calldata,
    type: 2,
    maxFeePerGas,
    maxPriorityFeePerGas,
    gasLimit,
    value: 0n,
  }, chain.evmRpc);
}

// ============================================================
// SOLANA LANE — Deposit / Withdraw (the Solana wallet)
// ============================================================

export interface SolanaDepositParams {
  /** The pool the person reviewed, used as is (an open pool: lib/openLiquidity.mjs openPoolOf). Without it the pool is looked up by (pair, tier). */
  pool?: Pool;
  chain: ChainConfig;
  userPubkey: string;
  tier?: string;
  pairId?: string;
  lp: bigint;
  maxA: bigint;
  maxB: bigint;
  /** Flow-tracking callback: the wallet prompt is about to open. */
  onSign?: () => void;
  /** Called with the signature when 20 s pass without a result; the wait goes on and may still end in success. */
  onConfirming?: (signature: string) => void;
}

export async function solanaDeposit(params: SolanaDepositParams): Promise<string> {
  const { chain, userPubkey, tier, pairId, lp, maxA, maxB } = params;
  if (!getActiveSolWallet()) throw new Error("Solana wallet not connected");

  const pool = params.pool ?? poolForTier(chain, tier, pairId);
  const authority = new PublicKey(userPubkey);
  const uA = await ataFor(authority, pool.mintA);
  const uB = await ataFor(authority, pool.mintB);

  // In-flow account prep (brand-new-wallet rule): the LP-mint ATA never exists for a first-time LP, so A/B/LP are created idempotently, plain SOL is wrapped
  // to cover a native-side deposit, and the wSOL account is closed after (the unused excess comes back as SOL). One builder for configured and open pools.
  const ixs = solanaDepositIxs({
    pool, authority, lp, maxA, maxB,
    balA: isNativeMint(pool.mintA) ? await ataBalanceOrStop(chain.solanaRpc, uA) : null,
    balB: isNativeMint(pool.mintB) ? await ataBalanceOrStop(chain.solanaRpc, uB) : null,
  });

  const signature = await signAndSendSolana({
    solanaRpc: chain.solanaRpc, cluster: chain.solanaCluster, feePayer: authority,
    ixs, onSign: () => params.onSign?.(), onStillConfirming: params.onConfirming,
  });
  return signature;
}

export interface SolanaWithdrawParams {
  /** The pool the person reviewed, used as is (an open pool: lib/openLiquidity.mjs openPoolOf). Without it the pool is looked up by (pair, tier). */
  pool?: Pool;
  chain: ChainConfig;
  userPubkey: string;
  tier?: string;
  pairId?: string;
  lp: bigint;
  minA: bigint;
  minB: bigint;
  /** One withdraw per LP account ({ source, lp, minA, minB }, lib/lpHolding.mjs splitWithdrawal), all in the ONE transaction; without it `lp` is burned from the LP ATA. */
  slices?: { source: string; lp: bigint; minA: bigint; minB: bigint }[];
  /** Flow-tracking callback: the wallet prompt is about to open. */
  onSign?: () => void;
  /** Called with the signature when 20 s pass without a result; the wait goes on and may still end in success. */
  onConfirming?: (signature: string) => void;
}

export async function solanaWithdraw(params: SolanaWithdrawParams): Promise<string> {
  const { chain, userPubkey, tier, pairId, lp, minA, minB, slices } = params;
  if (!getActiveSolWallet()) throw new Error("Solana wallet not connected");

  const pool = params.pool ?? poolForTier(chain, tier, pairId);
  const authority = new PublicKey(userPubkey);
  // Output A/B accounts may not exist (e.g. LP received by transfer): created in the same transaction. A payout that returns SOL arrives as wSOL, which is
  // closed in the same transaction (plain SOL for the user, solUnwrap.mjs).
  const ixs = solanaWithdrawIxs({ pool, authority, lp, minA, minB, slices });

  const signature = await signAndSendSolana({
    solanaRpc: chain.solanaRpc, cluster: chain.solanaCluster, feePayer: authority,
    ixs, onSign: () => params.onSign?.(), onStillConfirming: params.onConfirming,
  });
  return signature;
}

// Type augmentation for window.ethereum and window.solana
declare global {
  interface Window {
    ethereum?: ethers.Eip1193Provider & {
      request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
    };
    solana?: {
      isPhantom?: boolean;
      connect: (opts?: { onlyIfTrusted?: boolean }) => Promise<{ publicKey: { toString(): string } }>;
      disconnect: () => Promise<void>;
      signTransaction: (tx: Transaction) => Promise<Transaction>;
      signAndSendTransaction: (tx: Transaction) => Promise<{ signature: string }>;
      publicKey?: { toString(): string } | null;
    };
  }
}
