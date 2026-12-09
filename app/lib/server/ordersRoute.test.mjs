import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { createRouter, RpcRouteError } from "./solanaRpc.mjs";
import { ALLOWED_METHODS } from "./rpcRoute.mjs";
import { findOrderPdas, OrdersRequestError } from "./ordersRoute.mjs";
import { ORDER_ACCOUNT_LEN } from "../orderDiscover.mjs";

const OWNER = Keypair.generate().publicKey.toBase58();
const ORDERS = Keypair.generate().publicKey.toBase58(); // the chain's orders program, from its chains.yaml entry
const INHOUSE = "https://inhouse.example/";
const PAID = "https://paid.example/?api-key=SECRET123";

function harness(handlers) {
  const calls = [];
  const fakeFetch = async (url, init) => {
    const host = new URL(url).host;
    const body = JSON.parse(init.body);
    calls.push({ host, body });
    return handlers[host](body);
  };
  return { calls, call: createRouter({ fetch: fakeFetch, env: { SOLANA_RPC_PAID: PAID }, log: () => {} }).call };
}
const ok = (result) => () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });

test("asks the orders program for the owner's accounts, owner-filtered, paid endpoint first (an indexed read)", async () => {
  const h = harness({ "paid.example": ok([{ pubkey: "ORD1" }, { pubkey: "ORD2" }]), "inhouse.example": ok([]) });
  const pdas = await findOrderPdas({ inHouseUrl: INHOUSE, ordersProgram: ORDERS, owner: OWNER, call: h.call });
  assert.deepEqual(pdas, ["ORD1", "ORD2"]);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].host, "paid.example");
  const { method, params } = h.calls[0].body;
  assert.equal(method, "getProgramAccounts");
  assert.equal(params[0], ORDERS, "the chain's own orders program is the one scanned");
  assert.deepEqual(params[1].filters, [{ dataSize: ORDER_ACCOUNT_LEN }, { memcmp: { offset: 3, bytes: OWNER } }]);
  assert.deepEqual(params[1].dataSlice, { offset: 0, length: 0 });
});

test("a missing or malformed owner is refused before any upstream call", async () => {
  const h = harness({ "paid.example": ok([]), "inhouse.example": ok([]) });
  for (const owner of [null, undefined, "", "not-an-address", 42]) {
    await assert.rejects(findOrderPdas({ inHouseUrl: INHOUSE, ordersProgram: ORDERS, owner, call: h.call }), OrdersRequestError);
  }
  assert.deepEqual(h.calls, []);
});

test("a JSON-RPC error answer or an unreadable answer is a failed read, never an empty list", async () => {
  const err = () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32601, message: "method not found" } }), { status: 200 });
  const h = harness({ "paid.example": err, "inhouse.example": err });
  await assert.rejects(findOrderPdas({ inHouseUrl: INHOUSE, ordersProgram: ORDERS, owner: OWNER, call: h.call }), RpcRouteError);
  const odd = harness({ "paid.example": () => new Response("<html>", { status: 200 }), "inhouse.example": () => new Response("<html>", { status: 200 }) });
  await assert.rejects(findOrderPdas({ inHouseUrl: INHOUSE, ordersProgram: ORDERS, owner: OWNER, call: odd.call }));
});

test("every method the browser sends for orders (ordersOfWallet, readOrders, the order account reads) is one /rpc allows", () => {
  const src = readFileSync(new URL("../orders.ts", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, ""); // code only
  // The browser-side reads of lib/orders.ts go through web3.js's Connection (solanaRpc) or the local rpc() helper.
  assert.doesNotMatch(src, /getProgramAccounts|getSignaturesForAddress|getTransaction\b/, "the account-index read is made on the server (/api/orders)");
  const used = new Set([...src.matchAll(/\bconn\.(get\w+)\(/g)].map((m) => m[1]));
  const asRpc = { getMultipleAccountsInfo: "getMultipleAccounts", getBalance: "getBalance", getAccountInfo: "getAccountInfo", getMinimumBalanceForRentExemption: "getMinimumBalanceForRentExemption" };
  for (const name of used) assert.ok(asRpc[name], `unexpected Connection read ${name}`);
  for (const name of used) assert.ok(ALLOWED_METHODS.includes(asRpc[name]), `${name} is not an allowed /rpc method`);
  const direct = [...src.matchAll(/\brpc<[^>]*>\([^,]+,\s*"(\w+)"/g)].map((m) => m[1]);
  for (const m of direct) assert.ok(ALLOWED_METHODS.includes(m), `${m} is not an allowed /rpc method`);
});

test("a chain with no orders program is refused before any upstream call", async () => {
  const h = harness({ "paid.example": ok([]), "inhouse.example": ok([]) });
  await assert.rejects(findOrderPdas({ inHouseUrl: INHOUSE, ordersProgram: undefined, owner: OWNER, call: h.call }), (e) => e instanceof OrdersRequestError && /orders/.test(e.message));
  assert.equal(h.calls.length, 0);
});
