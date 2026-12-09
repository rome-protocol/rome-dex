// The rules behind POST /rpc: what a request may look like, which methods are allowed, and which
// transactions may be sent. The routing itself (point reads and sends go to the in-house node first, then helius, then quicknode; scans hosted only; caps) is solanaRpc.mjs; this file only
// decides whether a request goes upstream and how an answer is shaped. No Next.js imports, so node --test can pin it.
import { getTransactionDecoder, getCompiledTransactionMessageDecoder, getBase58Encoder, getBase64Encoder, isAddress } from "@solana/kit";
import { RpcRouteError, kindOf, routedCall, safeErrorMessage } from "./solanaRpc.mjs";
import { recordSend } from "./appMetrics.mjs";
import { TXV1_SIZE_LIMIT } from "../solTxV1.mjs";
import { CLASSIC_TOKEN_PROGRAM, TOKEN_ACCOUNT_SLICE } from "../tokenAccountsRead.mjs";

export const MAX_BODY_BYTES = 16 * 1024;
export const MAX_MULTIPLE_ACCOUNTS = 100;
export const ALLOWED_METHODS = Object.freeze([
  "getAccountInfo", "getMultipleAccounts", "getBalance", "getTokenAccountBalance", "getMinimumBalanceForRentExemption",
  "getLatestBlockhash", "getBlockHeight", "simulateTransaction", "sendTransaction", "getSignatureStatuses", "getRecentPrioritizationFees",
  "getTokenAccountsByOwner", // the Positions page reads a wallet's token accounts once, to find its LP in open pools: only with open-pools on, classic SPL, base64, 72-byte slice (tokenAccountsRefusal)
]);
const ALLOWED = new Set(ALLOWED_METHODS);
// The browser builds the same request from the same constants (lib/tokenAccountsRead.mjs).
export { TOKEN_ACCOUNT_SLICE };

/** Why a getTokenAccountsByOwner may not go upstream, or null: a valid owner, the classic token program as the filter, and exactly base64 with the 72-byte slice (plus a commitment). */
export function tokenAccountsRefusal(params) {
  if (!Array.isArray(params) || params.length !== 3) return "takes an owner, a program filter and options";
  const [owner, filter, opts] = params;
  if (typeof owner !== "string" || !isAddress(owner)) return "the owner is not an address";
  if (!filter || typeof filter !== "object" || Array.isArray(filter) || Object.keys(filter).length !== 1 || filter.programId !== CLASSIC_TOKEN_PROGRAM) return "only the classic token program can be asked for";
  if (!opts || typeof opts !== "object" || Array.isArray(opts)) return "the options are not an object";
  if (opts.encoding !== "base64") return "only base64 can be asked for";
  const s = opts.dataSlice;
  if (!s || typeof s !== "object" || s.offset !== TOKEN_ACCOUNT_SLICE.offset || s.length !== TOKEN_ACCOUNT_SLICE.length || Object.keys(s).length !== 2) return "only the 72-byte slice can be asked for";
  for (const [k, v] of Object.entries(opts)) {
    if (k === "commitment" ? typeof v !== "string" : k !== "encoding" && k !== "dataSlice") return "that option is not available";
  }
  return null;
}

// JSON-RPC error codes.
const PARSE_ERROR = -32700, INVALID_REQUEST = -32600, METHOD_NOT_FOUND = -32601, INVALID_PARAMS = -32602, INTERNAL_ERROR = -32603;

const rpcError = (id, code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
const reply = (status, body, headers = {}) => ({ status, body, headers });

// The longest text a real transaction can have: the largest wire is a v1 transaction. Anything longer is refused before
// decoding, so a huge string cannot tie up the server.
const MAX_ENCODED = Object.freeze({
  base64: 4 * Math.ceil(TXV1_SIZE_LIMIT / 3),
  base58: Math.ceil((TXV1_SIZE_LIMIT * Math.log(256)) / Math.log(58)) + 1,
});

const programsOf = new WeakMap(); // chains array -> its program set

/** Every program id the app itself sends to: all program fields in the served chain entries (the orders program included).
 *  The answer is kept per chains array: readChains() hands out the same array until it reloads chains.yaml, so a request does not
 *  walk the whole chain tree (and base58-check every program field) again.
 *  @returns {ReadonlySet<string>} one set shared by every request: never add to it */
export function sendablePrograms(chains) {
  const kept = programsOf.get(chains);
  if (kept) return kept;
  const found = new Set();
  const walk = (node, key) => {
    if (typeof node === "string") {
      if (/program/i.test(key) && key !== "romeEvmProgramId" && isAddress(node)) found.add(node);
    } else if (Array.isArray(node)) {
      for (const x of node) walk(x, key);
    } else if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node)) walk(v, k);
    }
  };
  for (const c of chains) walk(c, "");
  programsOf.set(chains, found);
  return found;
}

/**
 * The programs a wire transaction invokes (base64, or base58 when no encoding is named), or null if it does not decode.
 * A program that is only listed as an account does not count. Programs are always static accounts.
 */
export function transactionProgramIds(encoded, encoding) {
  try {
    if (typeof encoded !== "string" || encoded.length === 0 || encoded.length > MAX_ENCODED[encoding]) return null;
    const bytes = encoding === "base64" ? getBase64Encoder().encode(encoded) : getBase58Encoder().encode(encoded);
    const tx = getTransactionDecoder().decode(bytes);
    const m = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
    // v1 messages carry instructionHeaders; legacy and v0 carry instructions.
    const idx = m.instructionHeaders ? m.instructionHeaders.map((h) => h.programAccountIndex) : (m.instructions ?? []).map((i) => i.programAddressIndex);
    const ids = idx.map((i) => m.staticAccounts[i]);
    return ids.some((x) => typeof x !== "string") ? null : ids;
  } catch {
    return null;
  }
}

/** Why a sendTransaction may not go upstream, or null when it may.
 *  @param {unknown} params
 *  @param {ReadonlySet<string>} programs */
export function sendRefusal(params, programs) {
  const encoded = Array.isArray(params) ? params[0] : undefined;
  const opts = Array.isArray(params) ? params[1] : undefined;
  const encoding = opts && typeof opts === "object" && opts.encoding !== undefined ? opts.encoding : "base58";
  if (encoding !== "base58" && encoding !== "base64") return "unsupported transaction encoding";
  const invoked = transactionProgramIds(encoded, encoding);
  if (!invoked) return "the transaction could not be read";
  if (!invoked.some((k) => programs.has(k))) return "this transaction does not use a program of this app";
  return null;
}

/**
 * Reads a request body. Returns { request } on success or { reply } with the answer to give.
 * One JSON-RPC object only: a batch, a non-object or a body over the size limit is refused.
 */
export function parseRequest(bodyText) {
  if (Buffer.byteLength(bodyText, "utf8") > MAX_BODY_BYTES) return { reply: reply(413, rpcError(null, INVALID_REQUEST, "request is too large")) };
  let parsed;
  try { parsed = JSON.parse(bodyText); } catch { return { reply: reply(400, rpcError(null, PARSE_ERROR, "request is not valid JSON")) }; }
  if (Array.isArray(parsed)) return { reply: reply(400, rpcError(null, INVALID_REQUEST, "batch requests are not accepted")) };
  if (!parsed || typeof parsed !== "object") return { reply: reply(400, rpcError(null, INVALID_REQUEST, "request must be one JSON-RPC object")) };
  const id = typeof parsed.id === "string" || typeof parsed.id === "number" ? parsed.id : null;
  if (typeof parsed.method !== "string") return { reply: reply(400, rpcError(id, INVALID_REQUEST, "request has no method")) };
  if (parsed.params !== undefined && !Array.isArray(parsed.params)) return { reply: reply(400, rpcError(id, INVALID_PARAMS, "params must be a list")) };
  return { request: { id, method: parsed.method, params: parsed.params ?? [] } };
}

// A metrics fault never fails a request.
function safeRecord(report, outcome, upstream) {
  try { if (upstream === undefined) report(outcome); else report(outcome, upstream); } catch { /* ignored */ }
}

/**
 * Answers one /rpc request body for one chain.
 * sendTransaction outcomes go to `record(outcome, upstream)` (metrics): "sent" (with the answering upstream; an
 * upstream answered, including a JSON-RPC error answer such as a failed preflight or an expired blockhash, which the
 * per-attempt rome_dex_solana_rpc_errors_total{kind="send",reason="json_rpc_error"} shows),
 * "refused_relay_rule" (the transaction does not use this app's programs, or cannot be read), "refused_request_rules"
 * (the body was refused before its method was known and it names sendTransaction: too large for parseRequest, not JSON,
 * a batch, bad params; a 413 from the route itself is counted only in its status class) and "failed" (no upstream answered; also a caller that went away mid-send). Other refusals show in the /rpc route's status counts.
 * `holdingsOn` lets getTokenAccountsByOwner through (the open-pools switch serves); off, the method is not available, as before.
 * @param {{ bodyText: string, inHouseUrl: string, programs: ReadonlySet<string>, call?: typeof routedCall, signal?: AbortSignal, record?: (outcome: string, upstream?: string) => void, holdingsOn?: boolean }} a
 * @returns {Promise<{ status: number, body: object | string, headers: Record<string, string> }>} `body` is a JSON-RPC
 *   error object, or the upstream's own answer as text.
 */
export async function handleRpc({ bodyText, inHouseUrl, programs, call = routedCall, signal, record: report = recordSend, holdingsOn = false }) {
  const parsed = parseRequest(bodyText);
  if (parsed.reply) {
    if (bodyText.includes("sendTransaction")) safeRecord(report, "refused_request_rules");
    return parsed.reply;
  }
  const { id, method, params } = parsed.request;
  if (!ALLOWED.has(method)) return reply(200, rpcError(id, METHOD_NOT_FOUND, `method ${scrubMethod(method)} is not available here`));
  if (method === "getMultipleAccounts") {
    const keys = params[0];
    if (!Array.isArray(keys) || keys.length > MAX_MULTIPLE_ACCOUNTS) return reply(200, rpcError(id, INVALID_PARAMS, `getMultipleAccounts takes at most ${MAX_MULTIPLE_ACCOUNTS} keys`));
  }
  if (method === "getTokenAccountsByOwner") {
    // Only while the open-pools switch serves (the Positions page is its only reader): off, the relay does what it did before.
    if (!holdingsOn) return reply(200, rpcError(id, METHOD_NOT_FOUND, `method ${scrubMethod(method)} is not available here`));
    const why = tokenAccountsRefusal(params);
    if (why) return reply(200, rpcError(id, INVALID_PARAMS, `getTokenAccountsByOwner refused: ${why}`));
  }
  if (method === "sendTransaction") {
    const why = sendRefusal(params, programs);
    if (why) { safeRecord(report, "refused_relay_rule"); return reply(200, rpcError(id, INVALID_PARAMS, `transaction refused: ${why}`)); }
  }
  const isSend = method === "sendTransaction";
  // Only the JSON body goes upstream: rebuilt from the four fields, never the client's headers or extra fields.
  const upstreamBody = JSON.stringify({ jsonrpc: "2.0", id, method, params });
  try {
    // This request already knows its method: the router takes the kind as a hint and checks any claim of a send or of in-house against the body.
    const { text, upstream } = await call(inHouseUrl, upstreamBody, { signal, kind: kindOf([method]) });
    if (isSend) safeRecord(report, "sent", upstream);
    return reply(200, text);
  } catch (e) {
    if (isSend) safeRecord(report, "failed");
    if (e instanceof RpcRouteError && e.code === "busy") return reply(429, rpcError(id, INTERNAL_ERROR, "the Solana RPC is busy, try again in a moment"), { "retry-after": "1" });
    if (e instanceof RpcRouteError) return reply(502, rpcError(id, INTERNAL_ERROR, "the Solana RPC could not be reached"));
    return reply(502, rpcError(id, INTERNAL_ERROR, `the Solana RPC failed: ${safeErrorMessage(e)}`));
  }
}

// A method name comes from the caller: keep it short and printable before echoing it back.
const scrubMethod = (m) => JSON.stringify(m.slice(0, 40));
