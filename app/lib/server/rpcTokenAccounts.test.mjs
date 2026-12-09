// The Positions page reads a wallet's token accounts once (to find its LP in open pools). The relay lets getTokenAccountsByOwner through for classic SPL token
// accounts only, with fixed options, and the router sends it to the hosted endpoints (Helius first), never to our node.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { handleRpc, ALLOWED_METHODS, tokenAccountsRefusal, TOKEN_ACCOUNT_SLICE } from "./rpcRoute.mjs";
import { tokenAccountsParams, TOKEN_ACCOUNT_SLICE as SHARED_SLICE } from "../tokenAccountsRead.mjs";
import { kindOf } from "./solanaRpc.mjs";

const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const T22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const owner = Keypair.generate().publicKey.toBase58();
const req = (params) => JSON.stringify({ jsonrpc: "2.0", id: 5, method: "getTokenAccountsByOwner", params });
const SLICE = { offset: 0, length: 72 };
const OPTS = { encoding: "base64", dataSlice: SLICE, commitment: "confirmed" };
const run = async (params, on = true) => {
  const kinds = [];
  const call = async (url, body, extra) => { kinds.push(extra.kind); return { text: JSON.stringify({ jsonrpc: "2.0", id: 5, result: { value: [] } }), upstream: "paid" }; };
  const out = await handleRpc({ bodyText: req(params), inHouseUrl: "https://inhouse.example/", programs: new Set(), call, holdingsOn: on });
  return { out, kinds };
};

test("getTokenAccountsByOwner is one of the twelve allowed methods", () => {
  assert.equal(ALLOWED_METHODS.length, 12);
  assert.ok(ALLOWED_METHODS.includes("getTokenAccountsByOwner"));
});

test("a classic SPL read of an owner's token accounts goes upstream, as a hosted-only read", async () => {
  const { out, kinds } = await run([owner, { programId: TOKEN }, OPTS]);
  assert.equal(out.status, 200);
  assert.equal(out.body.includes("result") || typeof out.body === "string", true);
  assert.equal(kinds.length, 1);
  assert.equal(kinds[0].inHouse, false);
  assert.equal(kinds[0].send, false);
  assert.equal(kindOf(["getTokenAccountsByOwner"]).inHouse, false);
});

test("anything but a classic-program read of a valid owner, as base64 with the 72-byte slice, is refused before it goes upstream", async () => {
  for (const params of [
    [], [owner], ["not-an-address", { programId: TOKEN }, OPTS], [owner, { programId: T22 }, OPTS], [owner, { mint: owner }, OPTS],
    [owner, { programId: TOKEN, mint: owner }, OPTS], [owner, { programId: TOKEN }], [owner, { programId: TOKEN }, { encoding: "base58", dataSlice: SLICE }],
    [owner, { programId: TOKEN }, { encoding: "jsonParsed" }], // the unbounded parsed answer is not available
    [owner, { programId: TOKEN }, { encoding: "base64" }], // no slice: the whole account
    [owner, { programId: TOKEN }, { encoding: "base64", dataSlice: { offset: 0, length: 165 } }],
    [owner, { programId: TOKEN }, { encoding: "base64", dataSlice: { offset: 8, length: 72 } }],
    [owner, { programId: TOKEN }, { ...OPTS, minContextSlot: 1 }],
    [owner, { programId: TOKEN }, OPTS, "extra"],
  ]) {
    const { out, kinds } = await run(params);
    assert.equal(out.body.error.code, -32602, JSON.stringify(params));
    assert.equal(kinds.length, 0, JSON.stringify(params));
  }
});

test("the browser and the relay share ONE definition of the read: what the Positions page sends is what the relay accepts, and the relay's slice is that constant", async () => {
  const sent = tokenAccountsParams(owner);
  assert.equal(tokenAccountsRefusal(sent), null);
  assert.equal(TOKEN_ACCOUNT_SLICE, SHARED_SLICE);
  assert.deepEqual(sent, [owner, { programId: TOKEN }, { encoding: "base64", dataSlice: { offset: 0, length: 72 }, commitment: "confirmed" }]);
  const { out } = await run(sent);
  assert.equal(out.status, 200);
  // a changed slice on one side only would be refused: the relay still enforces the constant
  const drifted = [owner, { programId: TOKEN }, { ...sent[2], dataSlice: { offset: 0, length: 80 } }];
  assert.notEqual(tokenAccountsRefusal(drifted), null);
});

test("with the open-pools switch off the relay does not serve getTokenAccountsByOwner at all (nothing changes)", async () => {
  const { out, kinds } = await run([owner, { programId: TOKEN }, OPTS], false);
  assert.equal(out.body.error.code, -32601);
  assert.equal(kinds.length, 0);
});
