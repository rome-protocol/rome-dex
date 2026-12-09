// creatorMatch.mjs: "Created by you" and the My pools view. The indexer stores a pool's creator as the owner of the destination LP account: the Solana wallet's address, or an
// EVM user's Rome external_auth PDA. A row's creator is what the SERVER served; the tag compares it with the connected wallet's identity. Nothing the client holds (the
// device list) is ever taken as a creator.
import { evmExternalAuthPda } from "./poolPda.mjs";

/** The identities the connected wallet creates pools under: its Solana address, or the Rome PDA of its EVM address. Empty with no wallet (or no program id / a bad address). */
export function walletCreatorIds({ solana, evm, romeEvmProgramId }) {
  if (solana) return [solana];
  if (evm && romeEvmProgramId && /^0x[0-9a-fA-F]{40}$/.test(evm)) {
    try { return [evmExternalAuthPda(evm, romeEvmProgramId).toBase58()]; } catch { return []; }
  }
  return [];
}

/** Whether an open pool's served creator is one of the wallet's identities. */
export const isCreatedBy = (row, ids) => Boolean(row) && row.source === "open" && typeof row.creator === "string" && ids.includes(row.creator);

/** The entries of the open pools the wallet created, in order. */
export const mineOnly = (entries, ids) => entries.filter((e) => e.kind === "simple" && isCreatedBy(e.ref, ids));

/** The localStorage key of the My pools choice. */
export const MINE_KEY = "rome-dex:pools-mine";

/** This browser's localStorage, or null when it is not there or blocked (a private window, blocked site data, a server render). */
export function browserStore() {
  try { return typeof window !== "undefined" ? window.localStorage : null; } catch { return null; }
}

/** The remembered My pools choice; off when there is no storage, it throws, or it holds anything else. */
export function readMine(store) {
  try { return store?.getItem(MINE_KEY) === "1"; } catch { return false; }
}

/** Remembers the choice; never throws. */
export function writeMine(store, on) {
  try { store?.setItem(MINE_KEY, on ? "1" : "0"); } catch { /* private window, blocked site data: the choice lasts this visit only */ }
}

/** The device list's pools the book does not hold yet: a pool that is indexed (an address in `indexed`) is shown by its row, not twice. */
export const dropIndexed = (devicePools, indexed) => devicePools.filter((p) => !indexed.has(p.pool));
