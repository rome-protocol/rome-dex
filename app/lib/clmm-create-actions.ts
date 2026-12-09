// clmm-create-actions.ts — dual-lane submit for creating a NEW CLMM pool. Imports
// wallet/window runtime. Both lanes drive the SAME pure
// builders (clmm-create.ts) that the on-chain proof verifies, so the UI path is byte-identical to what passed on Hadrian.
//
//   • Solana lane — the connected wallet signs: create the two vault ATAs + InitPool,
//     then one InitTickArray per array the initial range spans. The SOL the rent needs
//     (the chain's own rent of each account) is checked before the first signature.
//   • EVM lane — the CPI precompile drives it: bootstrap the external_auth PDA with
//     lamports (gas→SOL) for all the rent, create the pool-PDA vault ATAs via the
//     HELPER, then InitPool + InitTickArray(s) via CPI (PDA auto-signed as payer).
//     The tokens-free sequence's network fee (every step) is checked before the first prompt.
// Both lanes refuse a pool that already exists at this pair and fee (the pair has ONE canonical
// order here: mint0 < mint1), before asking for a signature.

import { ethers } from "ethers";
import { Connection, PublicKey, TransactionInstruction } from "@solana/web3.js";
import {
  getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { CPI_PRECOMPILE, evmPdaFor, evmSigner } from "./walletActions";
import { resolveGas } from "./gas";
import { sendAndConfirm } from "./txWait.mjs";
import { getActiveSolWallet } from "./solWallet";
import { signAndSendSolana } from "./solTx";
import { solBalance } from "./balances";
import { clmmShortSolText, clmmPrepareText } from "./createReview.mjs";
import { clmmSolCost, clmmRentEstimate, clmmEvmPdaNeed, clmmPrepareEstimate, clmmPrepareSolCost, CLMM_POOL_LEN, CLMM_TICK_ARRAY_LEN, CLMM_VAULT_LEN } from "./createCheck.mjs";
import { precheckEvmCreate, type CreateCall } from "./createPrecheck";
import { decodePool } from "./clmm-quote";
import { BALANCE_NOT_READ_TEXT } from "./swapCheck.mjs";
import type { CreateHooks } from "./createPool-actions";
import {
  poolPdaFor, tickArrayPdaFor, vaultAtaFor, orderMints, tickArrayStartsForRange,
  buildInitPoolIx, buildInitTickArrayIx, buildSetPriceIx, initPoolData, initTickArrayData,
} from "./clmm-create";
import { setPriceData, clmmCreateMode } from "./clmmReprice.mjs";
import type { ChainConfig } from "./chains/types";

// The active chain's CLMM program (throws if the chain has no CLMM product).
function clmmProgram(chain: ChainConfig): PublicKey {
  if (!chain.clmm) throw new Error("This chain has no CLMM product.");
  return new PublicKey(chain.clmm.program);
}
const HELPER = "0xff00000000000000000000000000000000000009";
// Account sizes for the EVM-lane rent bootstrap: CLMM_POOL_LEN / CLMM_TICK_ARRAY_LEN (createCheck.mjs, one place).
const BOOTSTRAP_MARGIN = 5_000_000n;

const b32 = (pk: PublicKey): string => "0x" + Buffer.from(pk.toBuffer()).toString("hex");
const CPI_IFACE = new ethers.Interface(["function invoke(bytes32 program_id, (bytes32 pubkey, bool is_signer, bool is_writable)[] accounts, bytes data)"]);
const HELPER_IFACE = new ethers.Interface([
  "function swap_gas_to_lamports(uint64 lamports)",
  "function create_ata_for_key(bytes32 wallet, bytes32 mint)",
]);

export interface CreateClmmParams {
  mintA: string; mintB: string;
  feePips: number; tickSpacing: number;
  sqrtPrice: bigint;
  tickLower: number; tickUpper: number;
  /** For the texts only. */
  symbol0?: string; symbol1?: string;
}
/** More than the hooks of a simple create: onPoolCreated says the pool itself landed (a later failure is then the price range). */
export interface ClmmHooks extends CreateHooks { onPoolCreated?: (pool: string) => void; }

export interface ExistingClmm { pool: string; sqrtPrice: bigint; positionLiquidity: bigint }
/** Is there already a concentrated pool at this pair and fee? One canonical order (mint0 < mint1), so one address.
 *  Returns it with its price and position liquidity; null when none. Throws when the read fails (never "no pool"). */
export async function findExistingClmm(chain: ChainConfig, mintA: string, mintB: string, feePips: number): Promise<ExistingClmm | null> {
  const program = clmmProgram(chain);
  const { mint0, mint1 } = orderMints(new PublicKey(mintA), new PublicKey(mintB));
  const [pool] = poolPdaFor(program, mint0, mint1, feePips);
  const info = await new Connection(chain.solanaRpc, "confirmed").getAccountInfo(pool);
  if (!info || !info.owner.equals(program)) return null;
  const s = decodePool(info.data);
  return s.isInitialized ? { pool: pool.toBase58(), sqrtPrice: s.sqrtPrice, positionLiquidity: s.positionLiquidity } : null;
}
/** The price-range accounts of `starts` that do not exist yet: a pool created by someone else may already hold some. */
async function missingStarts(chain: ChainConfig, program: PublicKey, pool: PublicKey, starts: number[]): Promise<number[]> {
  const infos = await new Connection(chain.solanaRpc, "confirmed").getMultipleAccountsInfo(starts.map((s) => tickArrayPdaFor(program, pool, s)[0]));
  return starts.filter((_, i) => !infos[i]);
}
const REPRICE_LABEL = "Set the pool's price";
export interface ClmmRentRates { pool: bigint; tickArray: bigint; vault: bigint; wallet: bigint }
const ratesByRpc = new Map<string, Promise<ClmmRentRates>>();
/** The chain's rent-exempt minimum of the pool, a price-range account, a vault and a plain account (the wallet's own minimum): read once per RPC, then kept (the rate does not move). A failed read is tried again next time. */
export function readClmmRentRates(chain: ChainConfig): Promise<ClmmRentRates> {
  let p = ratesByRpc.get(chain.solanaRpc);
  if (!p) {
    const conn = new Connection(chain.solanaRpc, "confirmed");
    const rent = async (len: number) => BigInt(await conn.getMinimumBalanceForRentExemption(len));
    p = Promise.all([rent(CLMM_POOL_LEN), rent(CLMM_TICK_ARRAY_LEN), rent(CLMM_VAULT_LEN), rent(0)]).then(([pool, tickArray, vault, wallet]) => ({ pool, tickArray, vault, wallet }));
    ratesByRpc.set(chain.solanaRpc, p);
    p.catch(() => { if (ratesByRpc.get(chain.solanaRpc) === p) ratesByRpc.delete(chain.solanaRpc); });
  }
  return p;
}

/** What a create at this pair, fee and price range makes: the chain's rents, and how many of its vault ATAs and price-range accounts do not exist yet (those that do cost nothing). */
export async function readClmmCreateCosts(chain: ChainConfig, mintA: string, mintB: string, feePips: number, starts: number[]): Promise<{ rates: ClmmRentRates; vaultsToCreate: number; tickArraysToCreate: number }> {
  const program = clmmProgram(chain);
  const { mint0, mint1 } = orderMints(new PublicKey(mintA), new PublicKey(mintB));
  const [pool] = poolPdaFor(program, mint0, mint1, feePips);
  const vaults = [vaultAtaFor(pool, mint0), vaultAtaFor(pool, mint1)];
  const arrays = starts.map((s) => tickArrayPdaFor(program, pool, s)[0]);
  const [rates, infos] = await Promise.all([readClmmRentRates(chain), new Connection(chain.solanaRpc, "confirmed").getMultipleAccountsInfo([...vaults, ...arrays])]);
  return { rates, vaultsToCreate: infos.slice(0, 2).filter((i) => !i).length, tickArraysToCreate: infos.slice(2).filter((i) => !i).length };
}
const POOL_EXISTS_CLMM = "This pool already exists. Add liquidity to it instead — use Find a pool to open it.";
const guide = (reason: string) => new Error(`GUIDE: ${reason}`);

// ── Solana lane ──────────────────────────────────────────────────────────────
async function signSendSolana(chain: ChainConfig, ixs: TransactionInstruction[], feePayer: PublicKey): Promise<string> {
  if (!getActiveSolWallet()) throw new Error("Connect a Solana wallet to create a pool.");
  return signAndSendSolana({ solanaRpc: chain.solanaRpc, cluster: chain.solanaCluster, feePayer, ixs });
}

export async function createClmmPoolSolana(
  chain: ChainConfig, creator: string, p: CreateClmmParams, hooks: ClmmHooks = {},
): Promise<{ poolPda: string; signatures: string[] }> {
  const program = clmmProgram(chain);
  const owner = new PublicKey(creator);
  const { mint0, mint1 } = orderMints(new PublicKey(p.mintA), new PublicKey(p.mintB));
  const [poolPda, bump] = poolPdaFor(program, mint0, mint1, p.feePips);
  const vault0 = vaultAtaFor(poolPda, mint0), vault1 = vaultAtaFor(poolPda, mint1);
  const existing = await findExistingClmm(chain, p.mintA, p.mintB, p.feePips);
  const reprice = clmmCreateMode(existing, p.sqrtPrice) === "reprice"; // an empty pool at another price: SetPrice, not InitPool
  if (existing && !reprice) throw new Error(POOL_EXISTS_CLMM);
  const allStarts = tickArrayStartsForRange(p.tickLower, p.tickUpper, p.tickSpacing);
  const starts = reprice ? await missingStarts(chain, program, poolPda, allStarts) : allStarts;

  // The rent of the pool, its tick arrays and its vaults is real SOL (the chain's own rent of each account that will be created): check it before the first signature.
  const have = await solBalance(chain.solanaRpc, owner);
  if (have == null) throw guide(BALANCE_NOT_READ_TEXT);
  const costs = await readClmmCreateCosts(chain, p.mintA, p.mintB, p.feePips, starts);
  const costArgs = { rates: reprice ? { ...costs.rates, pool: 0n } : costs.rates, tickArrays: costs.tickArraysToCreate, vaultsToCreate: costs.vaultsToCreate };
  if (clmmSolCost(costArgs) > have) throw guide(clmmShortSolText(have, clmmRentEstimate(costArgs)));
  hooks.onPlan?.([reprice ? REPRICE_LABEL : "Create the pool and its vaults", ...starts.map((_, k) => (starts.length > 1 ? `Prepare the price range (${k + 1} of ${starts.length})` : "Prepare the price range"))]);
  const sigs: string[] = [];

  // Step 1: create the two vault ATAs + InitPool (one tx, creator signs + pays), or SetPrice on the existing empty pool.
  hooks.onStep?.(0);
  sigs.push(await signSendSolana(chain, reprice ? [buildSetPriceIx({ program, poolPda, sqrtPrice: p.sqrtPrice })] : [
    createAssociatedTokenAccountIdempotentInstruction(owner, vault0, poolPda, mint0, TOKEN_PROGRAM_ID),
    createAssociatedTokenAccountIdempotentInstruction(owner, vault1, poolPda, mint1, TOKEN_PROGRAM_ID),
    buildInitPoolIx({ program, poolPda, bump, mint0, mint1, vault0, vault1, payer: owner, feePips: p.feePips, tickSpacing: p.tickSpacing, sqrtPrice: p.sqrtPrice }),
  ], owner));
  hooks.onPoolCreated?.(poolPda.toBase58());

  // Step 2..: one InitTickArray per array the initial range spans.
  for (let k = 0; k < starts.length; k++) {
    hooks.onStep?.(1 + k);
    const [ta, taBump] = tickArrayPdaFor(program, poolPda, starts[k]);
    sigs.push(await signSendSolana(chain, [
      buildInitTickArrayIx({ program, poolPda, tickArrayPda: ta, bump: taBump, startIndex: starts[k], payer: owner }),
    ], owner));
  }
  return { poolPda: poolPda.toBase58(), signatures: sigs };
}

// ── EVM lane ─────────────────────────────────────────────────────────────────
async function sendEvm(chain: ChainConfig, eoa: string, to: string, data: string): Promise<string> {
  if (!window.ethereum) throw new Error("EVM wallet not available");
  const signer = await evmSigner(chain);
  const g = await resolveGas({ from: eoa, to, data }, chain.evmRpc);
  return sendAndConfirm(signer, { to, data, type: 2, value: 0n, ...g }, chain.evmRpc);
}
const cpiCall = (program: PublicKey, accounts: readonly (readonly [string, boolean, boolean])[], data: Buffer): CreateCall =>
  ({ to: CPI_PRECOMPILE, data: CPI_IFACE.encodeFunctionData("invoke", [b32(program), accounts, "0x" + data.toString("hex")]) });
const meta = (pk: PublicKey, s: boolean, w: boolean) => [b32(pk), s, w] as const;

export async function createClmmPoolEvm(
  chain: ChainConfig, eoa: string, p: CreateClmmParams, hooks: ClmmHooks = {},
): Promise<{ poolPda: string; txHashes: string[] }> {
  const program = clmmProgram(chain);
  const owner = evmPdaFor(eoa, chain.romeEvmProgramId); // external_auth PDA — InitPool payer, auto-signed by Rome
  const { mint0, mint1 } = orderMints(new PublicKey(p.mintA), new PublicKey(p.mintB));
  const [poolPda, bump] = poolPdaFor(program, mint0, mint1, p.feePips);
  const vault0 = vaultAtaFor(poolPda, mint0), vault1 = vaultAtaFor(poolPda, mint1);
  const conn = new Connection(chain.solanaRpc, "confirmed");
  const existing = await findExistingClmm(chain, p.mintA, p.mintB, p.feePips);
  const reprice = clmmCreateMode(existing, p.sqrtPrice) === "reprice"; // an empty pool at another price: SetPrice, not InitPool
  if (existing && !reprice) throw new Error(POOL_EXISTS_CLMM);
  const allStarts = tickArrayStartsForRange(p.tickLower, p.tickUpper, p.tickSpacing);
  const starts = reprice ? await missingStarts(chain, program, poolPda, allStarts) : allStarts;

  // The whole sequence as calls, so it is checked (and labelled) before the first prompt.
  // Bootstrap the cold PDA with lamports for ALL the CPI rent it will pay (pool + tick arrays);
  // the pool and each tick array cost the chain's own rent (read, not assumed), and the bootstrap costs about one gas per lamport.
  const sym0 = p.symbol0 ?? "first", sym1 = p.symbol1 ?? "second";
  const setup: (CreateCall & { label: string })[] = [];
  const rates = await readClmmRentRates(chain);
  const need = clmmEvmPdaNeed({ rates: reprice ? { ...rates, pool: 0n } : rates, tickArrays: starts.length, margin: BOOTSTRAP_MARGIN });
  const have = BigInt(await conn.getBalance(owner));
  if (have < need) {
    setup.push({ to: HELPER, data: HELPER_IFACE.encodeFunctionData("swap_gas_to_lamports", [need - have]), label: "Move some gas into your account to pay the rent of the pool and its price range" });
  }
  // Create the pool-PDA vault ATAs from the EVM lane (foreign raw-pubkey owner).
  for (const [mint, sym] of [[mint0, sym0], [mint1, sym1]] as const) {
    const vault = getAssociatedTokenAddressSync(mint, poolPda, true, TOKEN_PROGRAM_ID);
    if (!(await conn.getAccountInfo(vault))) {
      setup.push({ to: HELPER, data: HELPER_IFACE.encodeFunctionData("create_ata_for_key", [b32(poolPda), b32(mint)]), label: `Set up the pool's ${sym} vault` });
    }
  }
  // InitPool via CPI — payer = external_auth PDA, Rome auto-signs. Reuses the
  // pure builder's exact data encoding (buildInitPoolIx assembles the same ix for
  // the Solana lane); the CPI path just needs its `.data` + its own meta triples.
  const initPoolIx = reprice ? buildSetPriceIx({ program, poolPda, sqrtPrice: p.sqrtPrice }) : buildInitPoolIx({ program, poolPda, bump, mint0, mint1, vault0, vault1, payer: owner, feePips: p.feePips, tickSpacing: p.tickSpacing, sqrtPrice: p.sqrtPrice });
  const cpi: (CreateCall & { label: string })[] = [
    { ...cpiCall(program, initPoolIx.keys.map((k) => meta(k.pubkey, k.isSigner, k.isWritable)), reprice ? setPriceData(p.sqrtPrice) : initPoolData(bump, p.feePips, p.tickSpacing, p.sqrtPrice)), label: reprice ? REPRICE_LABEL : "Create the pool" },
  ];
  // InitTickArray(s) via CPI — same auto-signed PDA payer.
  starts.forEach((start, k) => {
    const [ta, taBump] = tickArrayPdaFor(program, poolPda, start);
    const taIx = buildInitTickArrayIx({ program, poolPda, tickArrayPda: ta, bump: taBump, startIndex: start, payer: owner });
    cpi.push({ ...cpiCall(program, taIx.keys.map((k2) => meta(k2.pubkey, k2.isSigner, k2.isWritable)), initTickArrayData(start, taBump)), label: starts.length > 1 ? `Prepare the price range (${k + 1} of ${starts.length})` : "Prepare the price range" });
  });

  // Before the FIRST prompt: the network fee of every step (a concentrated create takes no tokens).
  const pre = await precheckEvmCreate({ chain, eoa, setup, first: cpi[0], cpiSteps: cpi.length, inputs: [] });
  if (!pre.ok) throw guide(pre.reason);

  const all = [...setup, ...cpi];
  hooks.onPlan?.(all.map((c) => c.label), pre.feeText);
  const hashes: string[] = [];
  for (const [i, call] of all.entries()) {
    hooks.onStep?.(i);
    hashes.push(await sendEvm(chain, eoa, call.to, call.data));
    if (i < setup.length) hooks.onSetupLanded?.();
    else if (i === setup.length) hooks.onPoolCreated?.(poolPda.toBase58());
  }
  return { poolPda: poolPda.toBase58(), txHashes: hashes };
}


// ── A missing price-range account of an existing pool ───────────────────────
// A create that stopped after the pool exists leaves the pool without its price-range account(s). InitTickArray is permissionless and the
// payer funds it, so any wallet can make the missing one later: the pool page offers it before a position opens.
export interface PrepareTarget { program: string; pool: string }
const PREPARE_LABEL = "Prepare the price range";

/** Whether the price-range account starting at `start` exists on the chain. */
export async function clmmRangeExists(chain: ChainConfig, t: PrepareTarget, start: number): Promise<boolean> {
  const [ta] = tickArrayPdaFor(new PublicKey(t.program), new PublicKey(t.pool), start);
  return !!(await new Connection(chain.solanaRpc, "confirmed").getAccountInfo(ta));
}

/** EVM lane: making the account moves gas in first only when the wallet's Rome account (`have`, lamports) holds less than the rent plus the margin. */
export function clmmRangeTopUpDue(rates: ClmmRentRates, have: bigint): boolean {
  return have < rates.tickArray + BOOTSTRAP_MARGIN;
}

/** Solana lane: make the price-range account starting at `start`, the wallet paying its rent. `tickArray` is its address; `signature` is "" when it was already there. */
export async function prepareClmmRangeSolana(chain: ChainConfig, creator: string, t: PrepareTarget, start: number): Promise<{ tickArray: string; signature: string }> {
  const program = new PublicKey(t.program), poolPda = new PublicKey(t.pool), owner = new PublicKey(creator);
  const [ta, taBump] = tickArrayPdaFor(program, poolPda, start);
  if (await new Connection(chain.solanaRpc, "confirmed").getAccountInfo(ta)) return { tickArray: ta.toBase58(), signature: "" };
  const have = await solBalance(chain.solanaRpc, owner);
  if (have == null) throw guide(BALANCE_NOT_READ_TEXT);
  const rates = await readClmmRentRates(chain);
  if (clmmPrepareSolCost({ rates }) > have) {
    const t2 = clmmPrepareText(clmmPrepareEstimate({ rates }), have);
    throw guide(`Not enough SOL. ${t2.rent} ${t2.network}.`);
  }
  const signature = await signSendSolana(chain, [buildInitTickArrayIx({ program, poolPda, tickArrayPda: ta, bump: taBump, startIndex: start, payer: owner })], owner);
  return { tickArray: ta.toBase58(), signature };
}

/** EVM lane: the same account made through the CPI precompile, the wallet's external_auth PDA paying; its rent is moved in from gas first when the PDA holds less than the rent plus the margin. */
export async function prepareClmmRangeEvm(chain: ChainConfig, eoa: string, t: PrepareTarget, start: number): Promise<{ tickArray: string; txHashes: string[] }> {
  const program = new PublicKey(t.program), poolPda = new PublicKey(t.pool);
  const owner = evmPdaFor(eoa, chain.romeEvmProgramId);
  const [ta, taBump] = tickArrayPdaFor(program, poolPda, start);
  const conn = new Connection(chain.solanaRpc, "confirmed");
  if (await conn.getAccountInfo(ta)) return { tickArray: ta.toBase58(), txHashes: [] };
  const rates = await readClmmRentRates(chain);
  const need = rates.tickArray + BOOTSTRAP_MARGIN;
  const have = BigInt(await conn.getBalance(owner));
  const setup: (CreateCall & { label: string })[] = [];
  if (clmmRangeTopUpDue(rates, have)) setup.push({ to: HELPER, data: HELPER_IFACE.encodeFunctionData("swap_gas_to_lamports", [need - have]), label: "Move some gas into your account to pay the rent of the price range" });
  const ix = buildInitTickArrayIx({ program, poolPda, tickArrayPda: ta, bump: taBump, startIndex: start, payer: owner });
  const step = { ...cpiCall(program, ix.keys.map((k) => meta(k.pubkey, k.isSigner, k.isWritable)), initTickArrayData(start, taBump)), label: PREPARE_LABEL };
  const pre = await precheckEvmCreate({ chain, eoa, setup, first: step, cpiSteps: 1, inputs: [] });
  if (!pre.ok) throw guide(pre.reason);
  const hashes: string[] = [];
  for (const call of [...setup, step]) hashes.push(await sendEvm(chain, eoa, call.to, call.data));
  return { tickArray: ta.toBase58(), txHashes: hashes };
}
