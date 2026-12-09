// The indexer's RPC wrapper with a fake routedCall. The 3-second pool snapshot is one router call with no routing hint (the in-house node first); the history
// passes (finalized slot, a transaction, an account read with minContextSlot) ask for the hosted endpoints only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createIndexerRpc } from "./rpc.mjs";
import { RpcRouteError, HOSTED_ONLY_KIND, kindOf } from "../lib/server/solanaRpc.mjs";
import { syncPool } from "./sync.mjs";
import { createMemoryStore } from "./store.mjs";
import { fixture, POOL30 } from "./helpers.mjs";

const answer = (result) => async () => ({ text: JSON.stringify({ jsonrpc: "2.0", id: 1, result }), upstream: "helius" });

test("a listing is one getSignaturesForAddress call with the page options, and no per-call routing option", async () => {
  const seen = [];
  const call = async (_url, body, extra) => { seen.push({ body: JSON.parse(body), extra }); return answer([{ signature: "s" }])(); };
  const rpc = createIndexerRpc("http://inhouse.invalid", call);
  assert.deepEqual(await rpc.signatures("pool", { before: "b", until: "u", minContextSlot: 7, limit: 5 }), [{ signature: "s" }]);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].body.method, "getSignaturesForAddress");
  assert.deepEqual(seen[0].body.params, ["pool", { commitment: "finalized", limit: 5, before: "b", until: "u", minContextSlot: 7 }]);
  assert.equal(seen[0].extra, undefined);
});

test("a read the router could not get answered (Helius down, busy, or not configured) is an error, never a retry elsewhere", async () => {
  let calls = 0;
  const call = async () => { calls += 1; throw new RpcRouteError("unavailable", "Solana RPC unavailable: helius failed (timeout)"); };
  const rpc = createIndexerRpc("http://inhouse.invalid", call);
  await assert.rejects(rpc.signatures("pool"), /unavailable/);
  await assert.rejects(rpc.transaction("sig"), /unavailable/);
  assert.equal(calls, 2);
});

test("syncPool: Helius fails mid-pass: the pass fails and nothing is written", async () => {
  const t = fixture("sol-swap");
  const method = (body) => JSON.parse(body).method;
  const call = async (_url, body) => {
    const m = method(body);
    if (m === "getSignaturesForAddress") throw new RpcRouteError("unavailable", "Solana RPC unavailable: helius failed (timeout)");
    const result = m === "getSlot" ? 600_000_000 : m === "getBlockTime" ? 1_800_000_000 : t;
    return { text: JSON.stringify({ jsonrpc: "2.0", id: 1, result }), upstream: "helius" };
  };
  const rpc = createIndexerRpc("http://inhouse.invalid", call);
  const store = createMemoryStore();
  await assert.rejects(syncPool(POOL30, { rpc, store, prices: { forPool: async () => ({ A: 1, B: 150 }) }, resolveSender: async () => null, allPools: [POOL30.swapState] }), /unavailable/);
  assert.equal(store.state.writes, 0);
  assert.equal(store.state.progress.size, 0);
  assert.deepEqual(store.state.through, { slot: 0, block_time: null }); // unchanged from the start
});

test("multipleAccounts is one getMultipleAccounts call with base64 at confirmed and no routing hint; bytes decoded, null stays null", async () => {
  const seen = [];
  const call = async (_url, body, extra) => {
    seen.push({ body: JSON.parse(body), extra });
    return answer({ context: { slot: 42 }, value: [{ data: [Buffer.from([1, 2, 3]).toString("base64"), "base64"] }, null] })();
  };
  const rpc = createIndexerRpc("http://inhouse.invalid", call);
  const r = await rpc.multipleAccounts(["a", "b"]);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].body.method, "getMultipleAccounts");
  assert.deepEqual(seen[0].body.params, [["a", "b"], { encoding: "base64", commitment: "confirmed" }]);
  assert.equal(seen[0].extra, undefined);
  assert.equal(r.slot, 42);
  assert.deepEqual([...r.accounts[0]], [1, 2, 3]);
  assert.equal(r.accounts[1], null);
});

test("multipleAccounts: an answer whose length does not match the keys is an error", async () => {
  const rpc = createIndexerRpc("http://inhouse.invalid", answer({ context: { slot: 1 }, value: [null] }));
  await assert.rejects(rpc.multipleAccounts(["a", "b"]), /does not match/);
});

test("the history passes ask for the hosted endpoints only; the polled pool snapshot carries no hint and so starts at the in-house node", async () => {
  const seen = [];
  const call = async (_url, body, extra) => {
    const { method } = JSON.parse(body);
    seen.push({ method, extra });
    const result = method === "getMultipleAccounts" ? { context: { slot: 1 }, value: [null] } : 5;
    return { text: JSON.stringify({ jsonrpc: "2.0", id: 1, result }), upstream: "helius" };
  };
  const rpc = createIndexerRpc("http://inhouse.invalid", call);
  await rpc.finalized();
  await rpc.accountsInfo(["a"], { minContextSlot: 3 });
  await rpc.accountsInfo(["a"]);
  await rpc.multipleAccounts(["a"]);
  const byMethod = seen.map((s) => `${s.method}:${s.extra?.kind === HOSTED_ONLY_KIND ? "hosted" : "default"}`);
  assert.deepEqual(byMethod, ["getSlot:hosted", "getBlockTime:default", "getMultipleAccounts:hosted", "getMultipleAccounts:default", "getMultipleAccounts:default"]);
  assert.equal(kindOf(["getBlockTime"]).inHouse, false, "getBlockTime is hosted by the router's own list");
});
