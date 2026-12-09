// The shape of GET /api/pools, apart from Next.js so node --test pins it. With the open-pools switch off (`open` false) a row has exactly the sixteen
// fields it has always had and the body is { ok, pools, snapshotAgeMs }. With it on, every row also says where it came from (source), its mints and
// addresses, its fees and what each token is (program, verified, look-alike); `routable` says whether the app can trade it; an open pool also has its creator and its listing (status, reason, TVL).

import { TOKEN_PROGRAM } from "../poolPda.mjs";

/** The token facts of a configured pool's side: a configured token is verified by the config itself. */
const configuredToken = (mint, symbol, decimals) => ({ mint, symbol, name: null, decimals, tokenProgram: TOKEN_PROGRAM, verified: true, lookalikeOf: null, configured: true });

/**
 * One pool of the list. `s` is what poolState() answered for the tier `t`.
 * @param {Record<string, any>} s
 * @param {Record<string, any>} t
 * @param {boolean} open the open-pools switch is on for this request
 */
export function poolRow(s, t, open) {
  const row = {
    pairId: s.pairId, pairName: s.pairName, poolId: s.poolId, tier: t.tier, bps: t.bps, program: s.program, swapState: s.swapState,
    reserveA: s.reserveA, reserveB: s.reserveB, lpSupply: s.lpSupply, feesAccruedA: s.feesAccruedA, feesAccruedB: s.feesAccruedB,
    decimalsA: s.decimalsA, decimalsB: s.decimalsB, symbolA: s.symbolA, symbolB: s.symbolB,
  };
  if (!open) return row;
  const isOpen = t.source === "open";
  return {
    ...row,
    source: isOpen ? "open" : "config", listed: isOpen ? t.listed !== false : true,
    // false: a token is not classic SPL (Token-2022); the app shows no trade control for it. tokenA / tokenB say each token's program.
    routable: isOpen ? t.routable !== false : true,
    mintA: t.mintA, mintB: t.mintB, vaultA: t.vaultA, vaultB: t.vaultB, poolMint: t.poolMint, authority: t.authority,
    feeTradeNum: t.feeTradeNum, feeTradeDen: t.feeTradeDen, feeOwnerNum: t.feeOwnerNum, feeOwnerDen: t.feeOwnerDen,
    tokenA: isOpen ? t.tokenA : configuredToken(t.mintA, s.symbolA, s.decimalsA),
    tokenB: isOpen ? t.tokenB : configuredToken(t.mintB, s.symbolB, s.decimalsB),
    ...(isOpen ? { creator: t.creator, listing: t.listing } : {}),
  };
}

/** An unlisted open pool (only on ?all=1): the keys of an open pool's row, with no numbers (its reserves are not in the snapshot; a trade reads the pool live). */
export function unlistedRow(t) {
  return poolRow({
    pairId: t.pairId, pairName: t.pairName, poolId: t.poolId, program: t.program, swapState: t.swapState,
    reserveA: null, reserveB: null, lpSupply: null, feesAccruedA: null, feesAccruedB: null,
    decimalsA: t.decimalsA, decimalsB: t.decimalsB, symbolA: t.symbolA, symbolB: t.symbolB,
  }, { ...t, source: "open", listed: false }, true);
}

/** An open pool's row for a lookup by LP mint (?lp=): the keys of an open pool's row, no numbers, and it says whether the pool is listed. */
export function lpRow(t) {
  return poolRow({
    pairId: t.pairId, pairName: t.pairName, poolId: t.poolId, program: t.program, swapState: t.swapState,
    reserveA: null, reserveB: null, lpSupply: null, feesAccruedA: null, feesAccruedB: null,
    decimalsA: t.decimalsA, decimalsB: t.decimalsB, symbolA: t.symbolA, symbolB: t.symbolB,
  }, { ...t, source: "open" }, true);
}

/**
 * The whole body. `unlisted` is the page of unlisted rows ({ rows, total, limit, offset }) when ?all=1 asked, else null.
 */
export function poolsBody({ rows, snapshotAgeMs, unlisted }) {
  if (!unlisted) return { ok: true, pools: rows, snapshotAgeMs };
  return {
    ok: true, pools: [...rows, ...unlisted.rows], snapshotAgeMs,
    unlisted: { total: unlisted.total, limit: unlisted.limit, offset: unlisted.offset, returned: unlisted.rows.length },
  };
}
