"use client";

// openPoolLive.ts: the live numbers of a pool anyone created, read from the chain through the app's own /rpc (our node first, then Helius), for its Add / Remove liquidity screen and the
// Positions page. One read of the pool's four accounts (vault A, vault B, state, LP mint), decoded by openLiquidity.mjs liveReserves: the LP supply counts the 1,000
// locked units, as the program does. A failed read throws; it is never a pool with nothing in it.

import { useCallback, useEffect, useRef, useState } from "react";
import { Connection } from "@solana/web3.js";
import { liveReserves, openPoolOf } from "./openLiquidity.mjs";
import type { Reserves } from "./freshPool";
import type { MyPool } from "./myPools";

/** The pool's reserves and LP supply right now. Throws when any of its accounts cannot be read. */
export async function readOpenReserves(entry: MyPool, solanaRpc: string): Promise<Reserves> {
  const pool = openPoolOf(entry);
  const infos = await new Connection(solanaRpc, "confirmed").getMultipleAccountsInfo([pool.vaultA, pool.vaultB, pool.swapState, pool.poolMint]);
  return liveReserves({ vaultA: infos[0]?.data ?? null, vaultB: infos[1]?.data ?? null, state: infos[2]?.data ?? null, mint: infos[3]?.data ?? null });
}

/**
 * The pool's reserves, read now and every 15 s while `enabled`. `reserves` is null until the first read (and after a chain or pool change); a failed poll keeps the last
 * good read and sets `error`. `read` reads once more on demand (right before a send); it resolves to null when the read fails.
 */
export function useOpenReserves(entry: MyPool | null, solanaRpc: string | undefined, enabled: boolean): { reserves: Reserves | null; error: boolean; read: () => Promise<Reserves | null> } {
  const [state, setState] = useState<{ key: string; reserves: Reserves | null; error: boolean }>({ key: "", reserves: null, error: false });
  const key = entry && solanaRpc ? `${solanaRpc}|${entry.pool}` : "";
  const keyRef = useRef(key);
  keyRef.current = key;
  useEffect(() => {
    if (!enabled || !entry || !solanaRpc) return;
    let on = true;
    const poll = () => readOpenReserves(entry, solanaRpc)
      .then((r) => { if (on) setState({ key, reserves: r, error: false }); })
      .catch(() => { if (on) setState((s) => ({ key, reserves: s.key === key ? s.reserves : null, error: true })); });
    poll();
    const t = setInterval(poll, 15_000);
    return () => { on = false; clearInterval(t); };
  }, [enabled, entry, solanaRpc, key]);
  const read = useCallback(async () => {
    if (!entry || !solanaRpc) return null;
    try { return await readOpenReserves(entry, solanaRpc); } catch { return null; }
  }, [entry, solanaRpc]);
  return { reserves: state.key === key ? state.reserves : null, error: state.key === key && state.error, read };
}
