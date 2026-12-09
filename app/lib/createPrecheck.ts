"use client";

// createPrecheck.ts — the reads behind the create-pool forms: what the wallet can put into a pool, and the EVM
// lane's check BEFORE THE FIRST wallet prompt. The EVM create is several transactions in a row (move gas for rent,
// set up the vaults, create; a concentrated pool adds one per tick array); a shortfall found at the last one costs
// the person the earlier ones. This reads what the whole sequence needs and what the wallet has, and returns a plain
// reason when it cannot be paid for. The decisions are pure and tested: createCheck.mjs, swapCheck.mjs.
// Reads only; a failed read is null, never 0.

import { Connection, PublicKey } from "@solana/web3.js";
import { ataFor, evmPdaFor } from "./walletActions";
import { ataBalance, evmGasBalance, solBalance } from "./balances";
import { isNativeMint } from "./solPrep";
import { accountsToCreate } from "./swapBalances";
import { resolveGas } from "./gas";
import { BALANCE_NOT_READ_TEXT } from "./swapCheck.mjs";
import { createSequenceSteps, createSolSpendable, checkCreateSequence, simpleRentShortfall, feeLineText } from "./createCheck.mjs";
import { createConfigFromAccount, createFeeDue } from "./protocolConfig.mjs";
import { configPdaFor } from "./createPool";
import type { ChainConfig } from "./chains/types";

export interface CreateBalances {
  /** What the wallet can put in as the seed of token A / B (plain SOL + wSOL net of the reserve on the Solana lane). */
  spendA: bigint | null;
  spendB: bigint | null;
  /** Solana lane: plain SOL cannot cover the rent of the new pool's accounts (wSOL cannot pay rent). null otherwise. */
  rentShort: { have: bigint; need: bigint } | null;
  /** The pool creation fee this wallet owes (0 when the fee is 0 or the wallet is the admin); null when the config could not be read. */
  feeDue: bigint | null;
}
export const UNREAD: CreateBalances = { spendA: null, spendB: null, rentShort: null, feeDue: null };

/** What the create forms read from the protocol config: the pool creation fee and who is exempt. */
export interface CreateConfig { feeLamports: bigint; admin: Uint8Array | null }

/** The config PDA, read once on the chain's Solana RPC. null when the read failed (never read as "no fee"); an absent or
 *  uninitialized config reads as no fee (the program refuses the create itself then). */
export async function readCreateConfig(chain: ChainConfig): Promise<CreateConfig | null> {
  try {
    const program = new PublicKey(chain.dex.dexProgram);
    const [config] = configPdaFor(program);
    const info = await new Connection(chain.solanaRpc, "confirmed").getAccountInfo(config);
    return createConfigFromAccount(info ? { owner: info.owner.toBytes(), data: new Uint8Array(info.data) } : null, program.toBytes());
  } catch {
    return null;
  }
}

/** The creation fee this payer owes, from a config read; null when the config is unread. */
// The EVM lane tops its PDA up with this fee plus the bootstrap in one padded call, which gasEstimate.mjs MAX_PADDED_GAS_LIMIT bounds (about 9.97 SOL):
// keep that ceiling above the off-chain cap on the creation fee (5 SOL) if the cap is ever raised.
export const feeDueFor = (cfg: CreateConfig | null, payer: PublicKey): bigint | null =>
  cfg ? createFeeDue({ feeLamports: cfg.feeLamports, payer: payer.toBytes(), admin: cfg.admin }) : null;
/** The account that pays the creation fee: the Solana wallet itself, or the EVM wallet's Rome PDA; null when it cannot be derived. */
export function createPayerFor(p: { chain: ChainConfig; lane: "evm" | "solana"; evm?: string | null; solana?: string | null }): PublicKey | null {
  try {
    return p.lane === "evm" ? evmPdaFor(p.evm!, p.chain.romeEvmProgramId) : new PublicKey(p.solana!);
  } catch {
    return null;
  }
}

/** The wallet's balances of the two seed tokens, for whichever wallet is connected.
 *  EVM lane: the token accounts of the wallet's Rome PDA (where the create spends from).
 *  Solana lane: the wallet's own token accounts; SOL is plain SOL + the wSOL account minus what the one create transaction
 *  itself costs (it wraps plain SOL, so plain SOL counts). */
export async function readCreateBalances(p: {
  chain: ChainConfig; lane: "evm" | "solana"; evm?: string | null; solana?: string | null; mintA: string; mintB: string;
}): Promise<CreateBalances> {
  const { chain, lane } = p;
  let owner: PublicKey, mintA: PublicKey, mintB: PublicKey;
  try {
    owner = lane === "evm" ? evmPdaFor(p.evm!, chain.romeEvmProgramId) : new PublicKey(p.solana!);
    mintA = new PublicKey(p.mintA); mintB = new PublicKey(p.mintB);
  } catch {
    return UNREAD;
  }
  const [ataA, ataB] = await Promise.all([ataFor(owner, mintA), ataFor(owner, mintB)]);
  const read = (a: PublicKey) => ataBalance(chain.solanaRpc, a).catch(() => null);
  const [balA, balB, cfg] = await Promise.all([read(ataA), read(ataB), readCreateConfig(chain)]);
  const feeDue = feeDueFor(cfg, owner);
  if (lane === "evm") return { spendA: balA, spendB: balB, rentShort: null, feeDue };
  const feeLamports = feeDue ?? 0n;
  const aNative = isNativeMint(mintA), bNative = isNativeMint(mintB);
  if (!aNative && !bNative) {
    // No SOL side: the one transaction still pays the rent of the pool's accounts, in plain SOL.
    const plain = await solBalance(chain.solanaRpc, owner);
    return { spendA: balA, spendB: balB, rentShort: simpleRentShortfall(plain, 0, feeLamports), feeDue };
  }
  const nativeAta = aNative ? ataA : ataB;
  const [plain, missing] = await Promise.all([solBalance(chain.solanaRpc, owner), accountsToCreate(chain, [nativeAta])]);
  // A new pool: both vault accounts are created in the same transaction, and the wSOL account when it is missing.
  const sol = (wsolRaw: bigint | null) => createSolSpendable({ plainLamports: plain, wsolRaw, vaultsToCreate: 2, sourcesToCreate: missing, feeLamports });
  return { spendA: aNative ? sol(balA) : balA, spendB: bNative ? sol(balB) : balB, rentShort: simpleRentShortfall(plain, missing, feeLamports), feeDue };
}

/** `topUp`: the gas-to-lamports top-up (its gas limit is estimate + a pad, see gasEstimate.mjs). */
export interface CreateCall { to: string; data: string; topUp?: boolean }
/** The check's answer: ok with the one line that tells the person what the whole sequence's network fees come to. */
export type CreatePrecheck = { ok: true; feeText: string } | { ok: false; reason: string };

/**
 * The EVM lane's check before the first prompt of a create.
 *   setup:    the transactions that run first (account bootstrap, vault accounts); each is estimated now.
 *   first:    the first CPI call (CreatePool / InitPool), estimated only when there is no setup.
 *   cpiSteps: how many CPI steps follow the setup (a simple pool 1; a concentrated pool 1 + its tick arrays).
 *   inputs:   the tokens the create takes (a simple pool's two seeds; a concentrated pool takes none).
 * A failed gas estimate throws (GasEstimateError): nothing has been sent, and toTxStatus words it.
 */
export async function precheckEvmCreate(p: {
  chain: ChainConfig; eoa: string; setup: CreateCall[]; first: CreateCall; cpiSteps: number;
  inputs: { symbol: string; decimals: number; mint: string; spend: bigint }[];
  /** The creation fee due, named in the fee line ("including the 1 SOL creation fee"). */
  feeLamports?: bigint;
}): Promise<CreatePrecheck> {
  const { chain, eoa } = p;
  const pda = evmPdaFor(eoa, chain.romeEvmProgramId);
  const [balances, gasBalance] = await Promise.all([
    Promise.all(p.inputs.map(async (i) => ataBalance(chain.solanaRpc, await ataFor(pda, new PublicKey(i.mint))))),
    evmGasBalance(chain.evmRpc, eoa),
  ]);
  const inputs = p.inputs.map((i, k) => ({ symbol: i.symbol, decimals: i.decimals, balance: balances[k], spend: i.spend }));
  const chainGas = { symbol: chain.nativeCurrency.symbol, decimals: chain.nativeCurrency.decimals, balance: gasBalance };
  if (inputs.some((i) => i.balance == null) || gasBalance == null) return { ok: false, reason: BALANCE_NOT_READ_TEXT };
  // A token shortfall is decided before any fee read.
  const early = checkCreateSequence({ inputs, gas: { ...chainGas, steps: [] } });
  if (!early.ok) return { ok: false, reason: early.reason };

  const toEstimate = p.setup.length === 0 ? [p.first] : p.setup;
  const estimated = await Promise.all(toEstimate.map((c) => resolveGas({ from: eoa, to: c.to, data: c.data, topUp: c.topUp }, chain.evmRpc)));
  const asStep = (g: { gasLimit: bigint; maxFeePerGas: bigint }) => ({ gasLimit: g.gasLimit, maxFeePerGas: g.maxFeePerGas });
  const steps = p.setup.length === 0
    ? createSequenceSteps({ setup: [], main: asStep(estimated[0]), cpiSteps: p.cpiSteps })
    : createSequenceSteps({ setup: estimated.map(asStep), cpiSteps: p.cpiSteps });
  const r = checkCreateSequence({ inputs, gas: { ...chainGas, steps } });
  return r.ok ? { ok: true, feeText: feeLineText({ steps, symbol: chainGas.symbol, decimals: chainGas.decimals, feeLamports: p.feeLamports }) } : { ok: false, reason: r.reason };
}
