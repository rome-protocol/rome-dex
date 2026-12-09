"use client";

// liqPrecheck.ts — the EVM lane's check before the FIRST wallet prompt of an add or a remove of liquidity.
// The lane can send setup transactions first (up to 3 create_ata for an add, 2 for a remove) and then the deposit / withdrawal.
// This reads what the whole sequence needs and what the wallet has, and returns a plain reason when it cannot
// be paid for, so nothing is sent: the inputs the main transaction may take (an add: token A >= maxA and token B >= maxB;
// a remove: LP >= the amount) and the network fee of every transaction. The decision is pure and tested: swapCheck.mjs.
// Same shape as swapPrecheck.ts. A failed gas estimate throws (GasEstimateError): nothing has been sent, and toTxStatus words it.

import { PublicKey } from "@solana/web3.js";
import { ataFor, evmPdaFor, evmDepositCalldata, evmWithdrawCalldata, poolForTier, CPI_PRECOMPILE, type Pool } from "./walletActions";
import { directSetupCalls } from "./directPath";
import { readLpHolding } from "./lpHoldingRead";
import { ataBalance, evmGasBalance } from "./balances";
import { resolveGas } from "./gas";
import { checkEvmSequence, sequenceSteps, mainStepGasBound, BALANCE_NOT_READ_TEXT } from "./swapCheck.mjs";
import type { PrecheckResult } from "./swapPrecheck";
import type { ChainConfig } from "./chains/types";

export interface LiqPrecheckParams {
  chain: ChainConfig; eoa: string; op: "add" | "remove";
  tier?: string; pairId?: string;
  /** The pinned pool of an open pool; without it the pool is looked up by (pair, tier). */
  pool?: Pool;
  /** LP amount of the deposit / withdrawal. */
  lp: bigint;
  /** add: maxA, maxB. remove: minA, minB. */
  a: bigint; b: bigint;
  /** remove over two LP accounts: the withdrawals that will be sent (lib/lpHolding.mjs splitWithdrawal); each one is estimated and paid for. */
  slices?: { source: string; lp: bigint; minA: bigint; minB: bigint }[];
  priorityFeeGwei?: number;
  symbolA: string; decimalsA: number; symbolB: string; decimalsB: number; lpDecimals: number;
}

export async function precheckEvmLiquidity(p: LiqPrecheckParams): Promise<PrecheckResult> {
  const { chain, eoa, op } = p;
  const action = op === "add" ? "deposit" : "withdrawal";
  const pool = p.pool ?? poolForTier(chain, p.tier, p.pairId);
  const pda = evmPdaFor(eoa, chain.romeEvmProgramId);
  const [ataA, ataB] = await Promise.all([ataFor(pda, pool.mintA), ataFor(pda, pool.mintB)]);
  const read = (a: PublicKey) => ataBalance(chain.solanaRpc, a);

  // A remove counts the LP by the one balance rule (the LP ATA + the creation account the wallet owns), the same figure the panel shows.
  const [balA, balB, balLp, gasBalance] = await Promise.all([
    op === "add" ? read(ataA) : Promise.resolve(0n), op === "add" ? read(ataB) : Promise.resolve(0n),
    op === "remove" ? readLpHolding(chain.solanaRpc, pda, pool).then((h) => h?.total ?? null).catch(() => null) : Promise.resolve(0n), evmGasBalance(chain.evmRpc, eoa),
  ]);
  const chainGas = { symbol: chain.nativeCurrency.symbol, decimals: chain.nativeCurrency.decimals, balance: gasBalance };
  const inputs = op === "add"
    ? [{ symbol: p.symbolA, decimals: p.decimalsA, balance: balA, spend: p.a }, { symbol: p.symbolB, decimals: p.decimalsB, balance: balB, spend: p.b }]
    : [{ symbol: "LP", decimals: p.lpDecimals, balance: balLp, spend: p.lp }];

  // An unreadable balance or a shortfall of a token is decided before any fee read.
  if (inputs.some((i) => i.balance == null) || gasBalance == null) return { ok: false, reason: BALANCE_NOT_READ_TEXT };
  const early = checkEvmSequence({ inputs, gas: { ...chainGas, steps: [] }, action });
  if (!early.ok) return { ok: false, reason: early.reason };

  // The setup steps the flow will send, from the same reads the flow itself makes.
  const setup = await directSetupCalls(chain, eoa, op, "AtoB", p.tier, p.pairId, undefined, p.pool);

  // A remove over two LP accounts sends two withdrawals (one invoke per EVM transaction): each is estimated, and each is paid for.
  const withdrawals = p.slices && p.slices.length > 0 ? p.slices : [{ source: undefined, lp: p.lp, minA: p.a, minB: p.b }];
  const mains = op === "add"
    ? [{ to: CPI_PRECOMPILE, data: await evmDepositCalldata({ chain, eoa, pool: p.pool, tier: p.tier, pairId: p.pairId, lp: p.lp, maxA: p.a, maxB: p.b }) }]
    : await Promise.all(withdrawals.map(async (w) => ({ to: CPI_PRECOMPILE, data: await evmWithdrawCalldata({ chain, eoa, pool: p.pool, tier: p.tier, pairId: p.pairId, lp: w.lp, minA: w.minA, minB: w.minB, source: w.source }) })));

  // Setup steps can be estimated now. The main steps can too, unless a setup step creates what they need;
  // then each takes the fixed bound of this operation (swapCheck.mjs).
  const estimated = await Promise.all(
    [...setup, ...(setup.length === 0 ? mains : [])].map((c) => resolveGas({ from: eoa, to: c.to, data: c.data, priorityFeeGwei: p.priorityFeeGwei }, chain.evmRpc)),
  );
  const asStep = (g: { gasLimit: bigint; maxFeePerGas: bigint }) => ({ gasLimit: g.gasLimit, maxFeePerGas: g.maxFeePerGas });
  const steps = setup.length === 0
    ? estimated.map(asStep)
    : [...sequenceSteps({ setup: estimated.map(asStep), main: null, bound: mainStepGasBound(action) }), ...mains.slice(1).map(() => ({ gasLimit: mainStepGasBound(action), maxFeePerGas: estimated[0].maxFeePerGas }))];

  const r = checkEvmSequence({ inputs, gas: { ...chainGas, steps }, action });
  return r.ok ? { ok: true } : { ok: false, reason: r.reason };
}
