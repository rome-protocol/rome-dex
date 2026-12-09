// orderDiscover.mjs — finding a wallet's orders on the chain (not only the ones this browser placed). Pure pieces.
//   The server reads getProgramAccounts with the owner filter (lib/server/ordersRoute.mjs, GET /api/orders: the browser's
//   own /rpc does not allow that method); the browser asks it in orders.ts (discoverOrders).
// (Not named orderDiscover.ts alongside; see txWait.mjs.)

/** Order account size (orders/src/state.rs) and the offsets the filter uses. */
export const ORDER_ACCOUNT_LEN = 230;
export const ORDER_OWNER_OFFSET = 3;

/** getProgramAccounts filters for "orders owned by `owner`" (base58). */
export function ownerFilters(owner) {
  return [{ dataSize: ORDER_ACCOUNT_LEN }, { memcmp: { offset: ORDER_OWNER_OFFSET, bytes: owner } }];
}

/** Union of PDA lists, first occurrence kept, order preserved. */
export function mergePdas(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) for (const k of list) if (!seen.has(k)) { seen.add(k); out.push(k); }
  return out;
}

/** The pool of an order in this chain's pool list (by the pool's swap-state address); undefined when the chain does not have it. */
export function poolOfOrder(orderPool, pools) {
  return pools.find((p) => String(p.swapState?.toBase58 ? p.swapState.toBase58() : p.swapState) === orderPool);
}
