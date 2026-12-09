// rpc.mjs: the keeper's Solana reads and sends, through the app's shared router (lib/server/solanaRpc.mjs), so the keeper follows the
// same rules as the site and the indexer: a point read or a send (getAccountInfo, sendTransaction, ...) goes to the in-house node
// (SOLANA_RPC) first, then Helius, then QuickNode; a scan (getProgramAccounts, getSignaturesForAddress, ...) goes to the hosted endpoints only. The router also gives the per-upstream
// timeouts, the call caps and the URL scrubbing. Needs SOLANA_RPC_PAID in the environment (config.mjs refuses to start without it).
// Error text never carries a URL.
import { routedCall, scrubUrls, HOSTED_ONLY_KIND } from "../lib/server/solanaRpc.mjs";

// getTransaction reads a signature the hosted listing returned: the in-house node may not have it yet, or no longer, so it goes hosted only.
const HOSTED_METHODS = new Set(["getTransaction"]);

/**
 * @param {string} inHouseUrl the chain's Solana RPC (our own node), the router's in-house upstream: the first tier for point reads and sends, never used for a scan
 * @param {{ call?: typeof routedCall }} [opts] tests pass a fake router call
 * @returns {(method: string, params?: unknown[], timeoutMs?: number) => Promise<any>}
 */
export function createRpc(inHouseUrl, { call = routedCall } = {}) {
  return async function rpc(method, params = [], timeoutMs) {
    let text;
    try {
      const extra = { ...(timeoutMs ? { timeoutMs } : {}), ...(HOSTED_METHODS.has(method) ? { kind: HOSTED_ONLY_KIND } : {}) };
      ({ text } = await call(inHouseUrl, JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), Object.keys(extra).length ? extra : undefined));
    } catch (e) {
      throw new Error(scrubUrls(`${method}: ${e instanceof Error ? e.message : String(e)}`));
    }
    let body;
    try { body = JSON.parse(text); } catch { throw new Error(`${method}: the answer was not JSON`); }
    if (body.error) throw new Error(scrubUrls(`${method}: ${JSON.stringify(body.error).slice(0, 300)}`));
    return body.result;
  };
}
