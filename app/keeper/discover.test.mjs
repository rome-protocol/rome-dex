// The keeper's discovery with a stub RPC over several passes: getProgramAccounts once at start, then only the orders program's
// new signatures and one getMultipleAccounts for the known orders.
import assert from "node:assert/strict";
import test from "node:test";
import { PublicKey } from "@solana/web3.js";
import { createDiscovery } from "./discover.mjs";
import { ORDER_LEN } from "./orders.mjs";
import { createRpc } from "./rpc.mjs";
import { HOSTED_ONLY_KIND } from "../lib/server/solanaRpc.mjs";

const key = (n) => new PublicKey(Buffer.alloc(32, n)).toBase58();
const ORDERS_PROGRAM = key(60); // the chain's orders program, as chains.yaml names it
const orderBytes = (status = 0) => { const b = Buffer.alloc(ORDER_LEN); b[0] = 1; b[2] = status; return b; };
const b64 = (b) => [b.toString("base64"), "base64"];

/** A chain with an orders program: accounts (key -> data, or deleted), the program's signatures (newest first) and the transactions. Counts every call. */
function fakeChain({ gpaFails = false } = {}) {
  const accounts = new Map();
  const sigs = []; // newest first: { signature, slot, err }
  const txs = new Map();
  const calls = [];
  const all = []; // every call, never cleared
  let slot = 100;
  const create = (k, status = 0) => { accounts.set(k, orderBytes(status)); touch(k); };
  const touch = (k, program = ORDERS_PROGRAM) => {
    slot += 1;
    const signature = `sig${slot}`;
    sigs.unshift({ signature, slot, err: null });
    txs.set(signature, { slot, transaction: { message: { instructions: [{ programId: program, accounts: [k] }] } }, meta: { innerInstructions: [] } });
  };
  const close = (k) => { accounts.delete(k); touch(k); };
  const rpc = async (method, params = []) => {
    calls.push(method); all.push(method);
    if (method === "getProgramAccounts") {
      if (gpaFails) throw new Error("getProgramAccounts: not available");
      const value = [...accounts].filter(([, d]) => d[2] === 0).map(([pubkey, d]) => ({ pubkey, account: { data: b64(d) } }));
      return { context: { slot }, value };
    }
    if (method === "getSignaturesForAddress") {
      const { limit = 1000, until, before } = params[1] ?? {};
      let list = sigs.slice();
      if (before) list = list.slice(list.findIndex((s) => s.signature === before) + 1);
      if (until) { const i = list.findIndex((s) => s.signature === until); if (i >= 0) list = list.slice(0, i); }
      return list.slice(0, limit);
    }
    if (method === "getTransaction") return txs.get(params[0]) ?? null;
    if (method === "getMultipleAccounts") {
      return { context: { slot }, value: params[0].map((k) => (accounts.has(k) ? { owner: ORDERS_PROGRAM, data: b64(accounts.get(k)) } : null)) };
    }
    throw new Error(`unexpected ${method}`);
  };
  return { rpc, calls, create, touch, close, accounts, count: (m) => calls.filter((c) => c === m).length, total: (m) => all.filter((c) => c === m).length };
}

test("getProgramAccounts runs once, at the start; later passes read only new signatures and the known orders, and still find a new order and drop a closed one", async () => {
  const c = fakeChain();
  c.create(key(1)); c.create(key(2));
  const open = createDiscovery(c.rpc, () => {}, ORDERS_PROGRAM);
  assert.deepEqual((await open()).map((o) => o.key).sort(), [key(1), key(2)].sort());
  assert.equal(c.count("getProgramAccounts"), 1);

  c.calls.length = 0;
  assert.equal((await open()).length, 2); // a quiet pass
  assert.deepEqual(c.calls, ["getSignaturesForAddress", "getMultipleAccounts"]); // one signatures call, no transaction, one read of the known orders

  c.create(key(3)); // a new order
  c.calls.length = 0;
  assert.deepEqual((await open()).map((o) => o.key).sort(), [key(1), key(2), key(3)].sort());
  assert.deepEqual(c.calls, ["getSignaturesForAddress", "getTransaction", "getMultipleAccounts"]);

  c.close(key(2)); // a closed order
  assert.deepEqual((await open()).map((o) => o.key).sort(), [key(1), key(3)].sort());

  for (let i = 0; i < 5; i++) await open();
  assert.equal(c.total("getProgramAccounts"), 1); // never again over all the passes
  assert.equal(c.total("getSignaturesForAddress"), 9); // the anchor at start, then one per pass (8 passes)
  assert.equal(c.total("getMultipleAccounts"), 8);
});

test("an order that left the open status is dropped from the known set, and a transaction naming it brings it back to be read again", async () => {
  const c = fakeChain();
  c.create(key(1));
  const open = createDiscovery(c.rpc, () => {}, ORDERS_PROGRAM);
  assert.equal((await open()).length, 1);
  c.accounts.set(key(1), orderBytes(1)); // filled, account kept
  c.touch(key(1));
  assert.equal((await open()).length, 0);
  c.calls.length = 0;
  assert.equal((await open()).length, 0);
  assert.equal(c.count("getMultipleAccounts"), 0); // nothing known any more: no read at all
});

test("an order named by a transaction but not yet seen by a lagging node is kept, and found when the node has caught up", async () => {
  const c = fakeChain();
  let lag = false;
  const rpc = async (m, p) => { const r = await c.rpc(m, p); if (m === "getMultipleAccounts" && lag) { r.context.slot = 1; r.value = r.value.map(() => null); } return r; };
  const open = createDiscovery(rpc, () => {}, ORDERS_PROGRAM);
  await open();
  c.create(key(7));
  lag = true;
  assert.equal((await open()).length, 0); // not seen yet, but not forgotten
  lag = false;
  assert.equal((await open()).length, 1);
});

test("when getProgramAccounts is not available at the start the keeper walks the program's signatures, once, and then reads only new ones", async () => {
  const c = fakeChain({ gpaFails: true });
  c.create(key(1)); c.create(key(2));
  const logs = [];
  const open = createDiscovery(c.rpc, (l) => logs.push(l), ORDERS_PROGRAM);
  assert.equal((await open()).length, 2);
  assert.match(logs[0], /getProgramAccounts is not available/);
  assert.equal(c.count("getTransaction"), 2);
  c.calls.length = 0;
  c.create(key(3));
  assert.equal((await open()).length, 3);
  assert.equal(c.count("getProgramAccounts"), 0); // not asked again
  assert.equal(c.count("getTransaction"), 1);
});

test("the keeper's rpc sends every method through the router with the in-house node's address, a per-call timeout, and no URL in an error", async () => {
  const seen = [];
  const call = async (url, body, extra) => { seen.push({ url, method: JSON.parse(body).method, extra }); return { text: JSON.stringify({ jsonrpc: "2.0", id: 1, result: 7 }), upstream: "helius" }; };
  const rpc = createRpc("https://inhouse.example/", { call });
  assert.equal(await rpc("getProgramAccounts", ["p"], 20_000), 7);
  assert.equal(await rpc("getSlot"), 7);
  assert.equal(await rpc("getTransaction", ["sig"]), 7);
  assert.deepEqual(seen, [
    { url: "https://inhouse.example/", method: "getProgramAccounts", extra: { timeoutMs: 20_000 } },
    { url: "https://inhouse.example/", method: "getSlot", extra: undefined },
    { url: "https://inhouse.example/", method: "getTransaction", extra: { kind: HOSTED_ONLY_KIND } }, // a signature from the hosted listing: the in-house node may not have it
  ]);
  const failing = createRpc("https://inhouse.example/", { call: async () => { throw new Error("Solana RPC unavailable: helius failed (https://paid.example/?api-key=SECRET123)"); } });
  await assert.rejects(failing("getSlot"), (e) => !/paid\.example|SECRET123/.test(e.message) && /getSlot: Solana RPC unavailable/.test(e.message));
  const refused = createRpc("https://inhouse.example/", { call: async () => ({ text: JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "bad" } }) }) });
  await assert.rejects(refused("getSlot"), /getSlot: .*-32602/);
});

/** Keeps the finalized and the confirmed view apart: a getProgramAccounts that does not ask for "confirmed" does not see the accounts in `unfinalized`, and answers from an older slot. */
function twoViews(c, unfinalized) {
  return async (method, params) => {
    const r = await c.rpc(method, params);
    if (method === "getProgramAccounts" && params[1]?.commitment !== "confirmed") {
      r.value = r.value.filter((v) => !unfinalized.has(v.pubkey));
      r.context.slot -= 32;
    }
    return r;
  };
}

test("an order confirmed just before the keeper starts, not yet finalized, is found by the scan at start and kept", async () => {
  const c = fakeChain();
  c.create(key(1));
  c.create(key(2)); // confirmed a moment ago: the finalized view does not have it yet
  const views = twoViews(c, new Set([key(2)]));
  const asked = [];
  const rpc = async (m, p, t) => { if (m === "getProgramAccounts") asked.push(p[1].commitment); return views(m, p, t); };
  const open = createDiscovery(rpc, () => {}, ORDERS_PROGRAM);
  assert.deepEqual((await open()).map((o) => o.key).sort(), [key(1), key(2)].sort());
  assert.deepEqual(asked, ["confirmed"]);
  for (let i = 0; i < 3; i++) assert.deepEqual((await open()).map((o) => o.key).sort(), [key(1), key(2)].sort()); // later passes keep it
  assert.equal(c.total("getProgramAccounts"), 1);
});

test("a scan from before the anchor's slot is read once more, and when it is still behind the keeper walks the signatures instead", async () => {
  const lagFor = (times) => {
    const c = fakeChain();
    c.create(key(1)); c.create(key(2));
    let left = times;
    const rpc = async (m, p) => { const r = await c.rpc(m, p); if (m === "getProgramAccounts" && left-- > 0) { r.context.slot = 1; r.value = r.value.slice(0, 1); } return r; };
    return { c, rpc };
  };
  // behind once: the second read is the answer, and it is the only scan used
  let { c, rpc } = lagFor(1);
  let logs = [];
  let open = createDiscovery(rpc, (l) => logs.push(l), ORDERS_PROGRAM);
  assert.equal((await open()).length, 2);
  assert.equal(c.total("getProgramAccounts"), 2);
  assert.equal(c.total("getTransaction"), 0);
  assert.equal(logs.length, 0);
  // behind twice: the half-seen scan is not used; the signature walk finds both orders
  ({ c, rpc } = lagFor(2));
  logs = [];
  open = createDiscovery(rpc, (l) => logs.push(l), ORDERS_PROGRAM);
  assert.deepEqual((await open()).map((o) => o.key).sort(), [key(1), key(2)].sort());
  assert.equal(c.total("getProgramAccounts"), 2);
  assert.equal(c.total("getTransaction"), 2);
  assert.match(logs[0], /before the newest signature/);
});
