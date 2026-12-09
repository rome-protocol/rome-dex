"use client";

// orderBalances.ts — what a wallet can put into a Limit or DCA order, for the balance line and Max on the order form.
// Reads only; the arithmetic is spendable.mjs and orderView.mjs.
//   EVM lane    : the token account of the wallet's Rome PDA (where the order spends from).
//   Solana lane : the wallet's own token account; selling SOL, plain SOL + the wSOL account minus what the order
//                 transaction itself costs (placeOrder wraps plain SOL and makes the output account in the same transaction), as the swap does.
// null = the read FAILED, never shown as 0.

import { PublicKey } from "@solana/web3.js";
import { ataFor, evmPdaFor, type Pair } from "./walletActions";
import { ataBalance, solBalance } from "./balances";
import { accountsToCreate } from "./swapBalances";
import { isNativeMint } from "./solPrep";
import { spendableSol } from "./spendable.mjs";
import { orderAccountsToCreate } from "./orderView.mjs";
import type { ChainConfig } from "./chains/types";

export async function readOrderBalance(p: {
  chain: ChainConfig; lane: "evm" | "solana"; evm?: string | null; solana?: string | null; pair: Pair; dir: "AtoB" | "BtoA";
}): Promise<bigint | null> {
  const { chain, lane, pair, dir } = p;
  const mint = dir === "AtoB" ? pair.mintA : pair.mintB;
  let owner: PublicKey;
  try {
    owner = lane === "evm" ? evmPdaFor(p.evm!, chain.romeEvmProgramId) : new PublicKey(p.solana!);
  } catch {
    return null;
  }
  const ata = await ataFor(owner, mint);
  const token = await ataBalance(chain.solanaRpc, ata).catch(() => null);
  if (lane === "evm" || !isNativeMint(mint)) return token;
  const plain = await solBalance(chain.solanaRpc, owner);
  const dstMint = dir === "AtoB" ? pair.mintB : pair.mintA;
  const [missing, dstMissing] = await Promise.all([accountsToCreate(chain, [ata]), accountsToCreate(chain, [await ataFor(owner, dstMint)])]);
  return spendableSol({ plainLamports: plain, wsolRaw: token, accountsToCreate: orderAccountsToCreate({ sellingSol: true, wsolMissing: missing > 0, dstMissing: dstMissing > 0 }) });
}
