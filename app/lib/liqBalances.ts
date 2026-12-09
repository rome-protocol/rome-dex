"use client";

// liqBalances.ts — what the liquidity screen shows as the wallet's balances of the pool's two tokens
// and of the LP token, for whichever wallet is connected. Reads only; the arithmetic is in
// spendable.mjs and liqCheck.mjs.
//   EVM lane    : the token accounts of the wallet's Rome PDA (where the deposit spends from, and the
//                 withdrawal pays to).
//   Solana lane : the wallet's own token accounts; for SOL (the native mint) what a deposit can put in is
//                 plain SOL + the wSOL account minus what the deposit transaction itself costs: rent for
//                 each token account it creates (LP, A, B; the wSOL account is one of A and B) and fees,
//                 because solanaDeposit wraps plain SOL.
// A failed read is null, never 0.

import { PublicKey } from "@solana/web3.js";
import { ataFor, evmPdaFor, poolForTier, type Pool } from "./walletActions";
import { ataBalance, solBalance } from "./balances";
import { readLpHolding, type LpHolding } from "./lpHoldingRead";
import { isNativeMint } from "./solPrep";
import { spendableSol } from "./spendable.mjs";
import { accountsToCreate } from "./swapBalances";
import type { ChainConfig } from "./chains/types";

export interface LiqBalances {
  /** What the wallet can put into a deposit of token A / token B (for SOL on the Solana lane net of the reserve). */
  spendA: bigint | null;
  spendB: bigint | null;
  /** LP the wallet can withdraw: its LP ATA + the pool's creation account when the wallet owns it (lib/lpHolding.mjs). */
  lp: bigint | null;
  /** The two accounts behind `lp`, for splitting a withdrawal over them. */
  holding: LpHolding | null;
}

export const UNREAD: LiqBalances = { spendA: null, spendB: null, lp: null, holding: null };

export async function readLiqBalances(p: {
  chain: ChainConfig; lane: "evm" | "solana"; evm?: string | null; solana?: string | null;
  tier?: string; pairId?: string;
  /** The pinned pool of an open pool; without it the pool is looked up by (pair, tier). */
  pool?: Pool;
}): Promise<LiqBalances> {
  const { chain, lane } = p;
  const pool = p.pool ?? poolForTier(chain, p.tier, p.pairId);
  let owner: PublicKey;
  try {
    owner = lane === "evm" ? evmPdaFor(p.evm!, chain.romeEvmProgramId) : new PublicKey(p.solana!);
  } catch {
    return UNREAD;
  }
  const [ataA, ataB, ataLp] = await Promise.all([ataFor(owner, pool.mintA), ataFor(owner, pool.mintB), ataFor(owner, pool.poolMint)]);
  const read = (a: PublicKey) => ataBalance(chain.solanaRpc, a).catch(() => null);
  const [balA, balB, holding] = await Promise.all([read(ataA), read(ataB), readLpHolding(chain.solanaRpc, owner, pool).catch(() => null)]);
  const lp = holding?.total ?? null;
  if (lane === "evm") return { spendA: balA, spendB: balB, lp, holding };

  const aNative = isNativeMint(pool.mintA), bNative = isNativeMint(pool.mintB);
  if (!aNative && !bNative) return { spendA: balA, spendB: balB, lp, holding };
  const [plain, create] = await Promise.all([solBalance(chain.solanaRpc, owner), accountsToCreate(chain, [ataLp, ataA, ataB])]);
  const sol = (wsolRaw: bigint | null) => spendableSol({ plainLamports: plain, wsolRaw, accountsToCreate: create });
  return { spendA: aNative ? sol(balA) : balA, spendB: bNative ? sol(balB) : balB, lp, holding };
}
