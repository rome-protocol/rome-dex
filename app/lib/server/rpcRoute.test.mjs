import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, Transaction } from "@solana/web3.js";
import { getBase58Decoder } from "@solana/kit";
import { classify, createRouter, kindOf } from "./solanaRpc.mjs";
import {
  handleRpc, parseRequest, sendablePrograms, sendRefusal, transactionProgramIds, ALLOWED_METHODS, MAX_BODY_BYTES, MAX_MULTIPLE_ACCOUNTS,
} from "./rpcRoute.mjs";
import { buildUnsignedV1Wire, bytesToBase64 } from "../solTxV1.mjs";
import { readFileSync } from "node:fs";

const INHOUSE_URL = "https://inhouse.example/";
// A key made up at run time: nothing credential-shaped sits in the source.
const PAID_KEY = `k${randomBytes(6).toString("hex")}`;
const PAID_URL = "https://paid.example/?api-key=" + PAID_KEY;
const DEX = Keypair.generate().publicKey;
const FARM = Keypair.generate().publicKey;
const CLMM = Keypair.generate().publicKey;
const TIER = Keypair.generate().publicKey;
const OTHER = Keypair.generate().publicKey;
const ORDERS = Keypair.generate().publicKey;
const payer = Keypair.generate().publicKey;
const bh = { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1 };

const CHAINS = [{
  chainId: "1", solanaRpc: "https://inhouse.example/", romeEvmProgramId: Keypair.generate().publicKey.toBase58(),
  dex: { dexProgram: DEX.toBase58(), tiers: [{ pairId: "A-B", program: TIER.toBase58(), swapState: Keypair.generate().publicKey.toBase58() }], farm: { farmProgram: FARM.toBase58(), farm: Keypair.generate().publicKey.toBase58() } },
  clmm: { program: CLMM.toBase58(), pools: [] },
  orders: { program: ORDERS.toBase58(), dexProgram: DEX.toBase58() },
}];
const programs = sendablePrograms(CHAINS);

const ix = (programId) => new TransactionInstruction({ programId, keys: [{ pubkey: payer, isSigner: true, isWritable: true }], data: Buffer.from([1, 2, 3]) });
const v1Wire = (programId) => buildUnsignedV1Wire({ ixs: [ix(programId)], feePayer: payer, ...bh });
const b64 = (programId) => bytesToBase64(v1Wire(programId));

// A fake network: handlers maps a host to a function(init) returning a Response.
function harness(handlers, env = {}) {
  const calls = [];
  const fakeFetch = async (url, init) => {
    const host = new URL(url).host;
    calls.push({ host, init });
    return handlers[host](init);
  };
  const router = createRouter({ fetch: fakeFetch, env: { SOLANA_RPC_PAID: PAID_URL, ...env }, log: () => {} });
  return { call: router.call, calls };
}
const okAnswer = (result) => () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 7, result }), { status: 200 });
const req = (method, params = [], id = 7, extra = {}) => JSON.stringify({ jsonrpc: "2.0", id, method, params, ...extra });
const run = (h, bodyText) => handleRpc({ bodyText, inHouseUrl: INHOUSE_URL, programs, call: h.call });

test("request shape: one JSON-RPC object; a batch, bad JSON and a missing method are refused with no upstream call", async () => {
  const h = harness({ "inhouse.example": okAnswer(1), "paid.example": okAnswer(1) });
  const batch = await run(h, JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "getBalance", params: [] }]));
  assert.equal(batch.status, 400);
  assert.match(batch.body.error.message, /batch/);
  assert.equal((await run(h, "{nope")).status, 400);
  assert.equal((await run(h, "42")).status, 400);
  const noMethod = await run(h, JSON.stringify({ jsonrpc: "2.0", id: 5 }));
  assert.equal(noMethod.status, 400);
  assert.equal(noMethod.body.id, 5);
  const badParams = await run(h, JSON.stringify({ jsonrpc: "2.0", id: 6, method: "getBalance", params: { a: 1 } }));
  assert.equal(badParams.status, 400);
  assert.deepEqual(h.calls, []);
});

test("body size: at most 16 KB", async () => {
  const h = harness({ "inhouse.example": okAnswer(1) });
  const small = req("getBalance", ["x".repeat(MAX_BODY_BYTES - 200)]);
  assert.ok(Buffer.byteLength(small) <= MAX_BODY_BYTES);
  assert.equal((await run(h, small)).status, 200);
  const big = req("getBalance", ["x".repeat(MAX_BODY_BYTES)]);
  assert.equal(parseRequest(big).reply.status, 413);
  assert.equal((await run(h, big)).status, 413);
  assert.equal(h.calls.length, 1);
});

test("allowlist: exactly the twelve methods go upstream; everything else gets a JSON-RPC error with the caller's id", async () => {
  assert.equal(ALLOWED_METHODS.length, 12);
  for (const method of ALLOWED_METHODS.filter((m) => m !== "sendTransaction" && m !== "getMultipleAccounts" && m !== "getTokenAccountsByOwner")) {
    const h = harness({ "inhouse.example": okAnswer(1), "paid.example": okAnswer(1) });
    const out = await run(h, req(method, []));
    assert.equal(out.status, 200, method);
    assert.equal(h.calls.length, 1, method);
  }
  for (const method of ["getProgramAccounts", "getSignaturesForAddress", "getTransaction", "requestAirdrop", "getVoteAccounts", ""]) {
    const h = harness({ "inhouse.example": okAnswer(1), "paid.example": okAnswer(1) });
    const out = await run(h, req(method, [], "abc-1"));
    assert.equal(out.body.id, "abc-1", method);
    assert.equal(out.body.error.code, -32601, method);
    assert.deepEqual(h.calls, [], method);
  }
});

test("getMultipleAccounts: at most 100 keys", async () => {
  const keys = (n) => Array.from({ length: n }, () => OTHER.toBase58());
  const h = harness({ "inhouse.example": okAnswer(1) });
  assert.equal((await run(h, req("getMultipleAccounts", [keys(MAX_MULTIPLE_ACCOUNTS)]))).status, 200);
  const over = await run(h, req("getMultipleAccounts", [keys(MAX_MULTIPLE_ACCOUNTS + 1)], 9));
  assert.equal(over.body.id, 9);
  assert.equal(over.body.error.code, -32602);
  assert.equal((await run(h, req("getMultipleAccounts", ["not a list"]))).body.error.code, -32602);
  assert.equal(h.calls.length, 1);
});

test("only the JSON body goes upstream: rebuilt from id, method and params, no extra fields, no client headers", async () => {
  const h = harness({ "inhouse.example": okAnswer(1) });
  await run(h, req("getBalance", [OTHER.toBase58()], 3, { evil: "x", headers: { authorization: "Bearer t" } }));
  const sent = h.calls[0].init;
  assert.deepEqual(JSON.parse(sent.body), { jsonrpc: "2.0", id: 3, method: "getBalance", params: [OTHER.toBase58()] });
  assert.deepEqual(Object.keys(sent.headers), ["content-type"]);
});

test("routing: a point read and simulateTransaction go to the in-house node, the answer is the upstream's text; a scan-class read goes to helius", async () => {
  const h = harness({ "inhouse.example": okAnswer("n"), "paid.example": okAnswer("p") });
  const out = await run(h, req("getLatestBlockhash"));
  assert.equal(out.status, 200);
  assert.equal(JSON.parse(out.body).result, "n");
  assert.deepEqual(h.calls.map((c) => c.host), ["inhouse.example"]);
  await run(h, req("simulateTransaction", [b64(OTHER), { encoding: "base64" }]));
  assert.deepEqual(h.calls.map((c) => c.host), ["inhouse.example", "inhouse.example"], "no relay check on a simulation");
  const owner = Keypair.generate().publicKey.toBase58();
  const scan = await handleRpc({
    bodyText: req("getTokenAccountsByOwner", [owner, { programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" }, { encoding: "base64", dataSlice: { offset: 0, length: 72 }, commitment: "confirmed" }]),
    inHouseUrl: INHOUSE_URL, programs, call: h.call, holdingsOn: true,
  });
  assert.equal(JSON.parse(scan.body).result, "p");
  assert.deepEqual(h.calls.map((c) => c.host), ["inhouse.example", "inhouse.example", "paid.example"], "getTokenAccountsByOwner is hosted first");
});

test("a read that every tier fails is a plain 502; with the in-house node down and no hosted setting it is a 502 too, and a hosted tier is the way out when one is set", async () => {
  const boom = () => { throw new TypeError("connect refused https://paid.example/?api-key=" + PAID_KEY); };
  const down = harness({ "inhouse.example": boom, "paid.example": boom });
  const out = await run(down, req("getAccountInfo", [OTHER.toBase58()], 4));
  assert.equal(out.status, 502);
  assert.equal(out.body.id, 4);
  assert.deepEqual(down.calls.map((c) => c.host), ["inhouse.example", "paid.example"]);
  const bare = harness({ "inhouse.example": boom }, { SOLANA_RPC_PAID: "" });
  const none = await run(bare, req("getAccountInfo", [OTHER.toBase58()], 5));
  assert.equal(none.status, 502);
  assert.equal(none.body.id, 5);
  assert.deepEqual(bare.calls.map((c) => c.host), ["inhouse.example"]);
  const viaHosted = harness({ "inhouse.example": boom, "paid.example": okAnswer("p") });
  assert.equal(JSON.parse((await run(viaHosted, req("getAccountInfo", [OTHER.toBase58()]))).body).result, "p");
});

test("a read error from the upstream goes back as given, with any URL in it scrubbed", async () => {
  const h = harness({ "inhouse.example": () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 7, error: { code: -32602, message: "bad key at https://paid.example/?api-key=" + PAID_KEY } }), { status: 200 }) });
  const out = await run(h, req("getAccountInfo", ["x"]));
  const parsed = JSON.parse(out.body);
  assert.equal(parsed.error.code, -32602);
  assert.ok(!out.body.includes(PAID_KEY));
  assert.ok(!out.body.includes("https://"));
});

test("an upstream error.data is scrubbed like error.message, at any depth, and its shape is kept", async () => {
  const data = { logs: ["call https://paid.example/?api-key=" + PAID_KEY, "ok"], unitsConsumed: 5, nested: { n: null, flag: true }, list: [["https://x.example/a"]] };
  const h = harness({ "inhouse.example": () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 7, error: { code: -32002, message: "failed", data } }), { status: 200 }) });
  const out = await run(h, req("simulateTransaction", ["x"]));
  const parsed = JSON.parse(out.body);
  for (const bad of [PAID_KEY, "https://", "x.example"]) assert.ok(!out.body.includes(bad), `${bad} left in ${out.body}`);
  assert.equal(parsed.error.data.logs[1], "ok");
  assert.equal(parsed.error.data.unitsConsumed, 5);
  assert.equal(parsed.error.data.nested.n, null);
  assert.equal(parsed.error.data.nested.flag, true);
  assert.equal(parsed.error.data.list[0].length, 1);
});

test("a plain-text error.data is scrubbed too", async () => {
  const h = harness({ "inhouse.example": () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 7, error: { code: -32000, message: "m", data: "see https://paid.example/?api-key=" + PAID_KEY } }), { status: 200 }) });
  const out = await run(h, req("getAccountInfo", ["x"]));
  assert.ok(!out.body.includes(PAID_KEY));
  assert.ok(!out.body.includes("https://"));
});

test("send relay rule: a real v1 transaction naming an app program is sent, our node first", async () => {
  for (const program of [DEX, FARM, CLMM, TIER, ORDERS]) {
    const h = harness({ "inhouse.example": okAnswer("n"), "paid.example": okAnswer("sig") });
    const out = await run(h, req("sendTransaction", [b64(program), { encoding: "base64", preflightCommitment: "confirmed" }]));
    assert.equal(out.status, 200, program.toBase58());
    assert.deepEqual(h.calls.map((c) => c.host), ["inhouse.example"], program.toBase58());
  }
});

test("send relay rule: a v1 transaction naming an unrelated program is refused and nothing goes upstream", async () => {
  const h = harness({ "inhouse.example": okAnswer("n"), "paid.example": okAnswer("sig") });
  const out = await run(h, req("sendTransaction", [b64(OTHER), { encoding: "base64" }], 11));
  assert.equal(out.body.id, 11);
  assert.equal(out.body.error.code, -32602);
  assert.match(out.body.error.message, /does not use a program of this app/);
  assert.deepEqual(h.calls, []);
});

test("send relay rule: base58 is the default encoding; an undecodable transaction or an unknown encoding is refused", async () => {
  const wire = v1Wire(DEX);
  const b58 = getBase58Decoder().decode(wire);
  const h = harness({ "inhouse.example": okAnswer("n"), "paid.example": okAnswer("sig") });
  assert.equal((await run(h, req("sendTransaction", [b58]))).status, 200);
  assert.equal(h.calls.length, 1);
  for (const params of [[b58, { encoding: "base64" }], ["AAAA"], ["not base58 !!"], [b64(DEX), { encoding: "base58" }], [b64(DEX), { encoding: "json" }], [], [42]]) {
    const out = await run(h, req("sendTransaction", params));
    assert.equal(out.body.error.code, -32602, JSON.stringify(params));
  }
  assert.equal(h.calls.length, 1);
});

test("send relay rule: a legacy transaction decodes too", () => {
  const tx = new Transaction();
  tx.recentBlockhash = bh.blockhash;
  tx.feePayer = payer;
  tx.add(ix(DEX));
  const wire = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
  const keys = transactionProgramIds(Buffer.from(wire).toString("base64"), "base64");
  assert.deepEqual(keys, [DEX.toBase58()]);
  assert.equal(sendRefusal([Buffer.from(wire).toString("base64"), { encoding: "base64" }], programs), null);
  const sys = new Transaction({ recentBlockhash: bh.blockhash, feePayer: payer }).add(SystemProgram.transfer({ fromPubkey: payer, toPubkey: payer, lamports: 1 }));
  const sysWire = sys.serialize({ requireAllSignatures: false, verifySignatures: false });
  assert.match(sendRefusal([Buffer.from(sysWire).toString("base64"), { encoding: "base64" }], programs), /does not use a program/);
});

test("sendablePrograms: every program field of the chain entries, the per-tier one included, the chain's orders program included; accounts are not programs", () => {
  assert.ok(programs.has(DEX.toBase58()) && programs.has(FARM.toBase58()) && programs.has(CLMM.toBase58()) && programs.has(TIER.toBase58()));
  assert.ok(programs.has(ORDERS.toBase58()), "the orders program comes from the chain entry");
  assert.ok(!programs.has(CHAINS[0].romeEvmProgramId), "the Rome EVM program is not one the browser sends Solana transactions to");
  assert.ok(!programs.has(CHAINS[0].dex.farm.farm), "the farm account is not a program");
  assert.ok(!programs.has("0xabc"));
  const two = sendablePrograms([...CHAINS, { chainId: "2", dex: { dexProgram: OTHER.toBase58(), tiers: [] } }]);
  assert.ok(two.has(OTHER.toBase58()), "every served chain counts");
  assert.ok(!sendablePrograms([{ chainId: "3", dex: { dexProgram: OTHER.toBase58(), tiers: [] } }]).has("ordWTztCBW7fpoq6eLHQBp2aeoB17CAbmAx6FjtfQ7C"), "no orders program is built in: a chain with no orders entry names none");
});

test("limits: a read over the in-house node's cap goes to helius; when every tier is at its cap it is HTTP 429 with the caller's id", async () => {
  const h = harness({ "inhouse.example": okAnswer(1), "paid.example": okAnswer(1) }, { SOLANA_RPC_INHOUSE_MAX_PER_SECOND: "1", SOLANA_RPC_HELIUS_MAX_PER_SECOND: "1" });
  assert.equal((await run(h, req("getBalance"))).status, 200);
  assert.equal((await run(h, req("getBalance"))).status, 200);
  const busy = await run(h, req("getBalance", [], 21));
  assert.equal(busy.status, 429);
  assert.equal(busy.body.id, 21);
  assert.equal(busy.headers["retry-after"], "1");
  assert.deepEqual(h.calls.map((c) => c.host), ["inhouse.example", "paid.example"]);
});

test("both upstreams failing gives a generic JSON-RPC error with the caller's id and no URL or key", async () => {
  const h = harness({
    "inhouse.example": () => { throw new TypeError("fetch failed for https://inhouse.example/"); },
    "paid.example": () => { throw new TypeError("connect refused https://paid.example/?api-key=" + PAID_KEY); },
  });
  const out = await run(h, req("getBalance", [], "x9"));
  assert.equal(out.status, 502);
  assert.equal(out.body.id, "x9");
  const text = JSON.stringify(out.body);
  for (const leak of [PAID_KEY, "paid.example", "inhouse.example", "https://"]) assert.ok(!text.includes(leak), leak);
});

test("send relay rule: a program that is only listed as an account does not count, in v1 or legacy", async () => {
  const sysIx = SystemProgram.transfer({ fromPubkey: payer, toPubkey: payer, lamports: 1 });
  sysIx.keys.push({ pubkey: DEX, isSigner: false, isWritable: false });
  const v1 = bytesToBase64(buildUnsignedV1Wire({ ixs: [sysIx], feePayer: payer, ...bh }));
  const h = harness({ "inhouse.example": okAnswer("n"), "paid.example": okAnswer("sig") });
  const out = await run(h, req("sendTransaction", [v1, { encoding: "base64" }]));
  assert.equal(out.body.error.code, -32602);
  assert.match(out.body.error.message, /does not use a program/);
  const legacy = new Transaction({ recentBlockhash: bh.blockhash, feePayer: payer }).add(sysIx);
  const legacyWire = Buffer.from(legacy.serialize({ requireAllSignatures: false, verifySignatures: false })).toString("base64");
  assert.match(sendRefusal([legacyWire, { encoding: "base64" }], programs), /does not use a program/);
  assert.deepEqual(h.calls, []);
});

test("send relay rule: an oversized transaction string is refused before decoding, with no upstream call", async () => {
  const h = harness({ "inhouse.example": okAnswer("n"), "paid.example": okAnswer("sig") });
  const big58 = "1".repeat(16 * 1024 - 200);
  const big64 = "A".repeat(10 * 1024);
  const t0 = performance.now();
  for (const params of [[big58], [big58, { encoding: "base58" }], [big64, { encoding: "base64" }]]) {
    const out = await run(h, req("sendTransaction", params));
    assert.equal(out.body.error.code, -32602);
  }
  assert.ok(performance.now() - t0 < 200, "refused quickly");
  assert.deepEqual(h.calls, []);
  assert.equal(transactionProgramIds(getBase58Decoder().decode(v1Wire(DEX)), "base58")[0], DEX.toBase58(), "a real 1-program v1 wire is still within the limit");
});

// Send outcomes for metrics.
test("send outcomes: sent names the answering upstream; refusals and failures are their own outcomes; reads are not counted", async () => {
  const seen = [];
  const record = (...e) => seen.push(e);
  const go = (h, bodyText) => handleRpc({ bodyText, inHouseUrl: INHOUSE_URL, programs, call: h.call, record });

  const h = harness({ "inhouse.example": okAnswer("n"), "paid.example": okAnswer("sig") });
  await go(h, req("sendTransaction", [b64(DEX), { encoding: "base64" }]));
  await go(h, req("sendTransaction", [b64(OTHER), { encoding: "base64" }]));
  await go(h, req("sendTransaction", ["not a transaction"]));
  await go(h, JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "sendTransaction", params: [] }]));
  await go(h, "{ sendTransaction nope");
  await go(h, req("getBalance"));
  await go(h, "{nope");
  assert.deepEqual(seen, [["sent", "inhouse"], ["refused_relay_rule"], ["refused_relay_rule"], ["refused_request_rules"], ["refused_request_rules"]]);

  const down = harness({ "inhouse.example": () => { throw new Error("x"); }, "paid.example": () => { throw new Error("y"); } });
  seen.length = 0;
  await go(down, req("sendTransaction", [b64(DEX), { encoding: "base64" }]));
  await go(down, req("getBalance"));
  assert.deepEqual(seen, [["failed"]]);
});

test("sendablePrograms is worked out once per chains array; a reloaded array is read again", () => {
  const first = sendablePrograms(CHAINS);
  assert.equal(sendablePrograms(CHAINS), first, "same array, same answer, no second walk");
  const reloaded = [{ ...CHAINS[0], dex: { ...CHAINS[0].dex, dexProgram: OTHER.toBase58() } }];
  const second = sendablePrograms(reloaded);
  assert.notEqual(second, first);
  assert.ok(second.has(OTHER.toBase58()), "the new array's own programs");
  assert.ok(!first.has(OTHER.toBase58()), "the earlier answer is untouched");
});

test("the router is told the request's kind", async () => {
  const seen = [];
  const call = async (url, body, extra) => { seen.push({ body, extra }); return { text: "{}", upstream: "inhouse" }; };
  await handleRpc({ bodyText: req("getBalance", [payer.toBase58()]), inHouseUrl: INHOUSE_URL, programs, call });
  assert.deepEqual(seen[0].extra.kind, kindOf(["getBalance"]));
  assert.deepEqual(JSON.parse(seen[0].body), { jsonrpc: "2.0", id: 7, method: "getBalance", params: [payer.toBase58()] });
  const sendBody = req("sendTransaction", [b64(DEX), { encoding: "base64" }]);
  await handleRpc({ bodyText: sendBody, inHouseUrl: INHOUSE_URL, programs, call });
  assert.equal(seen[1].extra.kind.send, true);
});

test("for every allowed method the route's kind equals what the router works out from the body", () => {
  for (const m of ALLOWED_METHODS) {
    assert.deepEqual(kindOf([m]), classify(JSON.stringify({ jsonrpc: "2.0", id: 1, method: m })), m);
  }
  // the two methods that need the account index are not in-house first, so a route that allowed them would still send them to the hosted tiers only
  assert.equal(kindOf(["getProgramAccounts"]).inHouse, false);
  assert.equal(kindOf(["getTokenAccountsByOwner"]).inHouse, false);
});

test("a router given the kind routes the same as one that reads the body", async () => {
  const mk = () => harness({ "inhouse.example": okAnswer(1), "paid.example": okAnswer(2) });
  for (const [method, params] of [["getBalance", [payer.toBase58()]], ["sendTransaction", [b64(DEX), { encoding: "base64" }]]]) {
    const a = mk(), b = mk();
    const body = req(method, params);
    await a.call(INHOUSE_URL, body);
    await b.call(INHOUSE_URL, body, { kind: kindOf([method]) });
    assert.deepEqual(a.calls.map((c) => c.host), b.calls.map((c) => c.host), method);
  }
});
