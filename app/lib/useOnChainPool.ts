"use client";

// useOnChainPool.ts: the pool page's own read of a pool the indexer has not recorded yet (it lags a create by up to a minute). Asked only when the by-address lookup answered
// without the pool: the pool account, then its mints, creator, vaults and LP mint, all through the app's own /rpc (our node first, then Helius), checked with the indexer's rule
// (lib/unindexedPool.mjs). "none" is a SUCCESSFUL empty read (nothing there, or not a pool): the only case the page says the pool does not exist; a read that fails is "failed".
import { useCallback, useEffect, useState } from "react";
import { Connection, PublicKey } from "@solana/web3.js";
import { useActiveChain } from "@/lib/chains/store";
import { configuredMintSymbols, isVerifiedSource } from "./priceByMint.mjs";
import { TOKEN_PROGRAM } from "./poolPda.mjs";
import { shortMint } from "./tokenMeta.mjs";
import { onChainAddresses, unindexedPool } from "./unindexedPool.mjs";
import type { ChainConfig } from "./chains/types";
import type { PoolRow } from "./usePools";

export type OnChainState = "idle" | "pending" | "found" | "none" | "failed";
const REFRESH_MS = 15_000;

interface Acct { data: Uint8Array; owner: string }
const acct = (a: { data: Buffer | Uint8Array; owner: PublicKey } | null): Acct | null => (a ? { data: new Uint8Array(a.data), owner: a.owner.toBase58() } : null);

interface TokenFacts { symbol: string; name: string | null; verified: boolean; lookalikeOf?: string | null }

/** A token's symbol, name and verification (registry or Jupiter) from the app's own /api/token; null when it cannot be read (the short address stands in, unverified). */
export async function tokenFacts(chainId: string, mint: string): Promise<TokenFacts | null> {
  try {
    const r = await fetch(`/api/token?chain=${encodeURIComponent(chainId)}&mint=${encodeURIComponent(mint)}`);
    if (!r.ok) return null;
    const b = await r.json() as { symbol?: string; name?: string; verified?: boolean; source?: string; lookalikeOf?: string | null };
    return b.symbol ? { symbol: b.symbol, name: b.name ?? null, verified: b.verified === true || isVerifiedSource(b.source), lookalikeOf: b.lookalikeOf ?? null } : null;
  } catch { return null; }
}

/**
 * One read of the pool at `address`: "none" (the state account is absent or is not a pool of this program: a SUCCESSFUL empty read), "failed" (the state confirms a pool but the
 * rest of it could not be read or does not match), or "found" with the row. Throws when an RPC read fails. The mints are read first: the vaults and the LP mint are derived
 * under each mint's token program; a Token-2022 pool is found with its reserves unread.
 */
export async function readOnChainPool(chain: ChainConfig, address: string): Promise<{ status: "none" | "failed" | "found"; row: PoolRow | null }> {
  let key: PublicKey;
  try { key = new PublicKey(address); } catch { return { status: "none", row: null }; } // not an address: there is no such pool (nothing to read)
  const conn = new Connection(chain.solanaRpc, "confirmed");
  const program = chain.dex.dexProgram;
  const state = acct(await conn.getAccountInfo(key));
  const first = onChainAddresses({ address, program, state });
  if (!first.ok) return { status: "none", row: null };
  const [mintAccountA, mintAccountB, destination] = (await conn.getMultipleAccountsInfo([first.mintA, first.mintB, first.destination].map((k) => new PublicKey(k as string)))).map(acct);
  let vaultA: Acct | null = null, vaultB: Acct | null = null, lpMint: Acct | null = null;
  if (mintAccountA && mintAccountB && mintAccountA.owner === TOKEN_PROGRAM && mintAccountB.owner === TOKEN_PROGRAM) {
    [vaultA, vaultB, lpMint] = (await conn.getMultipleAccountsInfo([first.vaultA, first.vaultB, first.lpMint].map((k) => new PublicKey(k as string)))).map(acct);
  }
  const configured = configuredMintSymbols(chain) as Map<string, string>;
  // A token's name: the chain's own symbol for a configured mint, else what the app's token service says, else the short address.
  const facts = new Map<string, TokenFacts>();
  await Promise.all([first.mintA, first.mintB].map(async (m) => {
    const mint = m as string;
    const known = configured.get(mint);
    if (known) { facts.set(mint, { symbol: known, name: null, verified: true }); return; }
    facts.set(mint, (await tokenFacts(chain.chainId, mint)) ?? { symbol: shortMint(mint), name: null, verified: false });
  }));
  const out = unindexedPool({
    address, program, state, destination, mintAccountA, mintAccountB, vaultA, vaultB, lpMint,
    identityOf: (m: string) => facts.get(m) ?? { symbol: shortMint(m), name: null, verified: false }, configured: new Set(configured.keys()),
  });
  return { status: out.status as "none" | "failed" | "found", row: out.status === "found" ? (out.row as PoolRow) : null };
}

/**
 * The pool at `address` read on chain, while `enabled`; read again every 15 s while it is there (its reserves move). `row` is the pool; `state` says "none" only after a
 * successful empty read. `retry` reads again after a failure.
 */
export function useOnChainPool(address: string, enabled: boolean): { state: OnChainState; row: PoolRow | undefined; retry: () => void } {
  const { chain } = useActiveChain();
  const [res, setRes] = useState<{ key: string; state: OnChainState; row: PoolRow | undefined }>({ key: "", state: "idle", row: undefined });
  const [attempt, setAttempt] = useState(0);
  const key = chain ? `${chain.chainId}|${address}` : "";
  useEffect(() => {
    if (!enabled || !chain) return;
    let live = true;
    let t: ReturnType<typeof setInterval> | undefined;
    const keep = (r: { key: string; row: PoolRow | undefined }) => ({ row: r.key === key ? r.row : undefined });
    const read = async () => {
      try {
        const out = await readOnChainPool(chain, address);
        if (!live) return;
        if (out.status === "none" && t) { clearInterval(t); t = undefined; } // a page for a pool that does not exist stops asking
        setRes((r) => (out.status === "found" ? { key, state: "found", row: out.row ?? undefined } : out.status === "none" ? { key, state: "none", row: undefined } : { key, state: r.key === key && r.row ? "found" : "failed", ...keep(r) }));
      } catch {
        if (live) setRes((r) => ({ key, state: r.key === key && r.row ? "found" : "failed", ...keep(r) }));
      }
    };
    setRes((r) => (r.key === key ? r : { key, state: "pending", row: undefined }));
    void read();
    t = setInterval(() => { void read(); }, REFRESH_MS);
    return () => { live = false; if (t) clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, key, attempt]);
  const retry = useCallback(() => { setRes((r) => ({ ...r, state: "pending" })); setAttempt((n) => n + 1); }, []);
  if (!enabled || res.key !== key) return { state: enabled ? "pending" : "idle", row: undefined, retry };
  return { state: res.state, row: res.row, retry };
}
