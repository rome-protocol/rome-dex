"use client";

// lpHoldingRead.ts: the reads of the one LP balance rule (lib/lpHolding.mjs): the wallet's LP ATA and the pool's creation account [cp_dest, pool], for a
// configured or an open simple pool, on either lane (`owner` is the Solana wallet, or the EVM user's external_auth PDA). A failed read is null, never a smaller balance.

import { Connection, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { lpHolding } from "./lpHolding.mjs";
import { seedLpAddress } from "./poolPda.mjs";

export interface LpHolding { ata: bigint; seed: bigint; total: bigint; ataAddress: string; seedAddress: string }

/** What of a pool the rule needs: its program, its address and its LP mint. */
export interface LpPool { program: PublicKey; swapState: PublicKey; poolMint: PublicKey }

/** One account as lpHolding reads it: the owner program and the data. */
const asInfo = (a: { owner: PublicKey; data: Uint8Array } | null) => (a === null ? null : { owner: a.owner.toBase58(), data: a.data });

/** The wallet's LP ATA and the creation account in ONE getMultipleAccounts at confirmed: one snapshot, so the two can never disagree (right after a step landed, or a deposit). */
export async function readLpHolding(rpc: string, owner: PublicKey, pool: LpPool): Promise<LpHolding | null> {
  const program = pool.program.toBase58(), state = pool.swapState.toBase58();
  const seed = new PublicKey(seedLpAddress(program, state));
  const ata = getAssociatedTokenAddressSync(pool.poolMint, owner, true);
  let infos: ({ owner: PublicKey; data: Uint8Array } | null)[] | undefined;
  try { infos = await new Connection(rpc, "confirmed").getMultipleAccountsInfo([ata, seed]); } catch { infos = undefined; }
  if (!infos || infos.length !== 2) return null;
  return lpHolding({ owner: owner.toBase58(), poolMint: pool.poolMint.toBase58(), program, pool: state, ataInfo: asInfo(infos[0]), seedInfo: asInfo(infos[1]) }) as LpHolding | null;
}
