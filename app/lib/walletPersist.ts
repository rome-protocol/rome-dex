"use client";

// walletPersist.ts — remembers THE wallet the user connected (one entry:
// kind + wallet id), so a page load can restore the session silently — the
// wallet keeps the site authorized across refreshes; the app just has to ask
// the same provider again. Stores only the wallet id (EIP-6963 rdns /
// "injected" / "phantom"…) — never addresses or anything sensitive. Cleared by
// explicit disconnect and by a failed silent restore (revoked authorization).
// Migration from the two-key store lives in walletSession.mjs::restoreTarget.

import type { WalletKind } from "./mode";
import { WALLET_KEY, LEGACY_WALLETS_KEY, restoreTarget } from "./walletSession.mjs";

export function rememberWallet(kind: WalletKind, id: string): void {
  try {
    localStorage.setItem(WALLET_KEY, JSON.stringify({ kind, id }));
    localStorage.removeItem(LEGACY_WALLETS_KEY);
  } catch { /* storage unavailable — persistence is best-effort */ }
}

export function forgetWallet(): void {
  try {
    localStorage.removeItem(WALLET_KEY);
    localStorage.removeItem(LEGACY_WALLETS_KEY);
  } catch { /* best-effort */ }
}

export function rememberedWallet(): { kind: WalletKind; id: string } | null {
  if (typeof window === "undefined") return null;
  try {
    const storage: Record<string, string> = {};
    for (const k of [WALLET_KEY, LEGACY_WALLETS_KEY]) { const v = localStorage.getItem(k); if (v) storage[k] = v; }
    const t = restoreTarget(storage) as { kind: WalletKind; id: string } | null;
    // A legacy store naming BOTH wallets restores nothing — and is cleared so
    // the question never comes back.
    if (!t && storage[LEGACY_WALLETS_KEY]) localStorage.removeItem(LEGACY_WALLETS_KEY);
    return t;
  } catch {
    return null;
  }
}
