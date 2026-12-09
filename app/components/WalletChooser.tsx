"use client";
// The wallet chooser window, in the Rome app's shape: the wallet's own logo, its name, a line saying where it
// was found, and what a tap does. With no wallet in the browser it still gives a way on: the two wallets people use here, each with an
// Install link. Rows are grouped by the kind of wallet, because several wallets support both and the group says which one a row creates.
import { useState } from "react";
import { Dialog } from "@/components/Dialog";
import { ChevronRight, OutIcon, WalletIcon } from "@/components/Icons";
import type { WalletKind } from "@/lib/mode";

export interface ChooserRow { kind: WalletKind; id: string; label: string; icon?: string }

/** A wallet's logo; a wallet that sent none (or whose logo does not load) gets the wallet icon in a square tinted by its kind. */
export function WalletMark({ icon, kind, size = 30 }: { icon?: string; kind: WalletKind; size?: number }) {
  const [failed, setFailed] = useState(false);
  const px = { width: size, height: size };
  if (icon && !failed) {
    // eslint-disable-next-line @next/next/no-img-element -- a wallet's own logo, sent by the extension as a data address
    return <img className="wmark" data-testid="wallet-mark" data-fallback="no" src={icon} alt="" style={px} onError={() => setFailed(true)} />;
  }
  return <span className={`wmark wmark-fallback ${kind === "evm" ? "evm" : "sol"}`} data-testid="wallet-mark" data-fallback="yes" style={px} aria-hidden="true"><WalletIcon size={Math.round(size * 0.55)} /></span>;
}

const INSTALL: { id: string; label: string; about: string; kind: WalletKind; icon: string; href: string }[] = [
  { id: "metamask", label: "MetaMask", about: "EVM wallet", kind: "evm", icon: "/wallets/metamask.png", href: "https://metamask.io/download/" },
  { id: "phantom", label: "Phantom", about: "Solana wallet", kind: "solana", icon: "/wallets/phantom.png", href: "https://phantom.com/download" },
];

export function WalletChooser({ rows, connecting, connectedKey = null, onConnect, onClose }: {
  rows: ChooserRow[]; connecting: string | null; /** "kind:id" of the wallet that is connected now, when one is. */ connectedKey?: string | null; onConnect: (r: ChooserRow) => void; onClose: () => void;
}) {
  const groups: { kind: WalletKind; heading: string }[] = [{ kind: "evm", heading: "EVM wallets" }, { kind: "solana", heading: "Solana wallets" }];
  return (
    <Dialog title="Connect a wallet" onClose={onClose} testid="wallet-chooser" closeTestid="wallet-chooser-close">
      {connectedKey && rows.length > 0 && <p className="sub" data-testid="wallet-chooser-note" style={{ margin: "0 0 4px" }}>Connecting another wallet disconnects this one.</p>}
      {rows.length === 0 ? (
        <div data-testid="wallet-chooser-empty">
          <p className="sub" style={{ margin: "0 0 4px" }}><b>No wallet found in this browser.</b> Install one, then open this page again and it will be listed here.</p>
          <div className="chooser-group">
            {INSTALL.map((w) => (
              <a key={w.id} className="chooser-item" data-testid={`wallet-install-${w.id}`} href={w.href} target="_blank" rel="noopener noreferrer">
                <WalletMark icon={w.icon} kind={w.kind} />
                <span className="ci-text"><span className="ci-name">{w.label}</span><span className="ci-sub">{w.about} · not installed</span></span>
                <span className="ci-act">Install <OutIcon size={13} /></span>
              </a>
            ))}
          </div>
        </div>
      ) : (
        groups.map((g) => {
          const list = rows.filter((r) => r.kind === g.kind);
          if (!list.length) return null;
          return (
            <div key={g.kind} className="chooser-group">
              <div className="eyebrow">{g.heading}</div>
              {list.map((c) => (
                <button key={`${c.kind}:${c.id}`} type="button" className="chooser-item" data-testid={`wallet-option-${c.kind}-${c.id}`} disabled={connecting !== null} onClick={() => onConnect(c)}>
                  <WalletMark icon={c.icon} kind={c.kind} />
                  <span className="ci-text">
                    <span className="ci-name">{c.label}</span>
                    <span className="ci-sub">{connecting === `${c.kind}:${c.id}` ? "Connecting…" : connectedKey === `${c.kind}:${c.id}` ? "Connected" : "Detected in this browser"}</span>
                  </span>
                  <ChevronRight size={16} className="ci-chev" />
                </button>
              ))}
            </div>
          );
        })
      )}
    </Dialog>
  );
}
