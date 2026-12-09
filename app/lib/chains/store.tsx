"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ChainConfig } from "./types";
import { browserChain, getChainConfig, pickInitialChainId } from "./core.mjs";
import { CHAIN_STORAGE_KEY } from "./store-constants.mjs";
import { registerChainPrograms } from "../solErrors.mjs";

interface Ctx {
  chains: ChainConfig[];
  chainId: string;
  setChainId(id: string): void;
  chain: ChainConfig | null;
  /** The chain list could not be read (the network is down); it is tried again every few seconds until it loads. */
  chainsFailed: boolean;
  /** Ask for the chain list again now (a Try again button while the list has not loaded). */
  reloadChains(): void;
}
const CHAINS_RETRY_MS = 5_000;
const ChainCtx = createContext<Ctx | null>(null);

export async function loadChains(): Promise<ChainConfig[]> {
  const r = await fetch("/api/chains", { cache: "no-store" });
  if (!r.ok) throw new Error(`/api/chains ${r.status}`);
  // solanaRpc arrives as "/rpc": make it an absolute URL on this site, which web3.js needs.
  const chains = ((await r.json()) as ChainConfig[]).map((c) => browserChain(c, window.location.origin));
  // The plain Solana error sentences are keyed by this chain config's dex and CLMM program ids.
  registerChainPrograms(chains);
  return chains;
}

export function ChainProvider({ children }: { children: React.ReactNode }) {
  const [chains, setChains] = useState<ChainConfig[]>([]);
  const [chainId, setChainIdState] = useState<string>("");
  const [chainsFailed, setChainsFailed] = useState(false);
  const reloadRef = useRef<() => void>(() => {});
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A failed read is tried again, so a page opened while the network was down recovers once it is back.
    const load = () => {
      loadChains()
        .then((cs) => {
          if (!live) return;
          setChains(cs);
          setChainsFailed(false);
          const persisted =
            typeof window !== "undefined" ? window.localStorage.getItem(CHAIN_STORAGE_KEY) : null;
          setChainIdState(pickInitialChainId(cs, persisted));
        })
        .catch((e) => {
          console.error("loadChains failed", e);
          if (!live) return;
          setChainsFailed(true);
          if (timer) clearTimeout(timer);
          timer = setTimeout(load, CHAINS_RETRY_MS);
        });
    };
    reloadRef.current = () => { if (timer) clearTimeout(timer); load(); };
    load();
    return () => { live = false; if (timer) clearTimeout(timer); };
  }, []);
  const reloadChains = useCallback(() => reloadRef.current(), []);
  const setChainId = (id: string) => {
    setChainIdState(id);
    if (typeof window !== "undefined") window.localStorage.setItem(CHAIN_STORAGE_KEY, id);
  };
  const chain = useMemo(() => getChainConfig(chains, chainId) ?? null, [chains, chainId]);
  return <ChainCtx.Provider value={{ chains, chainId, setChainId, chain, chainsFailed, reloadChains }}>{children}</ChainCtx.Provider>;
}

export function useActiveChain(): Ctx {
  const c = useContext(ChainCtx);
  if (!c) throw new Error("useActiveChain outside ChainProvider");
  return c;
}
