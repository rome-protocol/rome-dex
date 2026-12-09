import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { load } from "js-yaml";
import { normalizeChains, servedChains } from "../lib/chains/core.mjs";
import { NOT_SERVED, UNKNOWN_HASH, buildPools, createChainFilter, createSenderLookup, evmRpcsByProgram } from "./pools.mjs";
import { createIndexerRpc } from "./rpc.mjs";
import { HOSTED_ONLY_KIND } from "../lib/server/solanaRpc.mjs";

const chains = servedChains(normalizeChains(load(fs.readFileSync(new URL("../chains.yaml", import.meta.url), "utf8"))));

test("every pool of the repo's chains.yaml once, with the Rome EVM programs of its cluster", () => {
  const pools = buildPools(chains);
  assert.equal(new Set(pools.map((p) => p.swapState)).size, pools.length);
  const hadrian = pools.find((p) => p.swapState === "5td2ALwhjWYo58ABkSWht9HzVSLKxppxcAMbUV64TiKt");
  assert.equal(hadrian.chainId, "200010"); // the first chain that lists it
  assert.equal(hadrian.program, "6uGAEN6UJgJUcDoUNHtGQoGwcSRSx4nEBtsYtfkhyaey");
  assert.equal(hadrian.romeEvm[0], "RPTWwELXAY4KC9ZPHhaxp7Sq1hHtU3HNEgLbSegCcWf");
  assert.ok(hadrian.romeEvm.includes("RomeTaTNPJNBxtB3Wong9geVTtkEFJfUqgktQVq3iSX"));
  assert.equal(hadrian.orders, chains[0].orders.program, "the pool carries its chain's orders program");
  assert.equal(hadrian.symbolA, "USDC");
  assert.ok(Object.keys(hadrian.feeds).length > 0);
});

test("the EVM sender of a holder transaction comes from the chain's EVM RPC; a chain that does not serve it is NOT_SERVED, an unknown hash is UNKNOWN_HASH", async () => {
  const rpcs = new Map([["P", [{ chainId: "1", url: "http://a.invalid" }, { chainId: "1", url: "http://b.invalid" }, { chainId: "2", url: "http://c.invalid" }]]]);
  const asked = [];
  const lookup = createSenderLookup(rpcs, async (url) => {
    asked.push(url);
    return { json: async () => ({ result: url.includes("a.invalid") ? null : { hash: "0x01", from: "0xABCDEFabcdefABCDEFabcdefABCDEFabcdefABCD" } }) };
  });
  assert.equal(await lookup("P", "0x01"), "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd");
  assert.deepEqual(asked, ["http://a.invalid", "http://b.invalid"]);
  // The chain id in the instruction picks the chain's own RPC; a chain of the program this instance does not serve is NOT_SERVED, not a wait.
  asked.length = 0;
  assert.equal(await lookup("P", "0x01", 2), "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd");
  assert.deepEqual(asked, ["http://c.invalid"]);
  assert.equal(await lookup("P", "0x01", 121215), NOT_SERVED);
  assert.equal(await lookup("unknown", "0x01"), UNKNOWN_HASH); // no RPC to ask: nobody can say, and the caller must not wait for ever
  assert.equal(await lookup("unknown", "0x01", 1), UNKNOWN_HASH);
  // A transport error, a timeout or a body that is not JSON is transient (null: ask again); an answer that has no such transaction, or an error answer for the hash, is UNKNOWN_HASH.
  const answer = (body) => async () => ({ json: async () => body });
  assert.equal(await createSenderLookup(rpcs, async () => { throw new Error("down"); })("P", "0x01"), null);
  assert.equal(await createSenderLookup(rpcs, async () => ({ json: async () => { throw new Error("not json"); } }))("P", "0x01"), null);
  assert.equal(await createSenderLookup(rpcs, answer({ error: { code: -32000, message: "busy" } }))("P", "0x01"), UNKNOWN_HASH);
  assert.equal(await createSenderLookup(rpcs, answer({ result: null }))("P", "0x01"), UNKNOWN_HASH);
  // An answer for another hash, or from the zero address, is no sender: it counts as not known.
  const from = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd";
  assert.equal(await createSenderLookup(rpcs, answer({ result: { hash: "0x02", from } }))("P", "0x01"), UNKNOWN_HASH);
  assert.equal(await createSenderLookup(rpcs, answer({ result: { from } }))("P", "0x01"), UNKNOWN_HASH);
  assert.equal(await createSenderLookup(rpcs, answer({ result: { hash: "0x01", from: "0x" + "0".repeat(40) } }))("P", "0x01"), UNKNOWN_HASH);
  assert.equal(await createSenderLookup(rpcs, answer({ result: { hash: "0x01", from: "0x1234" } }))("P", "0x01"), UNKNOWN_HASH);
  // One RPC that answers with the sender wins over another that is down.
  const mixed = createSenderLookup(rpcs, async (url) => { if (url.includes("a.invalid")) throw new Error("down"); return { json: async () => ({ result: { hash: "0x01", from } }) }; });
  assert.equal(await mixed("P", "0x01"), from);
  assert.deepEqual([...evmRpcsByProgram(chains).keys()].length > 0, true);
  assert.deepEqual(evmRpcsByProgram(chains).get("RPTWwELXAY4KC9ZPHhaxp7Sq1hHtU3HNEgLbSegCcWf").map((r) => r.chainId), ["200010"]);
});

test("the chain filter: a chain of the program this instance serves, or one it cannot tell", () => {
  const serves = createChainFilter(new Map([["P", [{ chainId: "1", url: "http://a.invalid" }, { chainId: "2", url: "http://c.invalid" }]]]));
  assert.equal(serves("P", 1), true);
  assert.equal(serves("P", 2), true);
  assert.equal(serves("P", 121215), false);
  assert.equal(serves("P", null), true); // no chain id to judge by
  assert.equal(serves("unknown", 5), true); // no served chain uses this program: the lookups decide
});

test("a transaction is read with one call that asks for the hosted endpoints only: a pass's history never mixes in the in-house node", async () => {
  const seen = [];
  const call = async (_inHouse, body, extra) => {
    seen.push({ method: JSON.parse(body).method, extra });
    return { text: JSON.stringify({ jsonrpc: "2.0", id: 1, result: { slot: 1 } }), upstream: "helius" };
  };
  const rpc = createIndexerRpc("http://inhouse.invalid", call);
  assert.deepEqual(await rpc.transaction("sig"), { slot: 1 });
  assert.deepEqual(seen, [{ method: "getTransaction", extra: { kind: HOSTED_ONLY_KIND } }]);
  assert.equal(rpc.firstAvailableSlot, undefined, "no ledger-horizon read: Helius holds the whole history");
});

test("an RPC error text never carries a URL", async () => {
  const call = async () => ({ text: JSON.stringify({ error: { code: -1, message: "bad https://secret.example/key?api-key=abc123" } }), upstream: "x" });
  const rpc = createIndexerRpc("http://inhouse.invalid", call);
  await assert.rejects(rpc.finalized(), (e) => !/secret|abc123/.test(e.message));
});

test("a tier with no decimals or symbols stops the start and names the pool; nothing is guessed", () => {
  const tier = { swapState: "SwapStateX", vaultA: "a", vaultB: "b", mintA: "m1", mintB: "m2", decimalsA: 6, decimalsB: 9, symbols: { A: "USDC", B: "SOL" } };
  const chain = (t) => [{ chainId: "1", solanaRpc: "x", evmRpc: "y", romeEvmProgramId: "P", dex: { dexProgram: "D", tiers: [t] } }];
  assert.equal(buildPools(chain(tier)).length, 1);
  // The pool's own mint goes through to the parser, which only counts pool tokens of that mint.
  assert.equal(buildPools(chain({ ...tier, poolMint: "PoolMintX" }))[0].poolMint, "PoolMintX");
  for (const bad of [{ ...tier, decimalsA: undefined }, { ...tier, decimalsB: "9" }, { ...tier, symbols: undefined }, { ...tier, symbols: { A: "USDC" } }]) {
    assert.throws(() => buildPools(chain(bad)), /SwapStateX/);
  }
});
