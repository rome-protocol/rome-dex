"use client";

// WalletContext — ONE connected wallet at a time.
//
// The nav has one control ("Connect wallet"); the chooser lists every wallet
// installed in the browser, grouped under "EVM wallets" / "Solana wallets"
// because several wallets support both and the group is what tells a person
// which identity a row creates. Connecting a wallet of the other kind evicts
// the current one — at the wallet too (its own disconnect()), so no extension
// keeps a live session the site is not using. The rule is one pure function
// (lib/walletSession.mjs::applyConnect) applied on every connect, including
// the silent restore on load; consumers keep reading `evm` / `solana`, of
// which at most one is ever non-null.

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { type WalletKind, type WalletState } from "@/lib/mode";
import { connectSolWallet, detectSolWallets, reconnectSolWallet, setActiveSolWallet, type DetectedSolWallet } from "@/lib/solWallet";
import { connectEvmWallet, detectEvmWallets, reconnectEvmWallet, setActiveEvmProvider, type DetectedEvmWallet } from "@/lib/evmWallet";
import { rememberWallet, forgetWallet, rememberedWallet } from "@/lib/walletPersist";
import { applyConnect } from "@/lib/walletSession.mjs";
import { WalletChooser } from "@/components/WalletChooser";

export interface WalletChoice {
  kind: WalletKind;
  id: string;
  label: string;
  icon?: string;
  evm?: DetectedEvmWallet;
  sol?: DetectedSolWallet;
}

interface WalletCtx extends WalletState {
  /** The one connected wallet, or null. */
  active: { kind: WalletKind; address: string } | null;
  anyConnected: boolean;
  /** Open the chooser (all installed wallets), or filtered to one kind. A single
   *  matching wallet connects directly, unless `opts.chooser` asks for the window (Change wallet). */
  connect: (kind?: WalletKind, opts?: { chooser?: boolean }) => Promise<void>;
  /** Connect a specific row of the chooser. */
  connectWith: (choice: WalletChoice) => Promise<void>;
  /** Disconnect the connected wallet (or a named kind — a no-op if it is not the one). */
  disconnect: (kind?: WalletKind) => void;
  chooser: { open: boolean; choices: WalletChoice[]; empty: boolean };
  closeChooser: () => void;
  /** Connect in flight — every row disabled while it runs. */
  connecting: string | null;
  error: string | null;
  /** The connected wallet's own name and logo (what it announced), when known. */
  walletInfo: { label: string; icon?: string } | null;
  /** True once the silent restore of the remembered wallet has finished (or there was none). */
  ready: boolean;
}

const Ctx = createContext<WalletCtx | null>(null);
const EMPTY: WalletState = { evm: null, solana: null };

async function detectAll(kind?: WalletKind): Promise<WalletChoice[]> {
  const out: WalletChoice[] = [];
  if (kind !== "solana") {
    for (const w of await detectEvmWallets()) out.push({ kind: "evm", id: w.id, label: w.label, icon: w.icon, evm: w });
  }
  if (kind !== "evm") {
    for (const w of detectSolWallets()) out.push({ kind: "solana", id: w.id, label: w.label, icon: w.icon, sol: w });
  }
  return out;
}

// Drop the losing wallet's own session so the extension does not keep the
// site connected while the app is not using it.
function evictAtWallet(kind: WalletKind) {
  if (kind === "evm") {
    setActiveEvmProvider(null);
  } else {
    const sol = (window as Window & { solana?: { disconnect?: () => Promise<void> } }).solana;
    sol?.disconnect?.().catch(() => {});
    setActiveSolWallet(null);
  }
}

export function WalletProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<WalletState>(EMPTY);
  const [chooserOpen, setChooserOpen] = useState(false);
  const [choices, setChoices] = useState<WalletChoice[]>([]);
  const [connecting, setConnecting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null); // the connected wallet's id, so the chooser can mark its row
  const [walletInfo, setWalletInfo] = useState<{ label: string; icon?: string } | null>(null);

  // The one place a connection is applied: state, eviction, memory.
  const adopt = useCallback((kind: WalletKind, address: string, id: string, info?: { label: string; icon?: string }) => {
    setState((s) => {
      const { next, evict } = applyConnect(s, kind, address) as { next: WalletState; evict: WalletKind | null };
      if (evict) evictAtWallet(evict);
      return next;
    });
    rememberWallet(kind, id);
    setActiveId(`${kind}:${id}`);
    setWalletInfo(info ?? null);
    setError(null);
  }, []);

  const connectWith = useCallback(async (choice: WalletChoice) => {
    setConnecting(`${choice.kind}:${choice.id}`);
    try {
      if (choice.kind === "evm" && choice.evm) {
        const addr = await connectEvmWallet(choice.evm);
        if (addr) adopt("evm", addr, choice.id, { label: choice.label, icon: choice.icon });
      } else if (choice.kind === "solana" && choice.sol) {
        const pk = await connectSolWallet(choice.sol);
        if (pk) adopt("solana", pk, choice.id, { label: choice.label, icon: choice.icon });
      }
      setChooserOpen(false);
    } catch {
      // User rejected in the wallet — nothing changes.
    } finally {
      setConnecting(null);
    }
  }, [adopt]);

  const connect = useCallback(async (kind?: WalletKind, opts?: { chooser?: boolean }) => {
    const found = await detectAll(kind);
    if (found.length === 1 && !opts?.chooser) { await connectWith(found[0]); return; }
    setChoices(found);
    setChooserOpen(true); // several → the visitor chooses; none → the empty state
  }, [connectWith]);

  const disconnect = useCallback((kind?: WalletKind) => {
    setState((s) => {
      const current: WalletKind | null = s.evm ? "evm" : s.solana ? "solana" : null;
      if (!current || (kind && kind !== current)) return s;
      evictAtWallet(current);
      return EMPTY;
    });
    setWalletInfo(null);
    setActiveId(null);
    forgetWallet(); // explicit disconnect wins over the wallet's site authorization
    setChooserOpen(false);
  }, []);

  // Silent session restore on load — for THE remembered wallet only, popup-free
  // (eth_accounts / connect({ onlyIfTrusted })). A failed restore (revoked /
  // no longer trusted) clears the memory: no error, no popup.
  useEffect(() => {
    let live = true;
    (async () => {
      const remembered = rememberedWallet();
      if (!remembered) { if (live) setReady(true); return; }
      try {
        if (remembered.kind === "evm") {
          const w = (await detectEvmWallets()).find((x) => x.id === remembered.id);
          const addr = w ? await reconnectEvmWallet(w) : null;
          if (addr && live) adopt("evm", addr, remembered.id, w ? { label: w.label, icon: w.icon } : undefined); else if (!addr) forgetWallet();
        } else {
          const w = detectSolWallets().find((x) => x.id === remembered.id);
          const pk = w ? await reconnectSolWallet(w) : null;
          if (pk && live) adopt("solana", pk, remembered.id, w ? { label: w.label, icon: w.icon } : undefined); else if (!pk) forgetWallet();
        }
      } catch { forgetWallet(); }
      if (live) setReady(true);
    })();
    return () => { live = false; };
  }, [adopt]);

  const value = useMemo<WalletCtx>(() => {
    const active = state.evm ? { kind: "evm" as const, address: state.evm } : state.solana ? { kind: "solana" as const, address: state.solana } : null;
    return {
      ...state,
      active,
      anyConnected: active !== null,
      connect,
      connectWith,
      disconnect,
      chooser: { open: chooserOpen, choices, empty: choices.length === 0 },
      closeChooser: () => setChooserOpen(false),
      connecting,
      error,
      walletInfo,
      ready,
    };
  }, [state, connect, connectWith, disconnect, chooserOpen, choices, connecting, error, ready, walletInfo]);

  return (
    <Ctx.Provider value={value}>
      {children}
      {chooserOpen && (
        <WalletChooser rows={choices} connecting={connecting} connectedKey={state.evm || state.solana ? activeId : null} onConnect={(r) => { const c = choices.find((x) => x.kind === r.kind && x.id === r.id); if (c) void connectWith(c); }} onClose={() => setChooserOpen(false)} />
      )}
    </Ctx.Provider>
  );
}

export function useWallet(): WalletCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error("useWallet must be used within WalletProvider");
  return v;
}
