import assert from "node:assert/strict";
import test from "node:test";
import { PublicKey } from "@solana/web3.js";
import { keyFromJson } from "./config.mjs";
import { main, runPass } from "./main.mjs";
import { decide, parseOrder } from "./orders.mjs";

const key = (n) => new PublicKey(Buffer.alloc(32, n)).toBase58();
const ORDERS_PROGRAM = key(60), ORDERS_DEX_PROGRAM = key(61); // from the chain's orders entry in chains.yaml
const pool = { swapState: key(2), program: ORDERS_DEX_PROGRAM, fees: { tradeNum: 25n, tradeDen: 10_000n, ownerNum: 5n, ownerDen: 10_000n }, mintA: key(10), mintB: key(11), vaultA: key(12), vaultB: key(13), authority: key(14), poolMint: key(15) };
const order = (o = {}) => {
  const b = Buffer.alloc(230); b[0] = 1;
  new PublicKey(key(1)).toBuffer().copy(b, 3); new PublicKey(key(2)).toBuffer().copy(b, 35); new PublicKey(key(3)).toBuffer().copy(b, 67); new PublicKey(key(5)).toBuffer().copy(b, 131);
  b[171] = 1; b.writeBigUInt64LE(1000n, 180); b.writeBigUInt64LE(1000n, 188); b.writeBigUInt64LE(BigInt(o.minOut ?? 5), 196);
  b.writeBigInt64LE(BigInt(o.expiry ?? 2_000_000_000), 220); b.writeUInt16LE(10, 228);
  return parseOrder(b);
};
const amountBytes = (n) => { const b = Buffer.alloc(165); b.writeBigUInt64LE(n, 64); return [b.toString("base64"), "base64"]; };
const rpc = async (method) => {
  if (method === "getMultipleAccounts") return { value: [{ data: amountBytes(1_000_000n) }, { data: amountBytes(1_000_000n) }] };
  if (method === "getAccountInfo") return { value: { data: [Buffer.alloc(32, 10).toString("base64"), "base64"] } };
  throw new Error(`unexpected ${method}`);
};
const cfg = { key: { publicKey: new PublicKey(key(20)) }, pools: new Map([[pool.swapState, pool]]), ordersProgram: ORDERS_PROGRAM, dexProgram: ORDERS_DEX_PROGRAM };

test("a pass fills the fillable, refunds the expired, skips the rest, and logs one line each", async () => {
  const sent = [];
  const logs = [];
  const orders = [
    { key: key(40), order: order() }, // fillable
    { key: key(41), order: order({ minOut: 999_999 }) }, // limit not reached
    { key: key(42), order: order({ expiry: 5 }) }, // expired
  ];
  const r = await runPass({ cfg, rpc, openOrders: async () => orders, send: async ({ ixs }) => { sent.push(ixs.at(-1).data[0]); return `sig${sent.length}`; }, now: () => 1_000_000, log: (l) => logs.push(l) });
  assert.deepEqual(sent, [1, 3]);
  assert.deepEqual(r, { seen: 3, filled: 1, refunded: 1, failed: 0, skipped: 1 });
  assert.deepEqual(logs, [`tx fill ${key(40)} sig1`, `tx refund ${key(42)} sig2`, `pass: 3 open orders seen, 1 filled, 1 refunded, 0 failed, 1 skipped (limit not reached: ${key(41).slice(0, 4)}..${key(41).slice(-4)})`]);
});

test("a fill into native SOL reads the owner's wSOL account: a missing one means plain SOL (16 accounts), an existing one is paid as wSOL (13)", async () => {
  const WSOL = "So11111111111111111111111111111111111111112";
  const wsolPool = { ...pool, mintB: WSOL };
  const wsolCfg = { ...cfg, pools: new Map([[wsolPool.swapState, wsolPool]]) };
  const run = async (dstAccount) => {
    const asked = [];
    const rpcWsol = async (method, params) => {
      if (method === "getAccountInfo" && params[0] === key(5)) { asked.push(params[0]); return { value: dstAccount }; }
      return rpc(method, params);
    };
    const keys = [];
    await runPass({ cfg: wsolCfg, rpc: rpcWsol, openOrders: async () => [{ key: key(40), order: order() }], send: async ({ ixs }) => { keys.push(ixs.at(-1).keys.length); return "s"; }, now: () => 1_000_000, log: () => {} });
    return { asked, keys };
  };
  assert.deepEqual(await run(null), { asked: [key(5)], keys: [16] });
  assert.deepEqual(await run({ owner: "11111111111111111111111111111111" }), { asked: [key(5)], keys: [16] });
  assert.deepEqual(await run({ owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" }), { asked: [key(5)], keys: [13] });
});

test("a fill into a plain token needs the owner's output account to exist: a missing one is skipped, the keeper never creates it", async () => {
  const run = async (dstAccount) => {
    const asked = [];
    const rpcPlain = async (method, params) => { if (method === "getAccountInfo" && params[0] === key(5)) { asked.push(params[0]); return { value: dstAccount }; } return rpc(method, params); };
    const sent = [];
    const logs = [];
    const r = await runPass({ cfg, rpc: rpcPlain, openOrders: async () => [{ key: key(40), order: order() }], send: async ({ ixs }) => { sent.push(ixs.length); return "s"; }, now: () => 1_000_000, log: (l) => logs.push(l) });
    return { asked, sent, r, logs };
  };
  const missing = await run(null);
  assert.deepEqual([missing.asked, missing.sent, missing.r.filled, missing.r.skipped], [[key(5)], [], 0, 1]);
  assert.match(missing.logs.at(-1), /the owner's output account is missing/);
  assert.equal((await run({ owner: "11111111111111111111111111111111" })).sent.length, 0, "a system-owned address is no token account");
  const there = await run({ owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" });
  assert.deepEqual([there.sent, there.r.filled], [[2], 1], "the keeper's own fee account and the fill, nothing for the owner");
});

test("an expired order of a plain token is refunded only to an existing owner account; a missing one is skipped", async () => {
  const run = async (ownerAccount) => {
    const rpcRefund = async (method, params) => {
      if (method === "getAccountInfo" && params[1]?.dataSlice?.length === 0) return { value: ownerAccount };
      return rpc(method, params);
    };
    const sent = [];
    const r = await runPass({ cfg, rpc: rpcRefund, openOrders: async () => [{ key: key(42), order: order({ expiry: 5 }) }], send: async ({ ixs }) => { sent.push(ixs.length); return "s"; }, now: () => 1_000_000, log: () => {} });
    return { sent, r };
  };
  assert.deepEqual((await run(null)).sent, []);
  assert.equal((await run(null)).r.skipped, 1);
  const there = await run({ owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" });
  assert.deepEqual([there.sent, there.r.refunded], [[1], 1]);
});

test("a missing output or refund account is skipped for 60 seconds: the next pass makes no account read for that order", async () => {
  const run = async (o, ownerAccount) => {
    const reads = [];
    const rpcMissing = async (method, params) => {
      if (method === "getAccountInfo" && !params[0].startsWith("Sysvar")) { reads.push(params[0]); if (params[0] === key(5) || params[1]?.dataSlice?.length === 0) return { value: ownerAccount }; }
      return rpc(method, params);
    };
    let clock = 1_000_000;
    const failures = new Map();
    const go = () => runPass({ cfg, rpc: rpcMissing, openOrders: async () => [{ key: key(40), order: o }], send: async () => "s", now: () => clock, log: () => {}, failures });
    await go();
    const first = reads.length;
    clock += 30_000;
    const again = await go();
    assert.deepEqual([first > 0, reads.length, again.skipped], [true, first, 1], "the second pass within 60 s reads nothing for the order");
    clock += 31_000;
    await go();
    assert.ok(reads.length > first, "after 60 s the order is read again");
  };
  await run(order(), null); // fill: the owner's output account is missing
  await run(order({ expiry: 5 }), null); // refund: the owner's refund account is missing
});

test("a fill below the keeper's minimum for its output token is skipped", async () => {
  const logs = [];
  const run = (minFillOut) => runPass({ cfg: { ...cfg, minFillOut }, rpc, openOrders: async () => [{ key: key(40), order: order() }], send: async () => "s", now: () => 1_000_000, log: (l) => logs.push(l) });
  assert.equal((await run(new Map())).filled, 1);
  assert.equal((await run(new Map([[pool.mintB, 1_000_000n]]))).skipped, 1, "the output is far below a million");
  assert.match(logs.at(-1), /fill below the keeper's minimum/);
  assert.equal((await run(new Map([[pool.mintA, 1_000_000n]]))).filled, 1, "a minimum on another token does not apply");
});

test("a send that fails is logged and counted, and the pass goes on", async () => {
  const logs = [];
  const r = await runPass({ cfg, rpc, openOrders: async () => [{ key: key(40), order: order() }, { key: key(43), order: order() }], send: async () => { throw new Error("simulation refused it"); }, now: () => 1_000_000, log: (l) => logs.push(l) });
  assert.equal(r.failed, 2);
  assert.match(logs[0], /^order .* not processed: simulation refused it/);
});

test("a transaction that was sent and failed is logged with its signature", async () => {
  const logs = [];
  const r = await runPass({ cfg, rpc, openOrders: async () => [{ key: key(40), order: order() }], send: async () => { throw Object.assign(new Error("failed on chain"), { signature: "sigX" }); }, now: () => 1_000_000, log: (l) => logs.push(l) });
  assert.equal(r.failed, 1);
  assert.equal(logs[0], `tx ${key(40)} sigX failed: failed on chain`);
});

test("an order whose transaction failed is left alone for 60 s, then tried again", async () => {
  let clock = 1_000_000_000, sends = 0;
  const failures = new Map();
  const go = () => runPass({ cfg, rpc, openOrders: async () => [{ key: key(40), order: order() }], send: async () => { sends++; throw new Error("simulation refused it"); }, now: () => clock, log: () => {}, failures });
  assert.equal((await go()).failed, 1);
  clock += 15_000;
  const second = await go();
  assert.deepEqual([sends, second.failed, second.skipped], [1, 0, 1]);
  clock += 50_000;
  assert.equal((await go()).failed, 1);
  assert.equal(sends, 2);
});

test("decisions use the chain's clock, and the host's clock when the sysvar cannot be read", async () => {
  const clock = Buffer.alloc(40); clock.writeBigInt64LE(10n, 32);
  const sent = [];
  const send = async ({ ixs }) => { sent.push(ixs.at(-1).data[0]); return "s"; };
  const expired = { key: key(42), order: order({ expiry: 500 }) };
  // host clock says 1000 (expired), chain clock says 10 (not expired): chain wins, so the order is a fill, not a refund
  const rpcClock = async (m, p) => (m === "getAccountInfo" && p[0].startsWith("Sysvar") ? { value: { data: [clock.toString("base64"), "base64"] } } : rpc(m, p));
  await runPass({ cfg, rpc: rpcClock, openOrders: async () => [expired], send, now: () => 1_000_000, log: () => {} });
  const rpcDown = async (m, p) => { if (m === "getAccountInfo" && p[0].startsWith("Sysvar")) throw new Error("down"); return rpc(m, p); };
  await runPass({ cfg, rpc: rpcDown, openOrders: async () => [expired], send, now: () => 1_000_000, log: () => {} });
  assert.deepEqual(sent, [1, 3]);
});

test("reserves of a canonical-dex pool leave out the protocol-fee counters, and a second order sees the reserves after a fill", async () => {
  const swap = Buffer.alloc(400); swap[0] = 2; swap[1] = 1; swap.writeBigUInt64LE(400_000n, 292); // fees A: the vault holds 1,000,000 but only 600,000 is LP-owned
  let reads = 0;
  const rpcLp = async (m, p) => {
    if (m === "getMultipleAccounts") { reads++; return { value: [{ data: amountBytes(1_000_000n) }, { data: amountBytes(1_000_000n) }, { data: [swap.toString("base64"), "base64"] }] }; }
    return rpc(m, p);
  };
  // 1000 in at 600k/1M reserves quotes ~1659 out; at the raw 1M/1M it would be ~998. A floor of 1500 passes only on the LP-owned reserves.
  const sent = [];
  const r = await runPass({ cfg, rpc: rpcLp, openOrders: async () => [{ key: key(40), order: order({ minOut: 1500 }) }, { key: key(43), order: order({ minOut: 1500 }) }], send: async () => { sent.push(1); return "s"; }, now: () => 1_000_000, log: () => {} });
  assert.equal(r.filled, 2);
  assert.equal(reads, 2); // the reserves are read again after a fill
});

test("a market order whose quote rounds to nothing is skipped, not simulated", () => {
  const p = { ...pool, fees: { tradeNum: 0n, tradeDen: 1n, ownerNum: 0n, ownerDen: 1n } };
  const o = order({ minOut: 0 });
  const d = decide(o, { dexProgram: ORDERS_DEX_PROGRAM, now: 1000n, pool: p, reserves: { a: 1_000_000_000n, b: 1n } });
  assert.equal(d.action, "skip");
  assert.equal(d.reason, "limit not reached");
});

test("the process refuses to start without its settings, with one plain line and no key text", async () => {
  const errors = [];
  const orig = console.error; console.error = (l) => errors.push(l);
  try { assert.equal(await main({}, ["node", "main.mjs"]), 1); } finally { console.error = orig; }
  assert.deepEqual(errors, ["keeper: CHAINS_FILE is not set"]);
});

test("keyFromJson is exported for the check that the key file agrees with itself", () => assert.equal(typeof keyFromJson, "function"));

test("a signed v1 wire carries a valid keeper signature, and the transaction id is that signature", async () => {
  const { generateKeyPairSync, verify } = await import("node:crypto");
  const { buildUnsignedV1Wire, signatureFromSignedV1 } = await import("../lib/solTxV1.mjs");
  const { fillInstructions, signV1 } = await import("./tx.mjs");
  const kp = generateKeyPairSync("ed25519");
  const pub = new PublicKey(kp.publicKey.export({ format: "der", type: "spki" }).subarray(-32));
  const ixs = fillInstructions({ keeper: pub.toBase58(), ordersProgram: ORDERS_PROGRAM, orderKey: key(40), order: order(), pool });
  const wire = buildUnsignedV1Wire({ ixs, feePayer: pub, blockhash: key(7), lastValidBlockHeight: 100, computeUnitLimit: 200_000 });
  assert.equal(wire[0], 0x81);
  const signed = signV1(wire, kp.privateKey);
  assert.ok(verify(null, signed.subarray(0, signed.length - 64), kp.publicKey, signed.subarray(signed.length - 64)));
  assert.equal(signatureFromSignedV1(signed).length > 60, true);
  assert.throws(() => signV1(Uint8Array.from([0x81, 2]), kp.privateKey), /one required signature/);
});
