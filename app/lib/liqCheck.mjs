// liqCheck.mjs — the arithmetic behind the add / remove liquidity screen, and the
// decisions taken on it before anything is sent. Pure; the reads live in
// liqBalances.ts and freshPool.ts, the EVM sequence check in liqPrecheck.ts.
// Amounts are raw smallest-unit BigInt values; `reserves` = { rA, rB, lpS } (pool reserves of
// token A and B, and the LP supply), as the screen shows them.
//
// The same two promises as the swap (quoteGuard.mjs):
//   * what the person reviewed is the limit: a fresh read of the pool that breaks it stops the
//     send and shows the new numbers; otherwise it goes out with the TIGHTER of the shown and
//     the fresh limit, never a looser one;
//   * a balance check counts what the transaction may TAKE (an add may take the larger of 1% over
//     the amounts shown and the program's own 1-unit round-up), not only the amounts shown.
// (Not named liqCheck.ts alongside; see txWait.mjs.)

/** A deposit may take up to 1% over what the preview shows (the pool ratio can move a little); for tiny
 * amounts at least the program's own 1-unit round-up (see depositFromA). */
export const DEPOSIT_HEADROOM_NUM = 101n;
/** A withdrawal must return at least 99% of what the preview shows. */
export const WITHDRAW_FLOOR_NUM = 99n;
const DEN = 100n;

export const PRICE_MOVED_LIQ_TEXT = "The price moved. Review the new numbers.";
// The message of a stopped add or remove names the figure that changed, so the person sees what moved.
/** @param {{ symbol: string, before: string, after: string, button: string }} a  "Price moved: SOL needed 0.8444 → 0.8512. Press Add again to accept." */
export function priceMovedText({ symbol, before, after, button }) {
  if (!before || !after || before === after) return PRICE_MOVED_LIQ_TEXT;
  return `Price moved: ${symbol} ${button === "Add" ? "needed" : "you receive"} ${before} → ${after}. Press ${button} again to accept.`;
}
export const POOL_NOT_REFRESHED_TEXT = "The pool could not be read again, so nothing was sent. Try again in a moment.";
// Fixed copy (these two lines and the two flow-strip assurance lines in LiquidityPanel).
export const POOL_CANNOT_PRICE_TEXT = "This pool cannot take this amount right now, so nothing was sent.";
export const POOL_CANNOT_PAY_TEXT = "This pool cannot pay out this amount right now, so nothing was sent.";

/**
 * The deposit for `rawA` of token A at the pool's ratio.
 * null when it cannot be priced (empty pool, nothing to deposit, or too little to mint any LP).
 * lp = LP minted; propB = the token B that goes with rawA; maxA / maxB = the most the deposit may take.
 * @typedef {{ rA: bigint, rB: bigint, lpS: bigint }} Reserves
 * needA / needB = what the program will really take (each side rounded up); the screen's "not enough" check uses these.
 * @typedef {{ rawA: bigint, lp: bigint, propB: bigint, needA: bigint, needB: bigint, maxA: bigint, maxB: bigint, side: "A" | "B" }} Deposit
 * side = the box the person typed in: "A" deposits exactly rawA, "B" deposits exactly propB (the other side is derived).
 * @typedef {{ rawLp: bigint, outA: bigint, outB: bigint, minA: bigint, minB: bigint }} Withdrawal
 * @param {bigint | null | undefined} rawA
 * @param {Reserves} reserves
 * @returns {Deposit | null}
 */
export function depositFromA(rawA, { rA, rB, lpS }) {
  if (rawA == null || rawA <= 0n || rA <= 0n || lpS <= 0n) return null;
  const lp = (rawA * lpS) / rA;
  if (lp <= 0n) return null;
  const propB = (lp * rB) / lpS;
  // The program takes each side rounded UP; the 1% headroom alone can fall below that for tiny amounts (under 100 raw
  // units), so each limit is at least what the program will take.
  const needA = (lp * rA + lpS - 1n) / lpS, needB = (lp * rB + lpS - 1n) / lpS;
  const headA = (rawA * DEPOSIT_HEADROOM_NUM) / DEN, headB = (propB * DEPOSIT_HEADROOM_NUM) / DEN;
  return { rawA, lp, propB, needA, needB, maxA: headA > needA ? headA : needA, maxB: headB > needB ? headB : needB, side: "A" };
}

/**
 * The deposit for `rawB` of token B: the same deposit seen from the other box, so typing 0.0139 SOL deposits 0.0139 SOL, not a
 * figure that went B to A and back. propB is the typed amount; rawA is what the program will take of A (rounded up).
 * @param {bigint | null | undefined} rawB
 * @param {Reserves} reserves
 * @returns {Deposit | null}
 */
export function depositFromB(rawB, { rA, rB, lpS }) {
  if (rawB == null || rawB <= 0n || rB <= 0n || lpS <= 0n) return null;
  const lp = (rawB * lpS) / rB;
  if (lp <= 0n) return null;
  const needA = (lp * rA + lpS - 1n) / lpS, needB = (lp * rB + lpS - 1n) / lpS;
  const headA = (needA * DEPOSIT_HEADROOM_NUM) / DEN, headB = (rawB * DEPOSIT_HEADROOM_NUM) / DEN;
  return { rawA: needA, lp, propB: rawB, needA, needB, maxA: headA > needA ? headA : needA, maxB: headB > needB ? headB : needB, side: "B" };
}

/**
 * The two amounts the add preview shows. The typed side shows what was typed; the derived side shows what the program
 * will take (rounded up), never the floored figure, so "You deposit" matches the transaction.
 * @param {Deposit} d
 * @returns {{ a: bigint, b: bigint }} */
export function depositShown(d) {
  return d.side === "A" ? { a: d.rawA, b: d.needB } : { a: d.needA, b: d.propB };
}

/** The side that stops Max: "A" or "B" (the balance whose 1%-headroom limit one more unit would break); null when none/unknown.
 * @param {{ spendA: bigint | null, spendB: bigint | null, reserves: Reserves }} args
 * @returns {"A" | "B" | null} */
export function maxLimitedBy({ spendA, spendB, reserves }) {
  const m = maxDepositA({ spendA, spendB, reserves });
  if (!m || m <= 0n) return null;
  const over = depositFromA(m + 1n, reserves);
  if (!over) return null;
  if (spendA != null && over.maxA > spendA) return "A";
  if (spendB != null && over.maxB > spendB) return "B";
  return null;
}

/** The withdrawal of `rawLp` LP: what it returns, and the least it may return. null when it cannot be priced.
 * @param {bigint | null | undefined} rawLp
 * @param {Reserves} reserves
 * @returns {Withdrawal | null}
 */
export function withdrawalFor(rawLp, { rA, rB, lpS }) {
  if (rawLp == null || rawLp <= 0n || lpS <= 0n) return null;
  const outA = (rawLp * rA) / lpS, outB = (rawLp * rB) / lpS;
  return { rawLp, outA, outB, minA: (outA * WITHDRAW_FLOOR_NUM) / DEN, minB: (outB * WITHDRAW_FLOOR_NUM) / DEN };
}

/** The largest token-A deposit that BOTH balances cover at the pool ratio, headroom included
 *  (the deposit's maxA must fit spendA and its maxB must fit spendB). 0n when none does; null when a balance is unknown.
 *  Both inputs only grow with rawA, so a binary search over the real functions is exact. */
/**
 * @param {{ spendA: bigint | null, spendB: bigint | null, reserves: Reserves }} args
 * @returns {bigint | null}
 */
export function maxDepositA({ spendA, spendB, reserves }) {
  if (spendA == null || spendB == null) return null;
  const fits = (x) => { const d = depositFromA(x, reserves); return d !== null && d.maxA <= spendA && d.maxB <= spendB; };
  // Below the 1-LP threshold depositFromA is null, so fits() is false there: start the search at it.
  if (reserves.lpS <= 0n || reserves.rA <= 0n) return 0n;
  const t = (reserves.rA + reserves.lpS - 1n) / reserves.lpS;
  if (!fits(t)) return 0n;
  let lo = t, hi = spendA; // rawA <= maxA <= spendA
  while (lo < hi) {
    const mid = (lo + hi + 1n) / 2n;
    if (fits(mid)) lo = mid; else hi = mid - 1n;
  }
  return lo;
}

/** Which side of a deposit the wallet cannot cover: "A", "B" or null (covered, or a balance is unknown:
 *  an unread balance is never "insufficient"). It compares with what the deposit really takes, not with the 1% room the
 *  transaction's limit allows: a deposit below the balance is never called "insufficient". */
/** @param {{ deposit: Deposit | null, spendA: bigint | null, spendB: bigint | null }} args
 *  @returns {"A" | "B" | null} */
export function depositShortfall({ deposit, spendA, spendB }) {
  if (!deposit) return null;
  if (spendA != null && deposit.needA > spendA) return "A";
  if (spendB != null && deposit.needB > spendB) return "B";
  return null;
}

/**
 * The decision taken on a FRESH read of the pool, right before an add is sent.
 *   shown: the deposit the person reviewed (depositFromA on the numbers on screen).
 *   fresh: reserves { rA, rB, lpS } read again, or null when they could not be read.
 * Returns
 *   { kind: "stale" }                  no fresh numbers: send nothing
 *   { kind: "unpriced" }               the pool was read but cannot price this deposit now: send nothing
 *   { kind: "moved", fresh }           the deposit would now need more than the shown maxA / maxB: show `fresh`, send nothing
 *   { kind: "ok", fresh, lp, maxA, maxB }  send these: the fresh LP amount, the tighter of the shown and the fresh limits
 */
/** @param {{ shown: Deposit | null, fresh: Reserves | null }} args
 *  @returns {{ kind: "stale" } | { kind: "unpriced" } | { kind: "moved", fresh: Deposit } | { kind: "ok", fresh: Deposit, lp: bigint, maxA: bigint, maxB: bigint }} */
export function decideFreshDeposit({ shown, fresh }) {
  if (!shown || !fresh) return { kind: "stale" };
  const f = shown.side === "B" ? depositFromB(shown.propB, fresh) : depositFromA(shown.rawA, fresh);
  if (!f) return { kind: "unpriced" };
  // The program takes each token rounded UP (RoundDirection::Ceiling), so test what it will take, not the floored preview.
  const needA = (f.lp * fresh.rA + fresh.lpS - 1n) / fresh.lpS;
  const needB = (f.lp * fresh.rB + fresh.lpS - 1n) / fresh.lpS;
  if (needA > shown.maxA || needB > shown.maxB) return { kind: "moved", fresh: f };
  return { kind: "ok", fresh: f, lp: f.lp, maxA: f.maxA < shown.maxA ? f.maxA : shown.maxA, maxB: f.maxB < shown.maxB ? f.maxB : shown.maxB };
}

/**
 * The same for a remove. shown: withdrawalFor on the numbers on screen.
 * Returns { kind: "stale" } | { kind: "unpriced" } | { kind: "moved", fresh } (the pool would now return less than the shown minA / minB)
 *   | { kind: "ok", fresh, minA, minB } (the tighter, i.e. the higher, of the shown and the fresh minimum).
 */
/** @param {{ shown: Withdrawal | null, fresh: Reserves | null }} args
 *  @returns {{ kind: "stale" } | { kind: "unpriced" } | { kind: "moved", fresh: Withdrawal } | { kind: "ok", fresh: Withdrawal, minA: bigint, minB: bigint }} */
export function decideFreshWithdrawal({ shown, fresh }) {
  if (!shown || !fresh) return { kind: "stale" };
  const f = withdrawalFor(shown.rawLp, fresh);
  if (!f) return { kind: "unpriced" };
  if (f.outA < shown.minA || f.outB < shown.minB) return { kind: "moved", fresh: f };
  return { kind: "ok", fresh: f, minA: f.minA > shown.minA ? f.minA : shown.minA, minB: f.minB > shown.minB ? f.minB : shown.minB };
}

/**
 * Which token a "price moved" stop on a remove names: the side whose fresh payout fell below its shown minimum.
 * (A swap moves both reserves, so "the side that changed" would name A almost every time.)
 * @param {{ minA: bigint, minB: bigint }} shown @param {{ outA: bigint, outB: bigint }} fresh
 * @returns {"A" | "B"} */
export function movedRemoveSide(shown, fresh) {
  return fresh.outA < shown.minA ? "A" : "B";
}
