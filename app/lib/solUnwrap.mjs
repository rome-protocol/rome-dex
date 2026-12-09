// solUnwrap.mjs — hand the wallet's wSOL back as plain SOL on the Solana lane.
// A pool holds SOL as wrapped SOL (wSOL). A transaction that wraps SOL, or pays SOL out, ends with a CloseAccount of the wallet's wSOL
// token account: its whole balance (the leftover of a wrap, a SOL output) and its rent go to the wallet as plain SOL.
// ALWAYS, whatever the balance was before (a fixed rule): an exact-in swap can take a few raw units less than was wrapped, and the
// rule "close only when empty before" left that dust in the account, so every later SOL-out swap paid wSOL. Accepted side effect: wSOL the
// wallet held on purpose becomes SOL when the wallet uses SOL here.
// The EVM lane does not use this: its owner is the external_auth PDA, which holds wSOL as the SOL ERC20 wrapper.
// Pure builders (no network, no balance read).

import { NATIVE_MINT, createCloseAccountInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";

/** The close instruction for the owner's wSOL account (destination and authority: the owner). Put it LAST in the transaction. */
export function closeWsolIxs(owner) {
  const wsolAta = getAssociatedTokenAddressSync(NATIVE_MINT, owner);
  return [createCloseAccountInstruction(wsolAta, owner, owner)];
}

/** The close instruction when any of `mints` is native SOL, else []. A transaction with no native leg never touches the wSOL account. */
export function closeWsolIfNativeIxs(owner, mints) {
  return mints.some((m) => m.equals(NATIVE_MINT)) ? closeWsolIxs(owner) : [];
}
