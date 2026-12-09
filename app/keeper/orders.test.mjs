import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { quoteExactIn } from "../../sdk/quote.mjs";
import { poolsOfChain } from "./config.mjs";
import { createDiscovery, orderKeysOfTransaction } from "./discover.mjs";
import { decide, effectiveMinOut, ORDER_LEN, parseOrder, quoteOut, quoteTranche } from "./orders.mjs";
import { fillInstructions, refundInstructions } from "./tx.mjs";

const key = (n) => new PublicKey(Buffer.alloc(32, n)).toBase58();
const OWNER = key(1), POOL = key(2), ESCROW = key(3), DST = key(5);
const ORDERS_PROGRAM = key(60), ORDERS_DEX_PROGRAM = key(61); // from the chain's orders entry in chains.yaml

function orderBytes(o = {}) {
  const b = Buffer.alloc(ORDER_LEN);
  const d = { init: 1, status: 0, aToB: 1, remaining: 1_000n, tranche: 1_000n, minOut: 5n, interval: 0n, last: 0n, expiry: 2_000_000_000n, fee: 10, ...o };
  b[0] = d.init; b[2] = d.status;
  new PublicKey(OWNER).toBuffer().copy(b, 3); new PublicKey(POOL).toBuffer().copy(b, 35);
  new PublicKey(ESCROW).toBuffer().copy(b, 67); new PublicKey(DST).toBuffer().copy(b, 131);
  b[171] = d.aToB;
  b.writeBigUInt64LE(d.remaining, 180); b.writeBigUInt64LE(d.tranche, 188); b.writeBigUInt64LE(d.minOut, 196); b.writeBigUInt64LE(d.interval, 204);
  b.writeBigInt64LE(d.last, 212); b.writeBigInt64LE(d.expiry, 220); b.writeUInt16LE(d.fee, 228);
  return b;
}
const fees = { tradeNum: 25n, tradeDen: 10_000n, ownerNum: 5n, ownerDen: 10_000n };
const pool = { swapState: POOL, program: ORDERS_DEX_PROGRAM, fees, mintA: key(10), mintB: key(11), vaultA: key(12), vaultB: key(13), authority: key(14), poolMint: key(15) };
const reserves = { a: 1_000_000n, b: 1_000_000n };
const NOW = 1_000n;

test("order parsing reads every field at its offset", () => {
  const o = parseOrder(orderBytes({ minOut: 777n, fee: 25, interval: 60n, last: 99n }));
  assert.deepEqual([o.owner, o.pool, o.inputEscrow, o.dstAta], [OWNER, POOL, ESCROW, DST]);
  assert.deepEqual([o.status, o.aToB, o.remainingIn, o.trancheIn, o.minOutPerTranche, o.intervalSecs, o.lastExecTs, o.expiryTs, o.keeperFeeBps], [0, true, 1000n, 1000n, 777n, 60n, 99n, 2_000_000_000n, 25]);
  assert.throws(() => parseOrder(Buffer.alloc(10)), /230 bytes/);
});

test("the curve mirror equals sdk/quote.mjs, unit for unit", () => {
  for (const [amountIn, reserveIn, reserveOut] of [[1_000n, 1_000_000n, 2_000_000n], [123_456_789n, 5_000_000_000n, 77_000_000n], [1n, 10n, 10n]]) {
    assert.equal(quoteOut({ amountIn, reserveIn, reserveOut, fees }), quoteExactIn({ amountIn, reserveIn, reserveOut, fees }).amountOut);
  }
});

test("fillability: the fee comes off the input first, then the quote must reach the floor", () => {
  const o = parseOrder(orderBytes({ remaining: 100_000n, tranche: 100_000n, fee: 50 }));
  const q = quoteTranche(o, { fees, reserveIn: 1_000_000n, reserveOut: 1_000_000n });
  assert.equal(q.fee, 500n);
  assert.equal(q.amountOut, quoteExactIn({ amountIn: 99_500n, reserveIn: 1_000_000n, reserveOut: 1_000_000n, fees }).amountOut);
  // The floor sits exactly at the quote: fillable; one unit above: not.
  const at = parseOrder(orderBytes({ remaining: 100_000n, tranche: 100_000n, fee: 50, minOut: q.amountOut }));
  const above = parseOrder(orderBytes({ remaining: 100_000n, tranche: 100_000n, fee: 50, minOut: q.amountOut + 1n }));
  assert.equal(decide(at, { dexProgram: ORDERS_DEX_PROGRAM, now: NOW, pool, reserves }).action, "fill");
  assert.deepEqual(decide(above, { dexProgram: ORDERS_DEX_PROGRAM, now: NOW, pool, reserves }), { action: "skip", reason: "limit not reached" });
});

test("the last, smaller tranche of a DCA order gets a proportional, rounded-up floor", () => {
  const o = parseOrder(orderBytes({ remaining: 250n, tranche: 1000n, minOut: 101n }));
  assert.equal(effectiveMinOut(o, 250n), 26n); // ceil(101 * 250 / 1000)
  assert.equal(effectiveMinOut(o, 1000n), 101n);
});

test("a fill below the keeper's minimum is skipped, one at the minimum is filled", () => {
  const o = parseOrder(orderBytes({ remaining: 100_000n, tranche: 100_000n, fee: 50 }));
  const out = quoteTranche(o, { fees, reserveIn: 1_000_000n, reserveOut: 1_000_000n }).amountOut;
  const ctx = { dexProgram: ORDERS_DEX_PROGRAM, now: NOW, pool, reserves };
  assert.equal(decide(o, { ...ctx, minFillOut: out }).action, "fill");
  assert.deepEqual(decide(o, { ...ctx, minFillOut: out + 1n }), { action: "skip", reason: "fill below the keeper's minimum" });
  assert.equal(decide(o, ctx).action, "fill", "no minimum set: nothing is skipped as dust");
  // a floor the market misses is still reported as such, and an expired dust order is still refunded
  const miss = parseOrder(orderBytes({ remaining: 100_000n, tranche: 100_000n, fee: 50, minOut: out + 1n }));
  assert.equal(decide(miss, { ...ctx, minFillOut: out + 5n }).reason, "limit not reached");
  assert.equal(decide(parseOrder(orderBytes({ expiry: 500n })), { ...ctx, minFillOut: out + 5n }).action, "refund");
});

test("decisions: expired refunds, a DCA waits for its interval, unknown or unfillable pools are skipped with the reason", () => {
  const open = parseOrder(orderBytes());
  assert.equal(decide(parseOrder(orderBytes({ expiry: 500n })), { dexProgram: ORDERS_DEX_PROGRAM, now: NOW, pool: undefined }).action, "refund"); // no pool needed
  assert.deepEqual(decide(parseOrder(orderBytes({ interval: 600n, last: 900n })), { dexProgram: ORDERS_DEX_PROGRAM, now: NOW, pool, reserves }), { action: "skip", reason: "interval has not elapsed" });
  assert.match(decide(open, { dexProgram: ORDERS_DEX_PROGRAM, now: NOW, pool: undefined }).reason, /not in the chains file/);
  assert.equal(decide(parseOrder(orderBytes({ status: 1 })), { dexProgram: ORDERS_DEX_PROGRAM, now: NOW, pool, reserves }).reason, "not open");
  // A pool of any other dex cannot be filled by the orders program (it is pinned to one dex).
  assert.match(decide(open, { dexProgram: ORDERS_DEX_PROGRAM, now: NOW, pool: { ...pool, program: "396y8Z3JwZ24mJ14uzbsFNsLRvPd4SkG7kicRu3MkZFN" }, reserves }).reason, new RegExp(`only through dex ${ORDERS_DEX_PROGRAM.slice(0, 8)}`));
  assert.equal(decide(open, { dexProgram: ORDERS_DEX_PROGRAM, now: NOW, pool, reserves }).action, "fill");
  // A sell is priced on the other side of the pool.
  assert.equal(decide(parseOrder(orderBytes({ aToB: 0, minOut: 600_000n })), { dexProgram: ORDERS_DEX_PROGRAM, now: NOW, pool, reserves: { a: 1_000_000n, b: 1_000n } }).reason, "limit not reached");
});

test("a pool of the dex a mainnet build pins is fillable when the keeper is told that dex", () => {
  const other = "396y8Z3JwZ24mJ14uzbsFNsLRvPd4SkG7kicRu3MkZFN";
  const open = parseOrder(orderBytes());
  assert.equal(decide(open, { now: NOW, pool: { ...pool, program: other }, reserves, dexProgram: other }).action, "fill");
  assert.match(decide(open, { now: NOW, pool, reserves, dexProgram: other }).reason, /only through dex 396y8Z3J/);
});

test("a tier with a missing field is refused by name", () => {
  assert.throws(() => poolsOfChain({ dex: { tiers: [{ swapState: "x" }] } }), /has no vaultA/);
});

test("fill and refund instructions: the orders program's account order, the keeper pays", () => {
  const order = parseOrder(orderBytes());
  const fill = fillInstructions({ keeper: key(20), ordersProgram: ORDERS_PROGRAM, orderKey: key(4), order, pool });
  assert.equal(fill.length, 2);
  const exec = fill[1];
  assert.equal(exec.programId.toBase58(), ORDERS_PROGRAM, "the chain's orders program, as passed in");
  assert.deepEqual([...exec.data], [1]);
  assert.equal(exec.keys.length, 13);
  assert.ok(exec.keys.every((k) => !k.isSigner));
  const refund = refundInstructions({ ordersProgram: ORDERS_PROGRAM, orderKey: key(4), order, escrowMint: key(10) });
  assert.equal(refund.length, 1);
  assert.deepEqual([...refund[0].data], [3]);
  assert.deepEqual([0, 1, 2].map((i) => refund[0].keys[i].pubkey.toBase58()), [key(4), OWNER, ESCROW]);
});

const WSOL = "So11111111111111111111111111111111111111112";
const ataOf = (mint, owner) => getAssociatedTokenAddressSync(new PublicKey(mint), new PublicKey(owner), true).toBase58();

test("a fill of a plain token creates only the keeper's own fee account, never the owner's output account (13 accounts)", () => {
  const fill = fillInstructions({ keeper: key(20), ordersProgram: ORDERS_PROGRAM, orderKey: key(4), order: parseOrder(orderBytes()), pool });
  assert.equal(fill.length, 2);
  assert.equal(fill[0].keys[0].pubkey.toBase58(), key(20), "the keeper pays its own account");
  assert.equal(fill[0].keys[2].pubkey.toBase58(), key(20), "which it owns");
  assert.ok(!fill.some((ix) => ix.keys.some((k) => k.pubkey.toBase58() === ataOf(pool.mintB, OWNER))));
  assert.equal(fill[1].keys.length, 13);
  assert.equal(fill[1].keys[2].pubkey.toBase58(), DST);
});

test("a fill whose output is native SOL and whose owner has no wSOL account pays plain SOL: a keeper-funded wSOL account of the order PDA, 16 accounts", () => {
  const wsolPool = { ...pool, mintB: WSOL };
  const fill = fillInstructions({ keeper: key(20), ordersProgram: ORDERS_PROGRAM, orderKey: key(4), order: parseOrder(orderBytes()), pool: wsolPool, dstExists: false });
  assert.equal(fill.length, 3);
  const tmp = ataOf(WSOL, key(4));
  // the only output account created is the order PDA's, paid by the keeper; the owner's wSOL account is never created
  assert.equal(fill[1].keys[1].pubkey.toBase58(), tmp);
  assert.equal(fill[1].keys[0].pubkey.toBase58(), key(20));
  assert.ok(!fill.some((ix) => ix.keys.some((k) => k.pubkey.toBase58() === ataOf(WSOL, OWNER))));
  const exec = fill[2];
  assert.equal(exec.keys.length, 16);
  assert.equal(exec.keys[2].pubkey.toBase58(), DST, "the slot still names the address the order records");
  assert.deepEqual([13, 14, 15].map((i) => [exec.keys[i].pubkey.toBase58(), exec.keys[i].isSigner, exec.keys[i].isWritable]), [[tmp, false, true], [key(20), false, true], [OWNER, false, true]]);
});

test("a fill whose output is native SOL and whose owner has the wSOL account pays that account: 13 accounts, nothing created for the owner", () => {
  const wsolPool = { ...pool, mintB: WSOL };
  const fill = fillInstructions({ keeper: key(20), ordersProgram: ORDERS_PROGRAM, orderKey: key(4), order: parseOrder(orderBytes()), pool: wsolPool, dstExists: true });
  assert.equal(fill.length, 2);
  assert.equal(fill[1].keys.length, 13);
  assert.equal(fill[1].keys[2].pubkey.toBase58(), DST);
  assert.ok(!fill.some((ix) => ix.keys.some((k) => k.pubkey.toBase58() === ataOf(WSOL, key(4)))));
});

test("a native SOL input (the keeper fee in wSOL) does not change the 13-account fill", () => {
  const wsolPool = { ...pool, mintA: WSOL };
  const fill = fillInstructions({ keeper: key(20), ordersProgram: ORDERS_PROGRAM, orderKey: key(4), order: parseOrder(orderBytes()), pool: wsolPool });
  assert.equal(fill.at(-1).keys.length, 13);
  assert.equal(fill.at(-1).keys[2].pubkey.toBase58(), DST);
});

test("a refund of a wSOL escrow creates no owner token account and names the owner's canonical wSOL address, which the program reads", () => {
  const order = parseOrder(orderBytes());
  const refund = refundInstructions({ ordersProgram: ORDERS_PROGRAM, orderKey: key(4), order, escrowMint: WSOL });
  assert.equal(refund.length, 1);
  assert.deepEqual([...refund[0].data], [3]);
  assert.deepEqual([0, 1, 2, 3].map((i) => refund[0].keys[i].pubkey.toBase58()), [key(4), OWNER, ESCROW, ataOf(WSOL, OWNER)]);
  // a plain token refunds into the owner's existing account: the keeper creates nothing for the owner
  const plain = refundInstructions({ ordersProgram: ORDERS_PROGRAM, orderKey: key(4), order, escrowMint: key(10) });
  assert.equal(plain.length, 1);
  assert.equal(plain[0].keys[3].pubkey.toBase58(), ataOf(key(10), OWNER));
});

test("the Execute accounts are the 13 of orders/src/instruction.rs, in that order, with its signer and writable flags", () => {
  const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "orders", "src", "instruction.rs"), "utf8");
  const doc = src.match(/Accounts \(13\): `\[([^\]]*)\]`/s);
  assert.ok(doc, "instruction.rs documents the 13 Execute accounts");
  const spec = doc[1].replace(/\/\/\/|\n/g, " ").split(",").map((x) => x.trim()).filter(Boolean).map((x) => ({ name: x.replace(/\(.*\)/, ""), signer: /\(s/.test(x), writable: /\(.*w/.test(x) }));
  assert.equal(spec.length, 13);
  const KEEPER_FEE = getAssociatedTokenAddressSync(new PublicKey(pool.mintA), new PublicKey(key(20)), true).toBase58();
  const byName = { order: key(4), input_escrow: ESCROW, dst_ata: DST, keeper_fee: KEEPER_FEE, dex_program: pool.program, pool: POOL, pool_authority: key(14), src_vault: key(12), dst_vault: key(13), pool_mint: key(15), src_mint: key(10), dst_mint: key(11), token_program: TOKEN_PROGRAM_ID.toBase58() };
  assert.deepEqual(spec.map((s) => s.name), Object.keys(byName));
  const exec = fillInstructions({ keeper: key(20), ordersProgram: ORDERS_PROGRAM, orderKey: key(4), order: parseOrder(orderBytes()), pool }).at(-1);
  assert.deepEqual(exec.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), spec.map((s) => [byName[s.name], s.signer, s.writable]));
});

test("discovery finds order accounts in outer and inner instructions, and falls back to signatures when getProgramAccounts fails", async () => {
  const ORD = ORDERS_PROGRAM;
  const tx = { transaction: { message: { instructions: [{ programId: ORD, accounts: [key(30), key(31)] }, { programId: key(99), accounts: [key(32)] }] } }, meta: { innerInstructions: [{ instructions: [{ programId: ORD, accounts: [key(33)] }] }] } };
  assert.deepEqual([...orderKeysOfTransaction(tx, ORDERS_PROGRAM)].sort(), [key(30), key(33)].sort());
  assert.deepEqual([...orderKeysOfTransaction(tx, key(99))], [key(32)], "only the given orders program counts");
  const calls = [];
  const data = (b) => [b.toString("base64"), "base64"];
  const rpc = async (method, params) => {
    calls.push(method);
    if (method === "getProgramAccounts") throw new Error("timed out");
    if (method === "getSignaturesForAddress") return [{ signature: "sig1", err: null }];
    if (method === "getTransaction") return tx;
    if (method === "getMultipleAccounts") return { value: params[0].map((k) => (k === key(30) ? { owner: ORD, data: data(orderBytes()) } : k === key(33) ? { owner: ORD, data: data(orderBytes({ status: 1 })) } : null)) };
  };
  const logs = [];
  const open = createDiscovery(rpc, (l) => logs.push(l), ORDERS_PROGRAM);
  const found = await open();
  assert.deepEqual(found.map((f) => f.key), [key(30)]); // key(33) is filled, not open
  assert.match(logs[0], /getProgramAccounts is not available/);
  await open(); // second pass: no gPA retry
  assert.equal(calls.filter((c) => c === "getProgramAccounts").length, 1);
});

test("an order whose transaction could not be read on one pass is still found on the next", async () => {
  const ORD = ORDERS_PROGRAM;
  const tx = { transaction: { message: { instructions: [{ programId: ORD, accounts: [key(30)] }] } } };
  const data = [orderBytes().toString("base64"), "base64"];
  let txCalls = 0, sigCalls = 0;
  const seenUntil = [];
  const rpc = async (method, params) => {
    if (method === "getSignaturesForAddress") { if (params[1].limit === 1) return []; /* the start anchor */ seenUntil.push(params[1].until); return sigCalls++ === 0 ? [{ signature: "sig1", err: null }] : []; }
    if (method === "getTransaction") { if (txCalls++ === 0) throw new Error("timed out"); return tx; }
    if (method === "getMultipleAccounts") { assert.equal(params[1].commitment, "confirmed"); return { value: params[0].map(() => ({ owner: ORD, data })) }; }
    throw new Error(`unexpected ${method}`);
  };
  const logs = [];
  const open = createDiscovery(async (m, p) => { if (m === "getProgramAccounts") throw new Error("timed out"); return rpc(m, p); }, (l) => logs.push(l), ORDERS_PROGRAM);
  assert.deepEqual(await open(), []);
  assert.ok(logs.some((l) => /1 transactions .* could not be read/.test(l)));
  assert.deepEqual((await open()).map((f) => f.key), [key(30)]);
});

test("an order account that is not there yet is kept until a read at or after its signature's slot, and forgotten only after it closes", async () => {
  const ORD = ORDERS_PROGRAM;
  const tx = { transaction: { message: { instructions: [{ programId: ORD, accounts: [key(30)] }] } } };
  const data = [orderBytes().toString("base64"), "base64"];
  const reads = [[99, null], [100, "live"], [101, null]]; // [the read's slot, the account]: a lagging read, the account, then closed
  let n = 0;
  const rpc = async (method) => {
    if (method === "getProgramAccounts") throw new Error("x");
    if (method === "getSignaturesForAddress") return n === 0 ? [{ signature: "sig1", err: null, slot: 100 }] : [];
    if (method === "getTransaction") return tx;
    if (method === "getMultipleAccounts") { const [slot, st] = reads[n++]; return { context: { slot }, value: [st ? { owner: ORD, data } : null] }; }
  };
  const open = createDiscovery(rpc, () => {}, ORDERS_PROGRAM);
  assert.deepEqual(await open(), []); // the node was behind (slot 99 < 100): not visible yet, kept
  assert.equal((await open()).length, 1); // now it is
  assert.deepEqual(await open(), []); // closed (read at slot 101 >= 100): forgotten
  const before = n;
  await open();
  assert.equal(n, before); // nothing left to ask about
});

test("a closed old order, never seen live, is read once and then forgotten", async () => {
  const ORD = ORDERS_PROGRAM;
  const tx = { transaction: { message: { instructions: [{ programId: ORD, accounts: [key(30)] }] } } };
  let reads = 0;
  const rpc = async (method) => {
    if (method === "getProgramAccounts") throw new Error("x");
    if (method === "getSignaturesForAddress") return reads === 0 ? [{ signature: "sig1", err: null, slot: 50 }] : [];
    if (method === "getTransaction") return tx;
    if (method === "getMultipleAccounts") { reads++; return { context: { slot: 200 }, value: [null] }; }
  };
  const open = createDiscovery(rpc, () => {}, ORDERS_PROGRAM);
  assert.deepEqual(await open(), []);
  await open(); await open();
  assert.equal(reads, 1);
});

test("a read that carries no slot never makes the keeper forget an order", async () => {
  const ORD = ORDERS_PROGRAM;
  const tx = { transaction: { message: { instructions: [{ programId: ORD, accounts: [key(30)] }] } } };
  let reads = 0;
  const rpc = async (method) => {
    if (method === "getProgramAccounts") throw new Error("x");
    if (method === "getSignaturesForAddress") return reads === 0 ? [{ signature: "sig1", err: null, slot: 50 }] : [];
    if (method === "getTransaction") return tx;
    if (method === "getMultipleAccounts") { reads++; return { value: [null] }; }
  };
  const open = createDiscovery(rpc, () => {}, ORDERS_PROGRAM);
  await open(); await open();
  assert.equal(reads, 2);
});
