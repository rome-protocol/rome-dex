"use client";

// The one wallet control of the header. Not connected: "Connect wallet" opens the chooser. Connected: a pill with the wallet's logo,
// the short address and a chevron, which opens the account menu:
// the wallet's name and place, the short address with a copy button and an explorer link, then Change wallet and Disconnect.
import { useEffect, useRef, useState } from "react";
import { shortAddr } from "@/lib/mode";
import { addressUrl } from "@/lib/explorerLinks.mjs";
import { useActiveChain } from "@/lib/chains/store";
import { useWallet } from "./WalletContext";
import { WalletMark } from "./WalletChooser";
import { ChangeIcon, CheckIcon, ChevronDown, CopyIcon, DisconnectIcon, OutIcon } from "./Icons";
import { Tip } from "./Tooltip";
import { ThemeButton, ThemeRow } from "./Theme";
import { chainTitle } from "@/lib/chainLabel.mjs";

/** `networkIssue`: the EVM wallet would not switch to this chain (set by the header); `onSwitchNetwork` asks it again. */
export default function AccountMenu({ networkIssue = false, onSwitchNetwork }: { networkIssue?: boolean; onSwitchNetwork?: () => void } = {}) {
  const w = useWallet();
  const { chain } = useActiveChain();
  const [menu, setMenu] = useState(false);
  const [copied, setCopied] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const onPointer = (e: MouseEvent) => { if (root.current && !root.current.contains(e.target as Node)) setMenu(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setMenu(false); root.current?.querySelector<HTMLElement>("button")?.focus(); } };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onPointer); document.removeEventListener("keydown", onKey); };
  }, [menu]);

  if (!w.active) {
    return (
      <>
        <ThemeButton />
        {/* A remembered wallet is still being restored: a grey pill of the same size, not a flash of "Connect wallet". */}
        {!w.ready ? <span className="connect-btn wpill-skel" data-testid="wallet-pending" aria-hidden="true" /> : <button className="btn connect-btn" data-testid="connect-wallet" onClick={() => w.connect()}>Connect wallet</button>}
      </>
    );
  }
  const { kind, address } = w.active;
  const laneClass = kind === "evm" ? "evm" : "sol";
  const where = kind === "evm" ? "EVM wallet" : "Solana wallet";
  const href = addressUrl(address, kind, chain);
  const copy = () => {
    try {
      void navigator.clipboard.writeText(address).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => {});
    } catch { /* no clipboard here: the address is in the explorer link */ }
  };

  return (
    <div className="account-root" ref={root}>
      <button className={`wpill ${laneClass} on`} data-testid="wallet-account" aria-haspopup="menu" aria-expanded={menu} aria-label={`${where} ${shortAddr(address)}`} onClick={() => setMenu((m) => !m)}>
        <WalletMark icon={w.walletInfo?.icon} kind={kind} size={22} />
        <span className="mono">{shortAddr(address)}</span>
        {networkIssue && kind === "evm" && <span className="warn-dot" data-testid="network-issue-dot" aria-hidden="true" />}
        <ChevronDown size={14} className="caret" />
      </button>
      {menu && (
        <div className="account-menu" role="menu" aria-label="Wallet" data-testid="account-menu">
          <div className="am-head">
            <WalletMark icon={w.walletInfo?.icon} kind={kind} size={36} />
            <div className="am-who">
              <span className="am-name">{w.walletInfo?.label ?? where}</span>
              <span className="am-sub">{w.walletInfo?.label ? `${where}${chain ? ` · ${chainTitle(chain)}` : ""}` : chainTitle(chain)}</span>
            </div>
          </div>
          <div className="am-addr">
            <Tip text={address} align="start"><span className="mono" data-testid="account-address">{shortAddr(address)}</span></Tip>
            <span className="am-addr-btns">
              <button type="button" className="am-icon" data-testid="account-copy" aria-label={copied ? "Address copied" : "Copy address"} onClick={copy}>
                {copied ? <CheckIcon size={15} /> : <CopyIcon size={15} />}
              </button>
              {href && <a className="am-icon" data-testid="account-explorer" href={href} target="_blank" rel="noopener noreferrer" aria-label="View on explorer"><OutIcon size={15} /></a>}
            </span>
          </div>
          {networkIssue && kind === "evm" && (
            <div className="am-warn" data-testid="network-issue">
              <span>Your wallet is on another network.</span>
              <button type="button" className="btn ghost" data-testid="network-switch" onClick={() => onSwitchNetwork?.()}>Switch network</button>
            </div>
          )}
          <ThemeRow />
          <button type="button" className="am-item" role="menuitem" data-testid="wallet-change" onClick={() => { setMenu(false); void w.connect(undefined, { chooser: true }); }}>Change wallet<ChangeIcon /></button>
          <button type="button" className="am-item am-out" role="menuitem" data-testid="wallet-disconnect" onClick={() => { setMenu(false); w.disconnect(); }}>Disconnect<DisconnectIcon /></button>
        </div>
      )}
    </div>
  );
}
