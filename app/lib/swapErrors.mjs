// swapErrors.mjs — what the screen says when a swap fails, told truthfully.
// "Nothing moved" is only true when nothing was sent. The EVM lane may land one
// or more SETUP transactions (a token account) before the
// swap itself; if the swap then fails or is cancelled, the account setup did go
// through, and the text must say so while still saying no tokens were swapped.
// (Not named swapErrors.ts alongside; see txWait.mjs.)

// The noun the texts use: "swap" (default), "deposit" or "withdrawal" (liquidity, step 2), "creation" (a new pool).
const WORDS = {
  swap: { noun: "swap", done: "swapped" },
  deposit: { noun: "deposit", done: "deposited" },
  withdrawal: { noun: "withdrawal", done: "withdrawn" },
  // A pool create (simple or concentrated): it moves no token before the last step, so "no tokens were moved".
  creation: { noun: "pool creation", done: "moved" },
};
const wordsOf = (action) => WORDS[action] ?? WORDS.swap;

export const setupWentThrough = (action = "swap") => { const w = wordsOf(action); return `Your account setup went through; the ${w.noun} itself did not, so no tokens were ${w.done}.`; };
export const setupThenCancelled = (action = "swap") => { const w = wordsOf(action); return `Cancelled in your wallet. Your account setup went through; the ${w.noun} was not sent, so no tokens were ${w.done}.`; };
export const SETUP_WENT_THROUGH = setupWentThrough();
export const SETUP_THEN_CANCELLED = setupThenCancelled();
/** "The swap was not sent" / "The deposit was not sent": a failure before the main transaction, after setup landed. */
export const notSentText = (action = "swap") => `The ${wordsOf(action).noun} was not sent`;

/** `base` is the failure reason already cleaned up (txerror). Returns the text for the status box. */
export function failureText({ base, cancelled, setupLanded, action = "swap" }) {
  if (setupLanded > 0) return cancelled ? setupThenCancelled(action) : `${String(base).trim()} ${setupWentThrough(action)}`;
  return String(base);
}

/** The text for the journey strip. `message` is the status text from toTxStatus, which already tells the
 *  setup story when setup landed; "Nothing moved" is added only when nothing was sent. */
export function flowFailText({ message, cancelled, setupLanded }) {
  if (setupLanded > 0) return message;
  return cancelled ? "Cancelled in your wallet. Nothing moved." : `${message} Nothing moved.`;
}
