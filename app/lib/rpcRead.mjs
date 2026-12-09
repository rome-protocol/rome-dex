// rpcRead.mjs — pure helpers that keep "the read failed" apart from "it does
// not exist". A failed read must never be shown as a zero balance or a missing
// pool: the person would act on something untrue.
// (Not named rpcRead.ts alongside; see txWait.mjs.)

/** The network could not answer the read (not a statement about the account). */
export class RpcReadError extends Error {
  constructor(detail) {
    super("The read failed");
    this.name = "RpcReadError";
    this.detail = String(detail ?? "");
  }
}

/** The read worked and the account is not there. */
export class AccountMissingError extends Error {
  constructor(what) {
    super(`${what ?? "The account"} does not exist`);
    this.name = "AccountMissingError";
  }
}

export const isRpcReadError = (e) => e?.name === "RpcReadError";
export const isAccountMissing = (e) => e?.name === "AccountMissingError";

// Solana answers an unknown token account with this JSON-RPC error. It is a
// real "nothing there" (balance 0), unlike a timeout or a 5xx.
const NO_ACCOUNT = /could not find account|account not found/i;

/** getTokenAccountBalance answer -> { ok:true, amount: bigint } | { ok:false }.
 *  A token account that does not exist is a genuine zero. Anything else that is
 *  not a clean answer is a failed read. */
export function parseTokenBalance(httpOk, body) {
  if (body?.error) {
    return NO_ACCOUNT.test(String(body.error.message ?? "")) ? { ok: true, amount: 0n } : { ok: false };
  }
  if (!httpOk) return { ok: false };
  const amount = body?.result?.value?.amount;
  if (typeof amount === "string" && /^\d+$/.test(amount)) return { ok: true, amount: BigInt(amount) };
  return { ok: false };
}

/** getAccountInfo (base64) answer ->
 *  { kind:"found", data: Uint8Array } | { kind:"missing" } | { kind:"error" }. */
export function parseAccountData(httpOk, body) {
  if (!httpOk || body?.error || !body?.result || !("value" in body.result)) return { kind: "error" };
  const val = body.result.value;
  if (val === null) return { kind: "missing" };
  const b64 = val?.data?.[0];
  if (typeof b64 !== "string") return { kind: "error" };
  return { kind: "found", data: Uint8Array.from(Buffer.from(b64, "base64")) };
}

/** Plain words for the screen. `what` reads like "This pool" or "The farm". */
export function readErrorText(e, what) {
  if (isAccountMissing(e)) return `${what} does not exist on this chain.`;
  if (isRpcReadError(e)) {
    return `${what} could not be read right now. This is a network problem, not a missing account. It will refresh on its own.`;
  }
  return `${what} could not be shown right now.`;
}

/** Plain words for a balance that could not be read. */
export const BALANCE_UNREADABLE_TEXT = "Your balance could not be read right now. It will refresh on its own.";
