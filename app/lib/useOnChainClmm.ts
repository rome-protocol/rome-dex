"use client";

// useOnChainClmm.ts: the site's own read of a concentrated pool the book does not serve: one the operator hid, one off the tier table, one made elsewhere that is not indexed yet.
// The pool account and its two mints come through the app's own /rpc (our node first, then Helius) and are checked with the indexer's rule (lib/clmmOpen.mjs onChainClmmPool). It is what keeps
// Withdraw, Collect and Close reachable for every pool a wallet holds a position in. "none" is a SUCCESSFUL read that found no pool of the program: the only case the page says so.
import { useEffect, useState } from "react";
import { Connection, PublicKey } from "@solana/web3.js";
import { useActiveChain } from "@/lib/chains/store";
import { clmmHeaderOf, onChainClmmPool } from "./clmmOpen.mjs";
import { configuredMintSymbols } from "./priceByMint.mjs";
import { shortMint } from "./tokenMeta.mjs";
import { tokenFacts } from "./useOnChainPool";
import type { ChainConfig } from "./chains/types";
import type { MyPool } from "./myPools";

export type OnChainClmmState = "idle" | "pending" | "found" | "none" | "failed";
export interface OnChainClmm { status: "none" | "found"; pool: MyPool | null; onTable: boolean }
const RETRY_MS = 15_000;

const acct = (a: { data: Buffer | Uint8Array; owner: PublicKey } | null) => (a ? { data: new Uint8Array(a.data), owner: a.owner.toBase58() } : null);

/** One read of the concentrated pool at `address`. Throws when an RPC read fails (that is not "no such pool"). */
export async function readOnChainClmm(chain: ChainConfig, address: string): Promise<OnChainClmm> {
  const program = chain.clmm?.program;
  let key: PublicKey;
  try { key = new PublicKey(address); } catch { return { status: "none", pool: null, onTable: false }; }
  if (!program) return { status: "none", pool: null, onTable: false };
  const conn = new Connection(chain.solanaRpc, "confirmed");
  const state = acct(await conn.getAccountInfo(key));
  const header = clmmHeaderOf({ address, program, state });
  if (!header) return { status: "none", pool: null, onTable: false };
  const mints = [header.mint0, header.mint1];
  const mintAccounts = (await conn.getMultipleAccountsInfo(mints.map((m) => new PublicKey(m)))).map(acct);
  const configured = configuredMintSymbols(chain) as Map<string, string>;
  const names = new Map<string, string>();
  await Promise.all(mints.map(async (m) => {
    const known = configured.get(m);
    if (known) { names.set(m, known); return; }
    names.set(m, (await tokenFacts(chain.chainId, m))?.symbol ?? shortMint(m));
  }));
  const out = onChainClmmPool({ address, program, state, mintAccounts, symbolOf: (m: string) => names.get(m) ?? shortMint(m) });
  return out.status === "found" ? { status: "found", pool: out.pool as MyPool, onTable: out.onTable } : { status: "none", pool: null, onTable: false };
}

/**
 * The pool at `address` read on chain, while `enabled`. One good read is kept (a pool's mints, vaults and fee never change); a failed read is tried again every 15 s, and `state`
 * says "failed" meanwhile.
 */
export function useOnChainClmm(address: string | null, enabled: boolean): { state: OnChainClmmState; pool: MyPool | null; onTable: boolean } {
  const { chain } = useActiveChain();
  const key = chain && address ? `${chain.chainId}|${address}` : "";
  const [res, setRes] = useState<{ key: string; state: OnChainClmmState; pool: MyPool | null; onTable: boolean }>({ key: "", state: "idle", pool: null, onTable: false });
  useEffect(() => {
    if (!enabled || !chain || !address) return;
    let live = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    setRes((r) => (r.key === key ? r : { key, state: "pending", pool: null, onTable: false }));
    const read = () => readOnChainClmm(chain, address)
      .then((o) => { if (live) setRes({ key, state: o.status, pool: o.pool, onTable: o.onTable }); })
      .catch(() => { if (!live) return; setRes((r) => (r.key === key && r.state === "found" ? r : { key, state: "failed", pool: null, onTable: false })); retry = setTimeout(read, RETRY_MS); });
    void read();
    return () => { live = false; if (retry) clearTimeout(retry); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, key]);
  if (!enabled || res.key !== key) return { state: enabled && key ? "pending" : "idle", pool: null, onTable: false };
  return { state: res.state, pool: res.pool, onTable: res.onTable };
}
