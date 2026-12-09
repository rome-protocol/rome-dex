// txWait.mjs — pure decisions for waiting on an EVM-lane send.
// A send has three honest end states the screen must tell apart:
//   confirmed        the network applied it
//   failed           the network ran it and it did not go through (nothing moved)
//   still confirming we stopped waiting after a while; it may still land, so the
//                    screen links the transaction instead of saying it failed
// (Not named txWait.ts alongside: a .ts and a .mjs with one basename make the
// bundler pick the .mjs for extensionless imports.)

/** How long the screen waits for a confirmation before it says "still confirming". */
export const CONFIRM_TIMEOUT_MS = 60_000;

/** Thrown when the wait ran out. The transaction was sent and may still land. */
export class StillConfirmingError extends Error {
  constructor(txHash, setup = false) {
    super("Still confirming");
    this.name = "StillConfirmingError";
    this.txHash = txHash;
    /** True when the transaction is a setup step (account, approval), not the action itself. */
    this.setup = setup;
  }
}

/** Matched by name, not instanceof: the class can be bundled more than once. */
export function isStillConfirming(e) {
  return e?.name === "StillConfirmingError" && typeof e.txHash === "string" && e.txHash !== "";
}

/** Thrown when the network ran the transaction and it did not go through. */
export class TxFailedError extends Error {
  constructor(txHash) {
    super("The transaction failed on the network");
    this.name = "TxFailedError";
    this.txHash = txHash;
  }
}

/** A receipt that says the transaction did not go through (ethers: status 0). */
export function isFailedOnChain(e) {
  if (e?.name === "TxFailedError") return true;
  return e?.code === "CALL_EXCEPTION" && Boolean(e?.receipt);
}

/** How often the screen asks the chain whether the transaction landed. */
export const POLL_INTERVAL_MS = 400;
/** One poll never hangs longer than this, so a stuck request cannot outlast the wait. */
const POLL_REQUEST_TIMEOUT_MS = 5_000;

/**
 * Ask the chain's own EVM RPC for the receipt of `hash`. Resolves with the
 * receipt, or null when there is none yet or the poll itself failed (network
 * error, non-200, JSON-RPC error): the caller just polls again.
 */
async function pollReceipt(fetchFn, evmRpc, hash) {
  try {
    const res = await fetchFn(evmRpc, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionReceipt", params: [hash] }),
      signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(POLL_REQUEST_TIMEOUT_MS) : undefined,
    });
    if (!res || !res.ok) return null;
    const body = await res.json();
    if (!body || body.error) return null;
    return body.result ?? null;
  } catch {
    return null;
  }
}

/**
 * Wait for `hash` by polling eth_getTransactionReceipt on the chain's own RPC
 * every 400 ms, never through the wallet's provider (which only learns about
 * new blocks on its own slow polling). Returns when the receipt says it went
 * through; throws TxFailedError when it says it failed; throws
 * StillConfirmingError when `timeoutMs` ran out. A failed poll is not an error.
 * `deps` (fetch, sleep, now) are injectable for tests.
 * @param {string} hash
 * @param {string} evmRpc
 * @param {number} [timeoutMs]
 * @param {{fetch?: typeof fetch, sleep?: (ms:number)=>Promise<void>, now?: ()=>number}} [deps]
 */
export async function waitForReceipt(hash, evmRpc, timeoutMs = CONFIRM_TIMEOUT_MS, deps = {}) {
  const fetchFn = deps.fetch ?? ((...a) => globalThis.fetch(...a));
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const now = deps.now ?? (() => Date.now());
  const start = now();
  for (;;) {
    const receipt = await pollReceipt(fetchFn, evmRpc, hash);
    if (receipt) {
      if (receipt.status === "0x1" || receipt.status === 1) return receipt;
      if (receipt.status === "0x0" || receipt.status === 0) throw new TxFailedError(hash);
      // Any other status encoding: not a verdict, keep polling (ends as still confirming).
    }
    if (now() - start >= timeoutMs) throw new StillConfirmingError(hash);
    await sleep(POLL_INTERVAL_MS);
  }
}

/**
 * Send with an ethers JsonRpcSigner and wait for the result, all under one
 * timeout. `sendUncheckedTransaction` returns as soon as the wallet gives back
 * the hash; the wait then polls the chain's own RPC (`evmRpc`) for the receipt.
 * Resolves with the hash on success; throws StillConfirmingError / TxFailedError
 * otherwise.
 * @param {{ sendUncheckedTransaction(req: any): Promise<string> }} signer
 * @param {object} req
 * @param {string} evmRpc
 * @param {number} [timeoutMs]
 * @param {{fetch?: typeof fetch, sleep?: (ms:number)=>Promise<void>, now?: ()=>number}} [deps]
 */
export async function sendAndConfirm(signer, req, evmRpc, timeoutMs = CONFIRM_TIMEOUT_MS, deps = {}) {
  const hash = await signer.sendUncheckedTransaction(req);
  await waitForReceipt(hash, evmRpc, timeoutMs, deps);
  return hash;
}

/** Mark a still-confirming error as coming from a setup step, then rethrow it. */
export function markSetup(e) {
  if (isStillConfirming(e)) e.setup = true;
  return e;
}

/** Plain-words text for the three end states. */
export const CONFIRMING_TEXT =
  "Still confirming. This is taking longer than usual and it may still go through. Check the transaction link before you try again.";
export const SETUP_CONFIRMING_TEXT =
  "Account setup is still confirming. Your main transaction was not sent yet. Check the link, then try again.";

/** What the flow strip says when a flow stopped and gave no reason of its own. */
export const STOPPED_TEXT = "Stopped. Nothing moved.";
export function failedText(reason) {
  const r = String(reason ?? "").trim();
  // ethers' own generic phrase adds nothing for the person reading.
  const useful = r && !/^transaction execution reverted/i.test(r);
  return useful ? `Failed on the network. ${r}` : "Failed on the network.";
}
