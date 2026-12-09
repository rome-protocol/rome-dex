// walletSession.mjs — ONE wallet at a time, decided in one pure place.
//
// The app used to hold an EVM and a Solana connection side by side, with two
// controls in the nav. Two live identities is confusing on a trade screen and
// dangerous in code (which one signs?). Now exactly one wallet is connected:
// connecting a wallet of the other kind evicts the current one — at the
// wallet too (its own disconnect() is called), so no extension keeps a
// session the site is not using. The decision is a pure function the provider
// applies on EVERY connect, including the silent restore on load, so no
// handler can be bypassed into a "both connected" state.
//
// Persistence is ONE entry ({kind, id}). The legacy two-key store
// ("rome-dex:wallets" = {evm?, solana?}) migrates when it names ONE wallet and
// restores NOTHING when it names both — guessing which identity the visitor
// meant is exactly the harm this module exists to prevent.

export const WALLET_KEY = "rome-dex:wallet";
export const LEGACY_WALLETS_KEY = "rome-dex:wallets";
const KINDS = new Set(["evm", "solana"]);

/// state: {evm, solana} (at most one non-null). Returns the next state and
/// which kind (if any) must be disconnected at its wallet.
export function applyConnect(state, kind, address) {
  const other = kind === "evm" ? "solana" : "evm";
  const evict = state[other] ? other : null;
  const next = { evm: null, solana: null, [kind]: address };
  return { next, evict };
}

/// storage: a string→string map (localStorage-like, read-only here). Returns
/// the one wallet to restore silently, or null.
export function restoreTarget(storage) {
  const parse = (raw) => { try { return raw ? JSON.parse(raw) : null; } catch { return null; } };
  const one = parse(storage[WALLET_KEY]);
  if (one && typeof one === "object" && KINDS.has(one.kind) && typeof one.id === "string") return { kind: one.kind, id: one.id };
  const legacy = parse(storage[LEGACY_WALLETS_KEY]);
  if (legacy && typeof legacy === "object") {
    const kinds = ["evm", "solana"].filter((k) => typeof legacy[k] === "string");
    if (kinds.length === 1) return { kind: kinds[0], id: legacy[kinds[0]] };
  }
  return null;
}
