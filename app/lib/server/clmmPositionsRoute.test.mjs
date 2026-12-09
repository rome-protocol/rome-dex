import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { createRouter } from "./solanaRpc.mjs";
import { findClmmBands, ClmmPositionsRequestError, POSITION_LEN } from "./clmmPositionsRoute.mjs";

const OWNER = Keypair.generate().publicKey.toBase58();
const PROGRAM = Keypair.generate().publicKey.toBase58();
const POOL = Keypair.generate().publicKey;
const INHOUSE = "https://inhouse.example/";
const PAID = "https://paid.example/?api-key=SECRET123";

function head({ init = 1, pool = POOL, lower, upper }) {
  const b = Buffer.alloc(74);
  b[0] = init; pool.toBuffer().copy(b, 2); b.writeInt32LE(lower, 66); b.writeInt32LE(upper, 70);
  return b.toString("base64");
}
function harness(result) {
  const calls = [];
  const fakeFetch = async (url, init) => { calls.push({ host: new URL(url).host, body: JSON.parse(init.body) }); return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 }); };
  return { calls, call: createRouter({ fetch: fakeFetch, env: { SOLANA_RPC_PAID: PAID }, log: () => {} }).call };
}

test("asks the program for the owner's 138-byte positions, owner-filtered, and decodes pool and band (negative ticks too)", async () => {
  const h = harness([
    { pubkey: "P1", account: { data: [head({ lower: -640, upper: 1280 }), "base64"] } },
    { pubkey: "P2", account: { data: [head({ lower: 64, upper: 128 }), "base64"] } },
    { pubkey: "P3", account: { data: [head({ init: 0, lower: 0, upper: 64 }), "base64"] } }, // closed: not listed
  ]);
  const bands = await findClmmBands({ inHouseUrl: INHOUSE, program: PROGRAM, owner: OWNER, call: h.call });
  assert.deepEqual(bands, [{ pool: POOL.toBase58(), lower: -640, upper: 1280 }, { pool: POOL.toBase58(), lower: 64, upper: 128 }]);
  const { method, params } = h.calls[0].body;
  assert.equal(method, "getProgramAccounts");
  assert.equal(params[0], PROGRAM);
  assert.deepEqual(params[1].filters, [{ dataSize: POSITION_LEN }, { memcmp: { offset: 34, bytes: OWNER } }]);
  assert.deepEqual(params[1].dataSlice, { offset: 0, length: 74 });
});

test("a bad owner, or a chain with no concentrated program, is refused before any upstream call", async () => {
  const h = harness([]);
  await assert.rejects(findClmmBands({ inHouseUrl: INHOUSE, program: PROGRAM, owner: "nope", call: h.call }), ClmmPositionsRequestError);
  await assert.rejects(findClmmBands({ inHouseUrl: INHOUSE, program: undefined, owner: OWNER, call: h.call }), ClmmPositionsRequestError);
  assert.equal(h.calls.length, 0);
});

test("an unreadable answer is an error, never an empty list", async () => {
  const fakeFetch = async () => new Response("<html>", { status: 200 });
  const call = createRouter({ fetch: fakeFetch, env: {}, log: () => {} }).call;
  await assert.rejects(findClmmBands({ inHouseUrl: INHOUSE, program: PROGRAM, owner: OWNER, call }));
});
