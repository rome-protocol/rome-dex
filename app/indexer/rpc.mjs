// rpc.mjs: the indexer's Solana reads, all through the routed RPC core (lib/server/solanaRpc.mjs). Point reads go to the in-house node first, then the
// hosted endpoints; scans (getProgramAccounts and the like) go to the hosted endpoints only and never to the in-house node; with no hosted setting the
// router fails a scan with one error naming the settings. The hosted endpoints hold the full history, so there is no ledger horizon to work around.
// What the history passes read (the finalized slot, signature pages, each transaction, and the account reads that carry minContextSlot) goes to
// the hosted endpoints only: their signatures can be newer than the in-house node or older than the day it keeps, and one pass must not mix sources.
// The 3-second pool snapshot (multipleAccounts) is the polled point read: the in-house node first.
// No other code in indexer/ talks to Solana.
import { routedCall, scrubUrls, HOSTED_ONLY_KIND } from "../lib/server/solanaRpc.mjs";
import { poolAccountFilters } from "./openPools.mjs";
import { clmmPoolFilters } from "../lib/clmmOpen.mjs";

const GPA_TIMEOUT_MS = 20_000; // a program listing is slower than a keyed read
const HOSTED = { kind: HOSTED_ONLY_KIND };

/**
 * @param {string} inHouseUrl the chain entry's solanaRpc (our own node), the router's first tier for the point reads below
 * @param {typeof routedCall} [call] tests pass a fake
 */
export function createIndexerRpc(inHouseUrl, call = routedCall) {
  async function request(method, params, extra) {
    const { text } = await (extra ? call(inHouseUrl, JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), extra) : call(inHouseUrl, JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })));
    const j = JSON.parse(text);
    if (j.error) throw new Error(scrubUrls(`${method}: ${JSON.stringify(j.error).slice(0, 200)}`));
    return j.result;
  }
  return {
    /** The finalized slot and its block time (the node's clock if the slot has no block time yet). */
    async finalized() {
      const slot = await request("getSlot", [{ commitment: "finalized" }], HOSTED);
      const time = await request("getBlockTime", [slot]).catch(() => null);
      return { slot, time: time ?? Math.floor(Date.now() / 1000) };
    },
    /**
     * Finalized signatures of an address, newest first, at most 1000 per call.
     * @param {string} address
     * @param {{ before?: string, until?: string, minContextSlot?: number, limit?: number }} [opts]
     *   minContextSlot: an upstream that has not reached this slot refuses, so a lagging answer is never taken for complete.
     */
    async signatures(address, { before, until, minContextSlot, limit = 1000 } = {}) {
      const config = { commitment: "finalized", limit, ...(before ? { before } : {}), ...(until ? { until } : {}), ...(minContextSlot ? { minContextSlot } : {}) };
      return request("getSignaturesForAddress", [address, config]);
    },
    /** One getMultipleAccounts read (at most 100 keys): the context slot and the raw account bytes in key order (null: no such account). */
    async multipleAccounts(keys) {
      const result = await request("getMultipleAccounts", [keys, { encoding: "base64", commitment: "confirmed" }]);
      const value = result?.value;
      if (!Array.isArray(value) || value.length !== keys.length) throw new Error("getMultipleAccounts: the answer does not match the keys asked for");
      return { slot: result.context.slot, accounts: value.map((v) => (v ? Buffer.from(v.data[0], "base64") : null)) };
    },
    /**
     * Like multipleAccounts, but each account also carries its owner program: { data, owner }, or null for no such account.
     * `minContextSlot`: an upstream that has not reached this slot refuses, so a lagging answer is never taken for "no such account".
     */
    async accountsInfo(keys, { minContextSlot } = {}) {
      const result = await request("getMultipleAccounts", [keys, { encoding: "base64", commitment: "confirmed", ...(minContextSlot ? { minContextSlot } : {}) }], minContextSlot ? HOSTED : undefined);
      const value = result?.value;
      if (!Array.isArray(value) || value.length !== keys.length) throw new Error("getMultipleAccounts: the answer does not match the keys asked for");
      return { slot: result.context.slot, accounts: value.map((v) => (v ? { data: Buffer.from(v.data[0], "base64"), owner: v.owner } : null)) };
    },
    /**
     * The addresses of every pool state of a dex program (open-pools discovery): one getProgramAccounts with dataSlice length 0, so
     * the answer carries no account data. `filters` are the account size and the version byte (indexer/openPools.mjs poolAccountFilters).
     */
    async poolAddresses(program) {
      const result = await request("getProgramAccounts", [program, { commitment: "confirmed", encoding: "base64", dataSlice: { offset: 0, length: 0 }, filters: poolAccountFilters(), withContext: true }], { timeoutMs: GPA_TIMEOUT_MS });
      if (!Array.isArray(result?.value)) throw new Error("getProgramAccounts: the answer has no value list");
      return { slot: result.context.slot, addresses: result.value.map((v) => v.pubkey) };
    },
    /** The addresses of every concentrated pool of the CLMM program (open-pools discovery): the same shape as poolAddresses, with the CLMM size and initialized-byte filters. */
    async clmmPoolAddresses(program) {
      const result = await request("getProgramAccounts", [program, { commitment: "confirmed", encoding: "base64", dataSlice: { offset: 0, length: 0 }, filters: clmmPoolFilters(), withContext: true }], { timeoutMs: GPA_TIMEOUT_MS });
      if (!Array.isArray(result?.value)) throw new Error("getProgramAccounts: the answer has no value list");
      return { slot: result.context.slot, addresses: result.value.map((v) => v.pubkey) };
    },
    /** One finalized transaction (v1 allowed), or null when Helius does not have it. */
    async transaction(signature) {
      return request("getTransaction", [signature, { commitment: "finalized", encoding: "jsonParsed", maxSupportedTransactionVersion: 1 }], HOSTED);
    },
  };
}
