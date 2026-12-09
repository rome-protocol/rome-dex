"use client";

// clmmBalances.ts — what a wallet can put into a range (CLMM) deposit, per token. Reads only.
//   EVM lane    : the token accounts of the wallet's Rome PDA.
//   Solana lane : the wallet's own token accounts; for SOL, plain SOL + the wSOL account minus what the open
//                 transaction itself costs (rent for each token account and the position account it creates, and fees),
//                 because openPosition wraps plain SOL in the same transaction.
// A failed read is null, never 0.

import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { ataBalance, solBalance } from "./balances";
import { isNativeMint } from "./solPrep";
import { spendableSol } from "./spendable.mjs";
import { accountsToCreate } from "./swapBalances";
import type { ClmmConfigFlat } from "./clmm";
import type { ChainConfig } from "./chains/types";

export async function readClmmBalances(chain: ChainConfig, cfg: ClmmConfigFlat, owner: PublicKey, lane: "evm" | "sol"): Promise<{ b0: bigint | null; b1: bigint | null }> {
  const m0 = new PublicKey(cfg.mint0), m1 = new PublicKey(cfg.mint1);
  const ata0 = getAssociatedTokenAddressSync(m0, owner, true, TOKEN_PROGRAM_ID);
  const ata1 = getAssociatedTokenAddressSync(m1, owner, true, TOKEN_PROGRAM_ID);
  const [r0, r1] = await Promise.all([ataBalance(chain.solanaRpc, ata0), ataBalance(chain.solanaRpc, ata1)]);
  if (lane !== "sol" || (!isNativeMint(m0) && !isNativeMint(m1))) return { b0: r0, b1: r1 };
  const [plain, create] = await Promise.all([solBalance(chain.solanaRpc, owner), accountsToCreate(chain, [ata0, ata1])]);
  const sol = (wsolRaw: bigint | null) => spendableSol({ plainLamports: plain, wsolRaw, accountsToCreate: create + 1 });
  return { b0: isNativeMint(m0) ? sol(r0) : r0, b1: isNativeMint(m1) ? sol(r1) : r1 };
}
