"use client";

// useOpenPositions.ts: the wallet's LP in pools anyone created, for the Positions page (lib/openPositions.mjs has the pure parts).
// No scan of every pool: the wallet's token accounts are read ONCE (through the app's /rpc, Helius only), the held mints are narrowed to ones shaped like an LP mint,
// the server says which of them are the LP mint of an open pool (/api/pools?open=1&lp=..., 20 mints a request, 5 requests at most per refresh, counted by the open-pools
// limiter), and each matched pool is read live for its reserves and LP supply (the supply counts the program's 1,000 locked units). Nothing is read while `enabled` is false.

import { useEffect, useState } from "react";
import { Connection, PublicKey } from "@solana/web3.js";
import { useActiveChain } from "@/lib/chains/store";
import { capCandidates, chunk, collectPositions, heldMints, isLpMintShape, lpLookupUrl, LOOKUP_CHUNK, matchHeld } from "./openPositions.mjs";
import { myPoolOf } from "./openPoolPage.mjs";
import { readOpenReserves } from "./openPoolLive";
import { tokenAccountsParams } from "./tokenAccountsRead.mjs";
import type { Reserves } from "./freshPool";
import type { MyPool } from "./myPools";
import type { PoolRow } from "./usePools";

export interface OpenPosition { row: PoolRow; lp: bigint; reserves: Reserves }
export interface OpenPositionsState { positions: OpenPosition[]; loaded: boolean; failed: boolean; truncated: boolean }

interface HeldMint { mint: string; amount: bigint; accounts: { address: string; mint: string; owner: string; amount: bigint }[] }

const EMPTY: OpenPositionsState = { positions: [], loaded: false, failed: false, truncated: false };
const REFRESH_MS = 30_000;
const MINT_READ = 100;

async function tokenAccounts(rpc: string, owner: string): Promise<unknown[]> {
  const res = await fetch(rpc, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getTokenAccountsByOwner", params: tokenAccountsParams(owner) }),
  });
  const body = await res.json().catch(() => null);
  const value = body?.result?.value;
  if (!res.ok || body?.error || !Array.isArray(value)) throw new Error("token accounts not read");
  return value;
}

async function lookup(chainId: string, mints: string[]): Promise<PoolRow[]> {
  const res = await fetch(lpLookupUrl(chainId, mints), { cache: "no-store" });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body || body.ok !== true || !Array.isArray(body.pools)) throw new Error("lookup failed");
  return body.pools as PoolRow[];
}

/** One refresh: every open-pool position of `owner`. Throws when a read that decides the list fails (a partial list is never shown as the whole). */
export async function readOpenPositions(chainId: string, rpc: string, owner: string, configuredLpMints: ReadonlySet<string>, dexProgram?: string): Promise<{ positions: OpenPosition[]; failed: boolean; truncated: boolean }> {
  const held = heldMints(await tokenAccounts(rpc, owner)).filter((h: { mint: string }) => !configuredLpMints.has(h.mint));
  if (held.length === 0) return { positions: [], failed: false, truncated: false };
  // Narrow to mints shaped like an LP mint: one read of the mint accounts, 100 at a time.
  const conn = new Connection(rpc, "confirmed");
  const lpShaped: HeldMint[] = [];
  for (const part of chunk(held, MINT_READ) as HeldMint[][]) {
    const infos = await conn.getMultipleAccountsInfo(part.map((h) => new PublicKey(h.mint)));
    part.forEach((h, i) => { const a = infos[i]; if (a && isLpMintShape({ owner: a.owner.toBase58(), data: a.data })) lpShaped.push(h); });
  }
  const { candidates, truncated } = capCandidates(lpShaped) as { candidates: HeldMint[]; truncated: boolean };
  const rows: PoolRow[] = [];
  for (const part of chunk(candidates.map((h) => h.mint), LOOKUP_CHUNK) as string[][]) rows.push(...(await lookup(chainId, part)));
  // The LP of each position is the one balance rule's (the LP ATA + the creation account), the same figure the Remove panel withdraws from.
  const matched = matchHeld(rows, candidates, owner) as { row: PoolRow; lp: bigint }[];
  const r = await collectPositions(matched, dexProgram, (row: PoolRow) => readOpenReserves(myPoolOf(row) as MyPool, rpc)) as { positions: OpenPosition[]; failed: boolean };
  // A wallet with more LP-shaped mints than the cap may hold a position that was never asked about: the page says the list may be incomplete (and not that it refreshes).
  return { positions: r.positions, failed: r.failed, truncated };
}

export function useOpenPositions(owner: string | null, enabled: boolean): OpenPositionsState {
  const { chain } = useActiveChain();
  const [state, setState] = useState<OpenPositionsState>(EMPTY);
  const key = chain && owner ? `${chain.chainId}|${owner}` : "";
  useEffect(() => {
    setState(EMPTY);
    if (!enabled || !chain || !owner) return;
    let on = true;
    const configured = new Set<string>((chain.dex.tiers as { poolMint?: string }[]).map((t) => t.poolMint ?? ""));
    const run = async () => {
      try {
        const r = await readOpenPositions(chain.chainId, chain.solanaRpc, owner, configured, chain.dex.dexProgram);
        if (on) setState({ positions: r.positions, loaded: true, failed: r.failed, truncated: r.truncated });
      } catch {
        if (on) setState((s) => ({ positions: s.positions, loaded: true, failed: true, truncated: s.truncated }));
      }
    };
    void run();
    const t = setInterval(run, REFRESH_MS);
    return () => { on = false; clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, key]);
  return state;
}
