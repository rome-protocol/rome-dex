"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useWallet } from "./WalletContext";
import AccountMenu from "./AccountMenu";
import { CloseIcon, MenuIcon, OutIcon } from "./Icons";
import { Tip } from "./Tooltip";
import { useActiveChain } from "@/lib/chains/store";
import { ensureEvmNetwork } from "@/lib/walletActions";
import { getActiveEvmProvider } from "@/lib/evmWallet";
import ChainSwitcher from "./ChainSwitcher";
import { useFeature, type FeatureName } from "./Features";
import RomeLogo from "./RomeLogo";
import { ThemeRow } from "./Theme";

// `feature`: the tab is shown only while that switch is on.
const TABS: { href: string; label: string; feature?: FeatureName }[] = [
  { href: "/", label: "Swap" },
  { href: "/pools", label: "Pools" },
  { href: "/clmm", label: "CLMM", feature: "clmm" },
  { href: "/positions", label: "Positions" },
  { href: "/farms", label: "Farms", feature: "farm" },
  { href: "/analytics", label: "Analytics" },
];

function isActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(href + "/");
}

// Phone width: the tabs collapse into this button, which opens the same links.
function MenuButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button className="menu-btn" data-testid="menu-button" aria-label="Menu" aria-expanded={open} aria-controls={open ? "site-menu" : undefined} onClick={onToggle}>
      {open ? <CloseIcon size={18} /> : <MenuIcon size={18} />}
    </button>
  );
}

export default function TopNav() {
  const pathname = usePathname() ?? "/";
  const [menu, setMenu] = useState(false);
  const top = useRef<HTMLDivElement>(null);
  const menuBtn = useRef<HTMLDivElement>(null);

  // The menu closes on navigation, on Escape (focus goes back to the button) and on a click outside it.
  useEffect(() => { setMenu(false); }, [pathname]);
  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setMenu(false);
      menuBtn.current?.querySelector("button")?.focus();
    };
    const onPointer = (e: MouseEvent) => { if (top.current && !top.current.contains(e.target as Node)) setMenu(false); };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onPointer);
    return () => { document.removeEventListener("keydown", onKey); document.removeEventListener("mousedown", onPointer); };
  }, [menu]);
  const { chain, chainId } = useActiveChain();
  const w = useWallet();

  // Keep the EVM wallet's network aligned with the active chain: whenever the
  // selected chain (or EVM connection) changes and an EVM wallet is connected,
  // switch/add the network so writes land on the right chain.
  // A wallet that declines (or cannot) stays on its network: the account menu says so and offers "Switch network".
  const [netIssue, setNetIssue] = useState(false);
  const alignNetwork = useCallback(() => {
    if (!(w.evm && chain && typeof window !== "undefined" && getActiveEvmProvider())) { setNetIssue(false); return; }
    ensureEvmNetwork(chain).then(() => setNetIssue(false), (e) => { console.warn("EVM network switch declined", e); setNetIssue(true); });
  }, [w.evm, chain]);
  useEffect(() => { alignNetwork(); }, [chainId, alignNetwork]);
  // A switch made elsewhere (a send-time switch, the wallet's own menu) clears or raises the notice at once.
  useEffect(() => {
    const eth = w.evm && chain ? getActiveEvmProvider() : null;
    if (!eth?.on) return;
    const onChain = (id: unknown) => setNetIssue(Number(id) !== Number(chain!.chainId));
    eth.on("chainChanged", onChain);
    return () => eth.removeListener?.("chainChanged", onChain);
  }, [w.evm, chain]);

  const bridge = chain?.links?.bridge;
  const on: Partial<Record<FeatureName, boolean>> = { clmm: useFeature("clmm"), farm: useFeature("farm") };

  const tabs = TABS.filter((t) => !t.feature || on[t.feature]);

  return (
    <div className="top" ref={top}>
      <div className="thread" />
      <div className="wrap">
        <div className="nav">
          <Link className="mark" href="/" aria-label="Rome DEX home">
            <RomeLogo />
            <span className="mark-sep" aria-hidden />
            <span className="mark-name">DEX</span>
          </Link>
          <nav className="tabs" role="tablist">
            {tabs.map((t) => (
              <Link
                key={t.href}
                href={t.href}
                role="tab"
                aria-current={isActive(pathname, t.href) ? "true" : undefined}
                aria-selected={isActive(pathname, t.href)}
                data-testid={`tab-${t.label.toLowerCase()}`}
              >
                {t.label}
              </Link>
            ))}
            {bridge && (
              <Tip text="Move assets in or out (opens the Rome app)">
                <a href={bridge} target="_blank" rel="noopener noreferrer" data-testid="tab-bridge" className="ext-link">
                  Bridge<OutIcon size={12} />
                </a>
              </Tip>
            )}
          </nav>
          <div className="rightnav">
            <ChainSwitcher />
            <AccountMenu networkIssue={netIssue} onSwitchNetwork={alignNetwork} />
            <div className="menu-root" ref={menuBtn}>
              <MenuButton open={menu} onToggle={() => setMenu((m) => !m)} />
            </div>
          </div>
        </div>
        {menu && (
          <nav className="menu-panel" id="site-menu" aria-label="Pages">
            {tabs.map((t) => (
              <Link
                key={t.href}
                href={t.href}
                aria-current={isActive(pathname, t.href) ? "page" : undefined}
                data-testid={`menu-${t.label.toLowerCase()}`}
                onClick={() => setMenu(false)}
              >
                {t.label}
              </Link>
            ))}
            <ThemeRow />
            {bridge && (
              <a href={bridge} target="_blank" rel="noopener noreferrer" data-testid="menu-bridge" className="ext-link" onClick={() => setMenu(false)}>
                Bridge<OutIcon size={12} />
              </a>
            )}
          </nav>
        )}
      </div>
    </div>
  );
}
