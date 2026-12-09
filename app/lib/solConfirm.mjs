// solConfirm.mjs — waiting for a Solana-wallet send to land. Pure: the RPC, the
// clock and the sleep are passed in, so node --test runs it on a fake clock.
// (Not named solConfirm.ts alongside; see txWait.mjs.)
//
// A signed transaction is sent again every 2 s (same bytes, so it can only land
// once) and its status is read every 400 ms, until one of four things:
//   confirmed   the network applied it
//   failed      the network ran it and it did not go through
//   expired     its blockhash passed and it never landed: it can no longer land
//   (still confirming is not an end: after 20 s the caller is told, and the wait goes on)
import { StillConfirmingError } from "./txWait.mjs";

export const POLL_MS = 400;
export const RESEND_MS = 2_000;
/** After this long without a result the screen says "still confirming" and shows the link. */
export const STILL_CONFIRMING_AFTER_MS = 20_000;

/** A blockhash lasts about 60-90 s. If the height still cannot be read well after that, stop waiting and say still confirming. */
export const GIVE_UP_AFTER_MS = 150_000;

export const EXPIRED_MESSAGE = "The transaction did not go through.";

/** Thrown when the blockhash ran out before the transaction landed: it did not go through and nothing moved. */
export class TxExpiredError extends Error {
  constructor(signature) {
    super(EXPIRED_MESSAGE);
    this.name = "TxExpiredError";
    this.signature = signature;
  }
}
export const isTxExpired = (e) => e?.name === "TxExpiredError";

/** One look at the network -> what to do next.
 *  `status` is a getSignatureStatuses entry or null; `blockHeight` is read BEFORE the status, so a null
 *  status at a height past the last valid one means the transaction is not in any block it could still reach. */
export function decideOutcome({ status, blockHeight, lastValidBlockHeight }) {
  const settled = status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized";
  // A failure seen only at "processed" can come from a fork that is dropped: it is not final, the wait goes on.
  if (status?.err && settled) return { kind: "failed", err: status.err };
  if (settled && !status.err) return { kind: "confirmed" };
  if (!status && blockHeight !== null && Number(blockHeight) > Number(lastValidBlockHeight)) return { kind: "expired" };
  return { kind: "pending" };
}

/**
 * Re-send and poll `signature` until it lands, fails or expires.
 * @param {object} a
 * @param {(method: string, params: unknown[]) => Promise<any>} a.rpc
 * @param {string} a.signature        from the first send
 * @param {string} a.wireBase64       the signed bytes, sent again as they are
 * @param {number} a.lastValidBlockHeight
 * @param {() => number} a.now        ms clock
 * @param {(ms: number) => Promise<void>} a.sleep
 * @param {(signature: string) => void} a.onStillConfirming  called once, after 20 s; the wait then goes on.
 * @returns {Promise<string>} the signature, once confirmed or finalized
 */
export async function waitForLanding({ rpc, signature, wireBase64, lastValidBlockHeight, now, sleep, onStillConfirming, pollMs = POLL_MS, resendMs = RESEND_MS, stillAfterMs = STILL_CONFIRMING_AFTER_MS }) {
  const start = now();
  let lastSend = start, told = false;
  // Height and status can come from different upstreams a slot or two apart, so one height past the last valid
  // one is not a verdict: it takes two height reads in a row (2 s apart) before the ledger look and the call.
  let expiredTicks = 0;
  for (;;) {
    await sleep(pollMs);
    const t = now();
    const resendDue = t - lastSend >= resendMs;
    let blockHeight = null;
    if (resendDue) {
      lastSend = t;
      // Same bytes, no preflight: a resend of a landed transaction is a no-op, and a refusal here is not news.
      rpc("sendTransaction", [wireBase64, { encoding: "base64", skipPreflight: true }]).catch(() => {});
      // The height is read only as often as the resend: it only has to notice an expiry within a couple of seconds.
      try { blockHeight = Number(await rpc("getBlockHeight", [{ commitment: "confirmed" }])); } catch { /* keep waiting */ }
    }
    let status = null, read = false;
    try {
      status = (await rpc("getSignatureStatuses", [[signature]]))?.value?.[0] ?? null;
      read = true;
    } catch { /* a failed read is not an answer: poll again */ }
    if (read) {
      const out = decideOutcome({ status, blockHeight, lastValidBlockHeight });
      if (out.kind === "confirmed") return signature;
      if (out.kind === "failed") throw new Error(`transaction failed: ${JSON.stringify(out.err)}`);
      if (blockHeight !== null) expiredTicks = out.kind === "expired" ? expiredTicks + 1 : 0;
      if (out.kind === "expired" && expiredTicks >= 2) {
        // One last look in the ledger itself before saying it did not land.
        let last = null, looked = false;
        try {
          last = (await rpc("getSignatureStatuses", [[signature], { searchTransactionHistory: true }]))?.value?.[0] ?? null;
          looked = true;
        } catch { /* no look, no change: the call below stands */ }
        const again = looked ? decideOutcome({ status: last, blockHeight, lastValidBlockHeight }) : { kind: "expired" };
        if (again.kind === "confirmed") return signature;
        if (again.kind === "failed") throw new Error(`transaction failed: ${JSON.stringify(again.err)}`);
        // In the ledger but not confirmed yet (or failed only at processed): keep waiting, it is not expired.
        if (!(last && again.kind === "pending")) throw new TxExpiredError(signature);
      }
    }
    if (now() - start >= GIVE_UP_AFTER_MS) throw new StillConfirmingError(signature);
    if (!told && now() - start >= stillAfterMs) {
      told = true;
      onStillConfirming(signature);
    }
  }
}

/**
 * waitForLanding for a caller with no screen listener. It tells the caller at 20 s by rejecting with
 * StillConfirmingError (the transaction was sent and may still land), and the loop keeps re-sending and
 * polling behind that until the transaction lands, fails or expires: a later result is swallowed, never an
 * unhandled rejection. With a listener it is waitForLanding itself.
 * @param {Omit<Parameters<typeof waitForLanding>[0], "onStillConfirming">} args  as waitForLanding, without onStillConfirming
 * @param {(signature: string) => void} [onStillConfirming]
 * @returns {Promise<string>}
 */
export function waitForLandingOrTellAt20s(args, onStillConfirming) {
  if (onStillConfirming) return waitForLanding({ ...args, onStillConfirming });
  return new Promise((resolve, reject) => {
    waitForLanding({ ...args, onStillConfirming: (s) => reject(new StillConfirmingError(s)) }).then(resolve, reject);
  });
}

/** A send answer that does not say the network refused the transaction: the bytes may have been forwarded
 *  (a timeout or an unreachable node after a forward) or the transaction already landed ("already been processed").
 *  Such a transaction is waited on by its signature, never reported as "nothing moved". A preflight refusal
 *  (a program error, an insufficient balance) is not matched. */
export function sendMayHaveLanded(e) {
  if (e?.name === "TypeError" || e?.name === "SyntaxError") return true; // fetch threw or the answer was not JSON: the request may have reached the node
  return /could not be reached|already been processed|already processed|timed? ?out|failed to fetch|network ?error/i.test(String(e?.message ?? ""));
}
