"use client";

// solWallet.ts — Solana wallet-provider detection + selection.
// The SOL lane must not be Phantom-only: with several wallet extensions
// installed (Phantom, Solflare), the user chooses; with exactly one, it
// connects directly. The chosen provider is what every Solana-lane tx
// builder signs with (getActiveSolWallet) — never a bare window.solana
// grab, which is whichever extension won the injection race.

import type { Transaction } from "@solana/web3.js";
import { standardWalletFor, standardWalletIcon } from "./solWalletMatch.mjs";

export interface SolProvider {
  isPhantom?: boolean;
  isSolflare?: boolean;
  isBackpack?: boolean;
  /** Solflare keeps the key on the provider; Phantom returns it from connect(). */
  publicKey?: { toString(): string } | null;
  connect: (opts?: { onlyIfTrusted?: boolean }) => Promise<unknown>;
  disconnect?: () => Promise<void>;
  signTransaction: (tx: Transaction) => Promise<Transaction>;
}

export type SolWalletId = "phantom" | "solflare" | "backpack";

export interface DetectedSolWallet {
  id: SolWalletId;
  label: string;
  /** The wallet's own logo (a data-URI image) from the Wallet Standard registry; absent when the registry has none. */
  icon?: string;
  provider: SolProvider;
}

type SolWindow = Window & {
  phantom?: { solana?: SolProvider };
  solflare?: SolProvider;
  backpack?: SolProvider;
  solana?: SolProvider;
};

/** Every injected Solana wallet we recognize, in stable display order. */
export function detectSolWallets(): DetectedSolWallet[] {
  if (typeof window === "undefined") return [];
  const w = window as SolWindow;
  const out: DetectedSolWallet[] = [];
  const phantom = w.phantom?.solana ?? (w.solana?.isPhantom ? w.solana : undefined);
  if (phantom) out.push({ id: "phantom", label: "Phantom", provider: phantom });
  if (w.solflare) out.push({ id: "solflare", label: "Solflare", provider: w.solflare });
  const backpack = w.backpack?.isBackpack ? w.backpack : (w.solana?.isBackpack ? w.solana : undefined);
  if (backpack) out.push({ id: "backpack", label: "Backpack", provider: backpack });
  // Unrecognized generic injector — treat as the sole option rather than failing.
  if (out.length === 0 && w.solana) out.push({ id: "phantom", label: "Solana wallet", provider: w.solana });
  // The logo comes from the wallet the same extension registered in the Wallet Standard registry (matched by name).
  // The generic fallback has no known name, so it keeps the dot.
  const registered = discoverStandardWallets();
  return out.map((d) => (d.label === "Solana wallet" ? d : { ...d, icon: standardWalletIcon(d.id, registered) }));
}

// The provider the user connected with — the ONE signer for all Solana-lane txs.
let active: SolProvider | null = null;

export function setActiveSolWallet(p: SolProvider | null): void {
  active = p;
}

/** Selected provider, falling back to window.solana for safety. */
export function getActiveSolWallet(): SolProvider | null {
  if (active) return active;
  return typeof window === "undefined" ? null : ((window as SolWindow).solana ?? null);
}

/** Connect a specific detected wallet; returns the base58 pubkey (null = rejected). */
export async function connectSolWallet(wallet: DetectedSolWallet): Promise<string | null> {
  const res = (await wallet.provider.connect()) as { publicKey?: { toString(): string } } | boolean | undefined;
  const pk = (typeof res === "object" && res?.publicKey ? res.publicKey : wallet.provider.publicKey)?.toString() ?? null;
  if (pk) setActiveSolWallet(wallet.provider);
  return pk;
}

// ── Wallet Standard (bytes in, bytes out) — how a v1 transaction is signed ──
// The injected providers' `signTransaction(tx)` take a web3.js Transaction
// object, which cannot represent a SIMD-0385 v1 message. Every wallet we
// support also registers a Wallet Standard wallet whose
// `solana:signTransaction` feature takes the raw wire and returns it signed.
// Discovery is the standard's event dance: listen for register-wallet, then
// announce app-ready carrying { register }; wallets already loaded answer by
// registering themselves.

interface StandardAccount { address: string; chains?: readonly string[] }
interface StandardWallet {
  name: string;
  icon?: string;
  chains?: readonly string[];
  version?: string;
  accounts: readonly StandardAccount[];
  features: Record<string, unknown>;
}
type SignTxFeature = { signTransaction(...inputs: { account?: StandardAccount; transaction: Uint8Array; chain?: string }[]): Promise<readonly { signedTransaction: Uint8Array }[]> };
type ConnectFeature = { connect(opts?: { silent?: boolean }): Promise<{ accounts: readonly StandardAccount[] }> };

const standardWallets: StandardWallet[] = [];
let discovered = false;
function discoverStandardWallets(): StandardWallet[] {
  if (discovered || typeof window === "undefined") return standardWallets;
  discovered = true;
  interface StandardApi { register(...ws: StandardWallet[]): () => void }
  const api: StandardApi = { register: (...ws) => { for (const w of ws) if (!standardWallets.includes(w)) standardWallets.push(w); return () => {}; } };
  window.addEventListener("wallet-standard:register-wallet", ((e: CustomEvent<(api: StandardApi) => void>) => { try { e.detail(api); } catch { /* a wallet that dislikes our api object simply isn't usable */ } }) as EventListener);
  window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: api }));
  return standardWallets;
}

/** The Wallet Standard wallet registered by the ACTIVE injected provider (matched by name). */
function standardWalletForActive(): { wallet: StandardWallet; label: string } {
  const p = getActiveSolWallet();
  if (!p) throw new Error("Connect a Solana wallet.");
  const label = p.isSolflare ? "Solflare" : p.isPhantom ? "Phantom" : p.isBackpack ? "Backpack" : "your Solana wallet";
  const id = p.isSolflare ? "solflare" : p.isPhantom ? "phantom" : p.isBackpack ? "backpack" : null;
  const wallet = id ? standardWalletFor(id, discoverStandardWallets()) : discoverStandardWallets()[0];
  if (!wallet) throw new Error("Your wallet is too old to sign this transaction. Update the wallet extension, then try again.");
  return { wallet, label };
}

/** Sign an UNSIGNED v1 wire with the active wallet. Returns the signed wire
 *  (the wallet fills the trailing signature slot). Fails closed, by name, when
 *  the wallet lacks the feature or signs for a different account. */
export async function signV1WithActiveWallet(wire: Uint8Array, chain: string): Promise<Uint8Array> {
  const { wallet, label } = standardWalletForActive();
  const feature = wallet.features["solana:signTransaction"] as SignTxFeature | undefined;
  if (!feature?.signTransaction) throw new Error(`${label} cannot sign this kind of transaction. Update the wallet extension, then try again.`);
  const activeAddress = getActiveSolWallet()?.publicKey?.toString();
  let account: StandardAccount | undefined = wallet.accounts.find((a) => a.address === activeAddress) ?? wallet.accounts[0];
  if (!account) {
    const connect = wallet.features["standard:connect"] as ConnectFeature | undefined;
    const res = connect ? await connect.connect({ silent: true }).catch(() => connect.connect()) : null;
    account = res?.accounts.find((a) => a.address === activeAddress) ?? res?.accounts[0];
  }
  if (!account) throw new Error(`${label} exposed no account to sign with.`);
  if (activeAddress && account.address !== activeAddress) throw new Error(`${label}'s active account (${account.address.slice(0, 6)}…) is not the connected one (${activeAddress.slice(0, 6)}…). Switch accounts in the wallet and retry.`);
  const [answer] = await feature.signTransaction({ account, transaction: wire, chain });
  return answer.signedTransaction;
}

/** Silent session restore: connect({ onlyIfTrusted: true }) resolves without a
 *  popup when the site is already trusted, and rejects when it isn't. */
export async function reconnectSolWallet(wallet: DetectedSolWallet): Promise<string | null> {
  const res = (await wallet.provider.connect({ onlyIfTrusted: true })) as { publicKey?: { toString(): string } } | boolean | undefined;
  const pk = (typeof res === "object" && res?.publicKey ? res.publicKey : wallet.provider.publicKey)?.toString() ?? null;
  if (pk) setActiveSolWallet(wallet.provider);
  return pk;
}
