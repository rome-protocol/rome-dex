// gasEstimate.mjs — pure gas-limit decision for an EVM-lane send.
// An estimate that fails is an error the person sees, and nothing is sent.
// There is NO fallback limit: sending with a huge guessed limit hides a
// transaction that would fail and makes the wallet show an absurd fee.
// (Not named gasEstimate.ts alongside; see txWait.mjs.)

export const ESTIMATE_MULTIPLIER_NUM = 13n; // x1.3 safety buffer
export const ESTIMATE_MULTIPLIER_DEN = 10n;
/** Upper bound on the limit we ask the wallet to sign. Above it we refuse; we never lower it. */
export const MAX_GAS_LIMIT = 300_000_000n;

/**
 * Remove RPC addresses (http, https, ws, wss) and API keys from text before it
 * is shown or logged. The proxy can echo the upstream address it called, key included.
 */
export function redactRpcUrls(s) {
  return String(s ?? "")
    .replace(/\b(?:https?|wss?):\/\/[^\s"'<>)]+/gi, "[rpc]")
    .replace(/api[-_]?key=[^&\s"']+/gi, "api-key=[redacted]");
}

/** Thrown when the network could not estimate; `detail` is the raw reason. */
export class GasEstimateError extends Error {
  constructor(detail) {
    super("Could not estimate the cost of this transaction");
    this.name = "GasEstimateError";
    // The proxy can echo the RPC address it called, including its key. Never keep it.
    this.detail = redactRpcUrls(detail);
  }
}

export function isGasEstimateError(e) {
  return e?.name === "GasEstimateError";
}

/** The pad of an exact-need call (the gas-to-lamports top-up): its estimate is lamports + 10,001 to the unit, so the
 *  limit is the estimate + this, not x1.3 (which on a 1 SOL fee would ask the wallet to hold 300 M gas more). */
export const EXACT_PAD_GAS = 100_000n;
/** Ceiling of a padded limit: the top-up converts about one gas per lamport, so a few SOL of fee is a few 1e9 gas.
 *  Keep in step with the off-chain cap on the pool creation fee (5 SOL): this ceiling refuses a create whose fee plus bootstrap tops
 *  up past about 9.97 SOL, so it only bites if that cap is ever raised above about 9 SOL. */
export const MAX_PADDED_GAS_LIMIT = 10_000_000_000n;

/** `est` is the JSON-RPC answer to eth_estimateGas: { result?, error? }. `opts.pad`: limit = estimate + pad
 *  (instead of x1.3), up to MAX_PADDED_GAS_LIMIT; only for a call whose gas is its estimate to the unit. */
export function gasLimitFromEstimate(est, opts = {}) {
  if (!est || est.error) {
    const m = est?.error?.message ?? (est?.error ? JSON.stringify(est.error) : "no answer from the network");
    throw new GasEstimateError(m);
  }
  let n;
  try {
    if (typeof est.result !== "string" || !/^0x[0-9a-fA-F]+$/.test(est.result)) throw new Error("bad value");
    n = BigInt(est.result);
  } catch {
    throw new GasEstimateError("the network returned an unreadable estimate");
  }
  if (n <= 0n) throw new GasEstimateError("the network returned an empty estimate");
  const padded = opts.pad != null;
  const scaled = padded ? n + opts.pad : (n * ESTIMATE_MULTIPLIER_NUM) / ESTIMATE_MULTIPLIER_DEN;
  // A limit below the network's own estimate would run out of gas on-chain and
  // the person would pay for a doomed send, so refuse instead of clamping.
  if (scaled > (padded ? MAX_PADDED_GAS_LIMIT : MAX_GAS_LIMIT)) throw new GasEstimateError("the estimate is above the limit this app will sign");
  return scaled;
}
