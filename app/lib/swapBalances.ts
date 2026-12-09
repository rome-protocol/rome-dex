"use client";

// swapBalances.ts — what the swap screen shows as the balances of the two tokens,
// for whichever wallet is connected. Reads only; the arithmetic is in spendable.mjs.
//   EVM lane    : the token account of the wallet's Rome PDA (where the swap spends from and pays to).
//   Solana lane : the wallet's own token account; for SOL (the native mint) the input side is
//                 plain SOL + the wSOL account minus what the swap transaction itself costs
//                 (rent for the accounts it creates, fees), because solanaSwap wraps plain SOL.
// A failed read is null, never 0.

import { Connection, PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { ataFor, evmPdaFor, type Pair } from "./walletActions";
import { ataBalance, solBalance } from "./balances";
import { isNativeMint } from "./solPrep";
import { isTokenAccount } from "./directPlan.mjs";
import { spendableSol, totalSol } from "./spendable.mjs";
import type { ChainConfig } from "./chains/types";

export interface SwapBalances {
  /** What the wallet can put into this swap: the token balance, for SOL on the Solana lane net of the reserve. */
  spendable: bigint | null;
  /** The output token's balance, so the person sees what they hold before and after. */
  output: bigint | null;
}

/** How many token accounts the Solana-lane swap transaction would create (it creates the output account, and
 *  the wSOL account when SOL is the input). A failed read counts every one as missing: the safe side. */
export async function accountsToCreate(chain: ChainConfig, atas: PublicKey[]): Promise<number> {
  try {
    const infos = await new Connection(chain.solanaRpc, "confirmed").getMultipleAccountsInfo(atas);
    return atas.filter((_, i) => !isTokenAccount(infos[i], TOKEN_PROGRAM_ID)).length;
  } catch {
    return atas.length;
  }
}

export async function readSwapBalances(p: {
  chain: ChainConfig; lane: "evm" | "solana"; evm?: string | null; solana?: string | null;
  pair: Pair; dir: "AtoB" | "BtoA";
}): Promise<SwapBalances> {
  const { chain, lane, pair, dir } = p;
  const inMint = dir === "AtoB" ? pair.mintA : pair.mintB;
  const outMint = dir === "AtoB" ? pair.mintB : pair.mintA;
  let owner: PublicKey;
  try {
    owner = lane === "evm" ? evmPdaFor(p.evm!, chain.romeEvmProgramId) : new PublicKey(p.solana!);
  } catch {
    return { spendable: null, output: null };
  }
  const [inAta, outAta] = await Promise.all([ataFor(owner, inMint), ataFor(owner, outMint)]);
  const rawIn = ataBalance(chain.solanaRpc, inAta).catch(() => null);
  const rawOut = ataBalance(chain.solanaRpc, outAta).catch(() => null);

  if (lane === "evm") {
    const [spendable, output] = await Promise.all([rawIn, rawOut]);
    return { spendable, output };
  }

  const inNative = isNativeMint(inMint), outNative = isNativeMint(outMint);
  if (!inNative && !outNative) {
    const [spendable, output] = await Promise.all([rawIn, rawOut]);
    return { spendable, output };
  }
  const plain = await solBalance(chain.solanaRpc, owner);
  const [inBal, outBal] = await Promise.all([rawIn, rawOut]);
  if (inNative) {
    const create = await accountsToCreate(chain, [inAta, outAta]);
    return { spendable: spendableSol({ plainLamports: plain, wsolRaw: inBal, accountsToCreate: create }), output: outBal };
  }
  return { spendable: inBal, output: totalSol({ plainLamports: plain, wsolRaw: outBal }) };
}
