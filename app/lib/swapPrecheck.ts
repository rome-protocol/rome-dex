"use client";

// swapPrecheck.ts — the EVM lane's check before the FIRST wallet prompt of a swap.
// The lane can send setup transactions (create_ata for a missing token account) and then the swap. This reads what the whole
// sequence needs and what the wallet has, and returns a plain reason when it cannot
// be paid for, so nothing is sent. The decision is pure and tested: swapCheck.mjs.
// A failed gas estimate throws (GasEstimateError): nothing has been sent, and
// toTxStatus words it.

import { PublicKey } from "@solana/web3.js";
import { ataFor, evmPdaFor, evmSwapCalldata, poolForTier, CPI_PRECOMPILE } from "./walletActions";
import { directSetupCalls } from "./directPath";
import { ataBalance, evmGasBalance } from "./balances";
import { resolveGas } from "./gas";
import { checkEvmSequence, sequenceSteps, mainStepGasBound, BALANCE_NOT_READ_TEXT } from "./swapCheck.mjs";
import type { ChainConfig } from "./chains/types";

export interface EvmPrecheckParams {
  chain: ChainConfig; eoa: string; dir: "AtoB" | "BtoA"; mode: "exactIn" | "exactOut";
  tier?: string; pairId?: string;
  /** The pool the person reviewed (base58 swapState): a lookup that finds another pool refuses. */
  expectSwapState?: string;
  amountIn?: bigint; minOut?: bigint; amountOut?: bigint; maxIn?: bigint;
  priorityFeeGwei?: number;
  inputSymbol: string; inputDecimals: number;
}
export type PrecheckResult = { ok: true } | { ok: false; reason: string };

export async function precheckEvmSwap(p: EvmPrecheckParams): Promise<PrecheckResult> {
  const { chain, eoa } = p;
  const pool = poolForTier(chain, p.tier, p.pairId, undefined, p.expectSwapState);
  const srcMint = p.dir === "AtoB" ? pool.mintA : pool.mintB;
  const srcAta = await ataFor(evmPdaFor(eoa, chain.romeEvmProgramId), new PublicKey(srcMint));
  return precheckEvmCalls({
    chain, eoa, srcAta, spend: p.mode === "exactIn" ? p.amountIn! : p.maxIn!, priorityFeeGwei: p.priorityFeeGwei,
    inputSymbol: p.inputSymbol, inputDecimals: p.inputDecimals,
    // The setup steps the flow will send, from the same reads the flow itself makes.
    setup: () => directSetupCalls(chain, eoa, "swap", p.dir, p.tier, p.pairId, p.expectSwapState),
    main: async () => ({ to: CPI_PRECOMPILE, data: await evmSwapCalldata({ chain, eoa, dir: p.dir, mode: p.mode, tier: p.tier, pairId: p.pairId, expectSwapState: p.expectSwapState, amountIn: p.amountIn, minOut: p.minOut, amountOut: p.amountOut, maxIn: p.maxIn }) }),
  });
}

export interface EvmCallsCheck {
  chain: ChainConfig; eoa: string; srcAta: PublicKey; spend: bigint; priorityFeeGwei?: number;
  inputSymbol: string; inputDecimals: number;
  /** The setup calls the flow will send (one create_ata per missing account) and the main call; read only once the balances pass. */
  setup: () => Promise<{ to: string; data: string }[]>;
  main: () => Promise<{ to: string; data: string }>;
}

/** The check itself, for a flow that already knows its pool: the swap card's lookup above, and the inline trade of one pool (lib/myPoolTrade.ts). */
export async function precheckEvmCalls(p: EvmCallsCheck): Promise<PrecheckResult> {
  const { chain, eoa, spend } = p;
  const [balance, gasBalance] = await Promise.all([
    ataBalance(chain.solanaRpc, p.srcAta), evmGasBalance(chain.evmRpc, eoa),
  ]);
  const chainGas = { symbol: chain.nativeCurrency.symbol, decimals: chain.nativeCurrency.decimals, balance: gasBalance };
  const inputs = [{ symbol: p.inputSymbol, decimals: p.inputDecimals, balance, spend }];

  // An unreadable balance or a shortfall of the token is decided before any fee read.
  if (balance == null || gasBalance == null) return { ok: false, reason: BALANCE_NOT_READ_TEXT };
  const early = checkEvmSequence({ inputs, gas: { ...chainGas, steps: [] } });
  if (!early.ok) return { ok: false, reason: early.reason };

  const setup = await p.setup();
  const main = await p.main();

  // Setup steps can be estimated now. The main step can too, unless a setup step creates what it needs;
  // then it takes the fixed bound of this chain's swap path (swapCheck.mjs).
  const estimated = await Promise.all(
    [...setup, ...(setup.length === 0 ? [main] : [])].map((c) => resolveGas({ from: eoa, to: c.to, data: c.data, priorityFeeGwei: p.priorityFeeGwei }, chain.evmRpc)),
  );
  const asStep = (g: { gasLimit: bigint; maxFeePerGas: bigint }) => ({ gasLimit: g.gasLimit, maxFeePerGas: g.maxFeePerGas });
  const steps = setup.length === 0
    ? sequenceSteps({ setup: [], main: asStep(estimated[0]), bound: 0n })
    : sequenceSteps({ setup: estimated.map(asStep), main: null, bound: mainStepGasBound() });

  const r = checkEvmSequence({ inputs, gas: { ...chainGas, steps } });
  return r.ok ? { ok: true } : { ok: false, reason: r.reason };
}
