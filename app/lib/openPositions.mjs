// openPositions.mjs: the wallet's LP in open pools, for the Positions page. No scan of every pool: the wallet's token accounts are read once (the /rpc relay, Helius only),
// the held mints are narrowed to ones shaped like an LP mint (a classic mint of 6 decimals, what CreatePool makes), and the server says which of them are the LP mint of an
// open pool (/api/pools?open=1&lp=..., 20 a time, counted by the open-pools limiter). Each matched pool is then read for its reserves and LP supply (openLiquidity.mjs).
// Pure parts; the reads are in lib/useOpenPositions.ts.
import { PublicKey } from "@solana/web3.js";
import { withdrawalFor } from "./liqCheck.mjs";
import { whyNotTradeable, TOKEN_2022_TEXT, WRONG_PROGRAM_TEXT } from "./poolBook.mjs";
import { TOKEN_PROGRAM } from "./poolPda.mjs";
import { lpFromAccounts } from "./lpHolding.mjs";

/** Mints asked of the server per request (the server refuses more). */
export const LOOKUP_CHUNK = 20;
/** The most candidate mints one refresh asks about: five requests at most, whatever the wallet holds. */
export const MAX_CANDIDATES = 100;

/** The 72 bytes asked of each token account (mint, owner, amount) as a { mint, amount } row, from a getTokenAccountsByOwner (base64, dataSlice 0..72) entry; null when it does not read. */
function rowOf(v) {
  const enc = v?.account?.data;
  if (!Array.isArray(enc) || typeof enc[0] !== "string" || enc[1] !== "base64") return null;
  let bytes;
  try { const bin = atob(enc[0]); bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0)); } catch { return null; }
  if (bytes.length < 72) return null;
  const amount = new DataView(bytes.buffer, bytes.byteOffset + 64, 8).getBigUint64(0, true);
  return { address: String(v.pubkey ?? ""), mint: new PublicKey(bytes.subarray(0, 32)).toBase58(), owner: new PublicKey(bytes.subarray(32, 64)).toBase58(), amount };
}

/**
 * The mints a getTokenAccountsByOwner answer (base64, the first 72 bytes of each account) holds, with the amount held across the accounts of each and the accounts
 * themselves ({ address, mint, owner, amount }, for the balance rule of matchHeld); empty accounts and rows that do not read are dropped.
 */
export function heldMints(value) {
  const by = new Map();
  for (const v of Array.isArray(value) ? value : []) {
    const r = rowOf(v);
    if (!r || r.amount <= 0n) continue;
    const cur = by.get(r.mint) ?? { mint: r.mint, amount: 0n, accounts: [] };
    cur.amount += r.amount;
    cur.accounts.push(r);
    by.set(r.mint, cur);
  }
  return [...by.values()];
}

/** Whether a mint account (as { owner, data }) is shaped like an LP mint of a pool anyone creates: classic token program, 6 decimals. */
export function isLpMintShape(acc) {
  return Boolean(acc) && acc.owner === TOKEN_PROGRAM && acc.data?.length >= 82 && acc.data[44] === 6;
}

export function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** The server's lookup of open pools by LP mint. */
export const lpLookupUrl = (chainId, mints) => `/api/pools?chain=${encodeURIComponent(chainId)}&open=1&lp=${mints.join(",")}`;

/**
 * The rows the server found, each with the LP the wallet holds of its mint by the one balance rule (lib/lpHolding.mjs: the LP ATA + the pool's creation account when the
 * wallet owns it, the same figure the Remove panel withdraws from). A row whose mint the wallet does not hold that way is dropped.
 */
export function matchHeld(rows, held, owner) {
  const by = new Map(held.map((h) => [h.mint, h]));
  return rows.flatMap((row) => {
    const h = by.get(row.poolMint);
    if (!h) return [];
    const lp = lpFromAccounts({ owner, poolMint: row.poolMint, program: row.program, pool: row.swapState, accounts: h.accounts }).total;
    return lp > 0n ? [{ row, lp }] : [];
  });
}

/** The share and the tokens a position holds right now: the screen's withdrawal arithmetic over the live reserves (the supply counts the 1,000 locked units). */
export function positionFigures(lp, reserves) {
  const w = withdrawalFor(lp, reserves);
  if (!w || reserves.lpS <= 0n) return { sharePct: 0, outA: 0n, outB: 0n };
  return { sharePct: (Number(lp) / Number(reserves.lpS)) * 100, outA: w.outA, outB: w.outB };
}

/** The candidates one refresh asks the server about, and whether the wallet held more LP-shaped mints than the cap (the page then says the list may be incomplete). */
export function capCandidates(lpShaped) {
  return { candidates: lpShaped.slice(0, MAX_CANDIDATES), truncated: lpShaped.length > MAX_CANDIDATES };
}

/**
 * The note under the Positions list when it may be incomplete, or null. A read that failed will be made again (the page polls), so it says so; a wallet with more
 * LP-shaped mints than the cap stays that way, so that line says only what is true.
 */
export function positionsNote({ failed, truncated }) {
  const read = "Some balances could not be read right now, so this list may be incomplete. It will refresh on its own.";
  const many = "This list may be incomplete: the wallet holds many tokens.";
  if (failed && truncated) return `${read} ${many}`;
  return failed ? read : truncated ? many : null;
}

/**
 * Reads each matched pool and keeps the ones that can be shown. A Token-2022 pool, or one of another program, is left out (the app does not trade or add to it, and
 * its LP mint can still be classic, so it matches); that is no failed read. A pool whose tokens are not read yet, or whose read throws, sets `failed`.
 * @param {{ row: any, lp: bigint }[]} matched
 * @param {string | undefined} dexProgram the chain's DEX program
 * @param {(row: any) => Promise<any>} read the pool's live reserves
 */
export async function collectPositions(matched, dexProgram, read) {
  let failed = false;
  const positions = [];
  await Promise.all(matched.map(async ({ row, lp }) => {
    const why = whyNotTradeable(row, dexProgram);
    if (why === TOKEN_2022_TEXT || why === WRONG_PROGRAM_TEXT) return;
    try {
      if (why) throw new Error(why);
      positions.push({ row, lp, reserves: await read(row) });
    } catch { failed = true; }
  }));
  return { positions: positions.sort((a, b) => (a.row.swapState < b.row.swapState ? -1 : 1)), failed };
}
