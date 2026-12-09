// liqLabels.mjs — pure helpers for the liquidity panel's button text and price line.
//   * the button always says why it cannot be pressed ("Enter an amount", "Insufficient X", ...);
//   * the pool price line ("1 USDC = 0.005 SOL"): the price the deposit uses.
// ("Insufficient X" and its checks stay in lib/liqCheck.mjs; this only chooses the text.)

/**
 * The text of the Add button.
 *   noWallet: no wallet connected (the button then opens the wallet chooser)
 *   busy: a send is running
 *   shortSide: "A" | "B" | null (depositShortfall)
 *   typedNonZero: the fields hold a digit 1-9 (so a zero or "." means nothing was entered)
 *   hasDeposit: the deposit could be priced (depositFromA is not null)
 *   poolPriced: the pool has reserves and LP supply
 * @returns {string}
 */
export function addButtonLabel({ noWallet, busy, shortSide, symA, symB, typedNonZero, hasDeposit, poolPriced }) {
  if (noWallet) return "Connect wallet";
  if (busy) return "Adding…";
  if (shortSide) return `Insufficient ${shortSide === "A" ? symA : symB}`;
  if (hasDeposit) return "Add liquidity";
  if (!poolPriced) return "Pool has no liquidity yet";
  if (!typedNonZero) return "Enter an amount";
  return "Amount too small";
}

/**
 * The text of the Remove button.
 *   lpShort: more LP than the wallet holds
 *   hasWithdrawal: the withdrawal could be priced (withdrawalFor is not null)
 *   dust: the amount cannot be split over the LP accounts without a slice that pays 0 of a token (lib/lpHolding.mjs planWithdrawal)
 * @returns {string}
 */
export function removeButtonLabel({ noWallet, busy, lpShort, typedNonZero, hasWithdrawal, poolPriced, dust }) {
  if (noWallet) return "Connect wallet";
  if (busy) return "Removing…";
  if (lpShort) return "Insufficient LP";
  if (hasWithdrawal && dust) return "Amount too small";
  if (hasWithdrawal) return "Remove liquidity";
  if (!poolPriced) return "Pool has no liquidity yet";
  if (!typedNonZero) return "Enter an amount";
  return "Amount too small";
}

/** True when a text that parses as a number holds a digit 1-9: "0", "0.00" and "." mean nothing was entered; "1.2.3" is not a number. */
export function hasNonZeroDigit(...texts) {
  return texts.some((t) => typeof t === "string" && /^\d*\.?\d*$/.test(t) && /[1-9]/.test(t));
}

/** Short price text, 4 significant digits: 200 -> "200", 0.005 -> "0.005", 0.0033333 -> "0.003333", 1234.5678 -> "1,234.57". */
export function fmtPrice(v) {
  if (!Number.isFinite(v) || v <= 0) return null;
  if (v >= 1000) return v.toLocaleString("en-US", { maximumFractionDigits: 2 });
  const trim = (t) => (t.includes(".") ? t.replace(/\.?0+$/, "") : t);
  if (v >= 1) return trim(v.toFixed(4));
  const frac = Math.min(4 - 1 - Math.floor(Math.log10(v)), 20);
  return trim(v.toFixed(frac));
}

/**
 * The pool price the deposit uses: "1 A = x B" at the pool's reserve ratio. null when the pool has no reserves.
 * @param {{ rA: bigint, rB: bigint }} reserves  raw reserves
 * @returns {{ perA: string, perB: string } | null}
 *   perA: price of one A in B; perB: price of one B in A (display text, no symbols)
 */
export function poolPrice({ rA, rB }, decA, decB) {
  if (rA <= 0n || rB <= 0n) return null;
  const bPerA = (Number(rB) / 10 ** decB) / (Number(rA) / 10 ** decA);
  const perA = fmtPrice(bPerA), perB = fmtPrice(1 / bPerA);
  if (perA === null || perB === null) return null;
  return { perA, perB };
}
