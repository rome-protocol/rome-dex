// ordersRoute.mjs — GET /api/orders?chain=<id>&owner=<base58>: the order accounts a wallet owns, read from the chain on the
// server. The browser's own RPC (/rpc) allows only a few cheap read methods and refuses getProgramAccounts, so the
// account-index read lives here, behind the routed Solana RPC (a scan goes to the hosted endpoints only, never to our node).
// No Next.js imports, so node --test can pin it.

import { isAddress } from "@solana/kit";
import { kindOf, routedCall, RpcRouteError } from "./solanaRpc.mjs";
import { ownerFilters } from "../orderDiscover.mjs";

/** A bad request (the owner is missing or is not an address): answered 400, never sent upstream. */
export class OrdersRequestError extends Error {
  constructor(message) { super(message); this.name = "OrdersRequestError"; }
}

/**
 * The order accounts (base58) the orders program holds for `owner`.
 * Throws OrdersRequestError for a bad owner, RpcRouteError when no upstream could answer, Error for a JSON-RPC error answer.
 * @param {{ inHouseUrl: string, ordersProgram: string | undefined, owner: unknown, call?: typeof routedCall, signal?: AbortSignal }} p
 * @returns {Promise<string[]>}
 */
export async function findOrderPdas({ inHouseUrl, ordersProgram, owner, call = routedCall, signal }) {
  if (!ordersProgram) throw new OrdersRequestError("orders are not set up on this chain");
  if (typeof owner !== "string" || !isAddress(owner)) throw new OrdersRequestError("owner must be a Solana address");
  const body = JSON.stringify({
    jsonrpc: "2.0", id: 1, method: "getProgramAccounts",
    params: [ordersProgram, { encoding: "base64", dataSlice: { offset: 0, length: 0 }, filters: ownerFilters(owner) }],
  });
  const { text } = await call(inHouseUrl, body, { signal, kind: kindOf(["getProgramAccounts"]) });
  let parsed;
  try { parsed = JSON.parse(text); } catch { throw new RpcRouteError("unavailable", "the Solana RPC answered something unreadable"); }
  if (parsed?.error) throw new RpcRouteError("unavailable", "the Solana RPC could not list the accounts");
  if (!Array.isArray(parsed?.result)) throw new RpcRouteError("unavailable", "the Solana RPC answered something unreadable");
  return parsed.result.map((r) => r?.pubkey).filter((k) => typeof k === "string");
}
