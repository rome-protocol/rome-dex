"use client";

// freshPool.ts — the pool's reserves read AGAIN right before an add or a remove is sent.
// The numbers on the liquidity screen come from the pool list the page loaded (and re-polls every 20 s);
// by the time the person clicks, the pool may have moved. This asks the server's pool snapshot (about a
// second old, lib/server/poolSnapshot.mjs) again. null when it could not be read: the caller sends nothing.

import { interpretPoolsAnswer } from "./poolsAnswer.mjs";
import type { PoolRow } from "./usePools";

export interface Reserves { rA: bigint; rB: bigint; lpS: bigint }

export const reservesOf = (p: Pick<PoolRow, "reserveA" | "reserveB" | "lpSupply">): Reserves =>
  ({ rA: BigInt(p.reserveA), rB: BigInt(p.reserveB), lpS: BigInt(p.lpSupply) });

export async function readFreshReserves(chainId: string, poolId: number): Promise<Reserves | null> {
  try {
    const r = await fetch(`/api/pools?chain=${encodeURIComponent(chainId)}`, { cache: "no-store" });
    const body = await r.json().catch(() => null);
    const answer = interpretPoolsAnswer(r.status, body);
    if (!answer.ok) return null;
    const row = (answer.pools as PoolRow[]).find((x) => x.poolId === poolId);
    return row ? reservesOf(row) : null;
  } catch {
    return null;
  }
}
