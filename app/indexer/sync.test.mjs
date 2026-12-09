// syncPool and the store rules, with a fake RPC (serving the real fixtures) and the in-memory store.
import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeRlp, getBytes, hexlify, keccak256, toBeArray } from "ethers";
import { UNKNOWN_GRACE_S, syncPool } from "./sync.mjs";
import { NOT_SERVED, UNKNOWN_HASH } from "./pools.mjs";
import { createMemoryStore, lowestComplete, poolsAddedLate } from "./store.mjs";
import { b58encode, fixture, POOL30, POOL5 } from "./helpers.mjs";

const prices = { forPool: async () => ({ A: 1, B: 150 }) };
const NAMES = ["evm-swap", "sol-swap", "sol-add", "sol-remove"]; // all on pool 30
const txs = Object.fromEntries(NAMES.map((n) => { const t = fixture(n); return [t.transaction.signatures[0], t]; }));
const sigInfo = (t) => ({ signature: t.transaction.signatures[0], slot: t.slot, blockTime: t.blockTime, err: t.meta.err });

/** A fake of rpc.mjs. `history` is every signature of the pool, newest first; `until` and `before` behave as the RPC's do. */
function fakeRpc({ finalized = { slot: 600_000_000, time: 1_800_000_000 }, history, byPool, transactions = txs, behind = false } = {}) {
  const calls = { signatures: [], transaction: [] };
  return {
    calls,
    finalized: async () => finalized,
    async signatures(address, { before, until, minContextSlot } = {}) {
      calls.signatures.push({ address, before, until, minContextSlot });
      if (behind) throw new Error("getSignaturesForAddress: -32016 Minimum context slot has not been reached");
      let list = (byPool?.[address] ?? history).slice();
      if (before) list = list.slice(list.findIndex((s) => s.signature === before) + 1);
      if (until) { const i = list.findIndex((s) => s.signature === until); if (i >= 0) list = list.slice(0, i); }
      return list;
    },
    async transaction(sig) { calls.transaction.push(sig); return transactions[sig] ?? null; },
  };
}
const newestFirst = (list) => list.map(sigInfo).sort((a, b) => b.slot - a.slot);
const history = newestFirst(Object.values(txs));
const deps = (rpc, store, extra = {}) => ({ rpc, store, prices, resolveSender: async () => null, allPools: [POOL30.swapState], ...extra });

test("the first pass reads the whole history, oldest first, and writes the rows, the progress and indexed_through together", async () => {
  const store = createMemoryStore();
  const rpc = fakeRpc({ history });
  const r = await syncPool(POOL30, deps(rpc, store));
  assert.deepEqual(r, { signatures: 4, rows: 4, stopped: null });
  const rows = [...store.state.actions.values()];
  assert.deepEqual(rows.map((x) => x.slot), [...rows.map((x) => x.slot)].sort((a, b) => a - b));
  assert.deepEqual(rows.map((x) => x.kind).sort(), ["add_liquidity", "remove_liquidity", "swap", "swap"]);
  const p = store.state.progress.get(POOL30.swapState);
  assert.equal(p.last_signature, history[0].signature); // the newest
  assert.equal(p.complete_through, 600_000_000);
  assert.deepEqual(store.state.through, { slot: 600_000_000, block_time: 1_800_000_000 });
  assert.equal(store.state.writes, 1);
});

test("rows are priced at index time: USDC at 1, SOL from the feed, reserves and TVL after the transaction", async () => {
  const store = createMemoryStore();
  await syncPool(POOL30, deps(fakeRpc({ history }), store));
  const swap = store.state.actions.get(`${history.find((s) => s.slot === 515069957).signature}:0`);
  assert.equal(swap.usd_value, "0.010000"); // 10,000 raw USDC
  assert.equal(swap.reserve_a_after, "349953969");
  // 349.953969 USDC + 263751209 lamports of SOL at 150 USD
  assert.equal(swap.tvl_usd_after, (349.953969 + 0.263751209 * 150).toFixed(6));
  const add = [...store.state.actions.values()].find((x) => x.kind === "add_liquidity");
  assert.ok(Number(add.usd_value) > 0);
});

test("the next pass asks only for what is new, and moves indexed_through even when nothing happened", async () => {
  const store = createMemoryStore();
  await syncPool(POOL30, deps(fakeRpc({ history }), store));
  const rpc = fakeRpc({ history, finalized: { slot: 600_000_500, time: 1_800_000_200 } });
  const r = await syncPool(POOL30, deps(rpc, store));
  assert.deepEqual(r, { signatures: 0, rows: 0, stopped: null });
  assert.equal(rpc.calls.signatures[0].until, history[0].signature);
  assert.deepEqual(store.state.through, { slot: 600_000_500, block_time: 1_800_000_200 });
  assert.equal(store.state.actions.size, 4);
});

test("a restart over the same history writes nothing twice", async () => {
  const store = createMemoryStore();
  await syncPool(POOL30, deps(fakeRpc({ history }), store));
  store.state.progress.clear(); // as if the progress row were lost: everything is read again
  await syncPool(POOL30, deps(fakeRpc({ history }), store));
  assert.equal(store.state.actions.size, 4);
});

test("chunks: a chunk with more to come is complete only through the slot before its last transaction", async () => {
  const store = createMemoryStore();
  const r = await syncPool(POOL30, deps(fakeRpc({ history }), store, { chunkSize: 1 }));
  assert.equal(r.rows, 4);
  assert.equal(store.state.writes, 4);
  assert.equal(store.state.progress.get(POOL30.swapState).complete_through, 600_000_000);
});

test("a transaction whose trader cannot be decoded stops the pool there: nothing after it, never a row without a trader", async () => {
  // By slot the order is evm-swap, sol-swap, sol-add, sol-remove. Cut the trader account out of sol-add.
  const bad = fixture("sol-add");
  const dex = bad.transaction.message.instructions.find((ix) => ix.programId === POOL30.program);
  dex.accounts = dex.accounts.slice(0, 2);
  const broken = { ...txs, [bad.transaction.signatures[0]]: bad };
  const store = createMemoryStore();
  const r = await syncPool(POOL30, deps(fakeRpc({ history, transactions: broken }), store, { chunkSize: 1 }));
  assert.equal(r.stopped.signature, bad.transaction.signatures[0]);
  assert.match(r.stopped.why, /no trader account/);
  const written = [...store.state.actions.values()];
  assert.deepEqual(written.map((x) => x.kind), ["swap", "swap"]);
  assert.ok(written.every((x) => x.trader));
  const p = store.state.progress.get(POOL30.swapState);
  assert.ok(p.complete_through < bad.slot);
  assert.ok(store.state.through.slot < bad.slot);
  // The next pass starts again at the stuck transaction.
  const rpc = fakeRpc({ history, transactions: broken });
  await syncPool(POOL30, deps(rpc, store, { chunkSize: 1 }));
  assert.equal(rpc.calls.signatures[0].until, p.last_signature);
  assert.equal(store.state.actions.size, 2);
});

test("a transaction no upstream has stops the pool too", async () => {
  const store = createMemoryStore();
  const r = await syncPool(POOL30, deps(fakeRpc({ history, transactions: {} }), store));
  assert.match(r.stopped.why, /no upstream has this transaction/);
  assert.equal(store.state.actions.size, 0);
});

test("a Rome EVM instruction that keeps its transaction in a holder: the sender is looked up from the hash", async () => {
  const t = fixture("evm-swap");
  const hash = Buffer.from("9a995ac6ab859a6cff70be1c154e7e1074f311b9bf79c3c3852bfc2a18c4f819", "hex");
  t.transaction.message.instructions[0].data = b58encode([3, ...new Array(8).fill(0), ...hash, ...new Array(8).fill(0), 0, ...new Array(8).fill(0)]);
  const sig = t.transaction.signatures[0];
  const one = [sigInfo(t)];
  const asked = [];
  const store = createMemoryStore();
  const r = await syncPool(POOL30, deps(fakeRpc({ history: one, transactions: { [sig]: t } }), store, {
    resolveSender: async (program, h) => { asked.push([program, h]); return "0xabc0000000000000000000000000000000000001"; },
  }));
  assert.equal(r.rows, 1);
  const row = [...store.state.actions.values()][0];
  assert.equal(row.trader, "0xabc0000000000000000000000000000000000001");
  assert.equal(row.rubicon_tx_hash, "0x9a995ac6ab859a6cff70be1c154e7e1074f311b9bf79c3c3852bfc2a18c4f819");
  assert.deepEqual(asked, [["RPTWwELXAY4KC9ZPHhaxp7Sq1hHtU3HNEgLbSegCcWf", row.rubicon_tx_hash]]);
  assert.equal("needsSender" in row || "evm_program" in row || "evm_chain_id" in row, false);

  // No answer for the sender: the row is not written empty.
  const store2 = createMemoryStore();
  const r2 = await syncPool(POOL30, deps(fakeRpc({ history: one, transactions: { [sig]: t } }), store2));
  assert.match(r2.stopped.why, /cannot find the EVM sender/);
  assert.equal(store2.state.actions.size, 0);
});

// "Skip it, log it, alert": an action whose EVM sender cannot be determined never stops the pool.
// A holder-form EVM swap (the instruction names the hash only, no log carries the sender) at the slot of the real evm-swap, and the
// real Solana-lane swap after it: whatever happens to the first, the second is written and indexed_through passes both.
const holderTx = (() => {
  const t = fixture("evm-swap");
  const hash = Buffer.from("9a995ac6ab859a6cff70be1c154e7e1074f311b9bf79c3c3852bfc2a18c4f819", "hex");
  t.transaction.message.instructions[0].data = b58encode([3, ...new Array(8).fill(0), ...hash, ...new Array(8).fill(0), 0, ...new Array(8).fill(0)]);
  t.meta.logMessages = (t.meta.logMessages ?? []).filter((l) => !/Program log: from /.test(l));
  return t;
})();
const solSwap = fixture("sol-swap");
const mixed = { [holderTx.transaction.signatures[0]]: holderTx, [solSwap.transaction.signatures[0]]: solSwap };
const mixedHistory = newestFirst(Object.values(mixed));
const SENDER = "0xabc0000000000000000000000000000000000001";
const atSeconds = (s) => () => s * 1000;

test("an unknown hash is asked again for 10 minutes after the block time (the pool waits, nothing is written for it), then goes to unresolved_actions and the pool moves on", async () => {
  const unknown = async () => UNKNOWN_HASH;
  // Inside the grace period: the pool stops at the action, as for any wait. No row, no unresolved row.
  const waiting = createMemoryStore();
  const r1 = await syncPool(POOL30, deps(fakeRpc({ history: mixedHistory, transactions: mixed }), waiting, { resolveSender: unknown, now: atSeconds(holderTx.blockTime + UNKNOWN_GRACE_S - 1) }));
  assert.match(r1.stopped.why, /cannot find the EVM sender/);
  assert.equal(waiting.state.actions.size + waiting.state.unresolved.size, 0);
  // After it: the action is written to unresolved_actions with no trader and a reason, the swap after it is written, nothing stops.
  const store = createMemoryStore();
  const logged = [];
  const r2 = await syncPool(POOL30, deps(fakeRpc({ history: mixedHistory, transactions: mixed }), store, { resolveSender: unknown, now: atSeconds(holderTx.blockTime + UNKNOWN_GRACE_S), onUnresolved: (u) => logged.push(u) }));
  assert.equal(r2.stopped, null);
  assert.equal(r2.rows, 1);
  assert.deepEqual([...store.state.actions.values()].map((x) => x.lane), ["solana"]);
  const [u] = [...store.state.unresolved.values()];
  assert.deepEqual([store.state.unresolved.size, u.trader, u.reason, u.first_seen, u.solana_signature, u.lane, u.rubicon_tx_hash], [1, null, "unknown_hash", holderTx.blockTime + UNKNOWN_GRACE_S, holderTx.transaction.signatures[0], "evm", "0x9a995ac6ab859a6cff70be1c154e7e1074f311b9bf79c3c3852bfc2a18c4f819"]);
  assert.ok(u.usd_value !== null && u.amount_a === "10000"); // every other column is the action's, priced like any
  assert.deepEqual(logged.map((x) => [x.solana_signature, x.ix_index, x.reason]), [[holderTx.transaction.signatures[0], u.ix_index, "unknown_hash"]]);
  assert.deepEqual(store.state.through, { slot: 600_000_000, block_time: 1_800_000_000 }); // indexed_through passed it
  // Another pass writes nothing new and logs nothing.
  logged.length = 0;
  await syncPool(POOL30, deps(fakeRpc({ history: mixedHistory, transactions: mixed }), store, { resolveSender: unknown, now: atSeconds(holderTx.blockTime + 99999), onUnresolved: (u2) => logged.push(u2) }));
  assert.equal(store.state.unresolved.size, 1);
  assert.deepEqual(logged, []);
});

test("a transport error or timeout from the EVM RPC is transient however old the action is: the pool waits, no unresolved row", async () => {
  for (const answer of [async () => null, async () => { throw new Error("timeout"); }]) {
    const store = createMemoryStore();
    const r = await syncPool(POOL30, deps(fakeRpc({ history: mixedHistory, transactions: mixed }), store, { resolveSender: answer, now: atSeconds(holderTx.blockTime + 10 * 86400) }));
    assert.match(r.stopped.why, /cannot find the EVM sender/);
    assert.equal(store.state.actions.size + store.state.unresolved.size, 0);
  }
  // And once the RPC answers, the same pool carries on.
  const store = createMemoryStore();
  const r = await syncPool(POOL30, deps(fakeRpc({ history: mixedHistory, transactions: mixed }), store, { resolveSender: async () => SENDER }));
  assert.deepEqual([r.stopped, r.rows, store.state.unresolved.size], [null, 2, 0]);
});

test("a signed transaction whose signature cannot be recovered is unresolved at once (reason unrecoverable_signature), whatever the RPC could say", async () => {
  const t = fixture("evm-swap");
  const num = (x) => (x === 0n ? "0x" : hexlify(toBeArray(x)));
  const fields = [num(121214n), "0x", "0x01", "0x01", num(300000n), "0x" + "ab".repeat(20), "0x", "0x", []];
  const body = Uint8Array.from([2, ...getBytes(encodeRlp([...fields, num(4n), num(5n), num(777n)]))]); // recovery id 4: the program's recovery fails
  t.transaction.message.instructions[0].data = b58encode([0, 0, ...new Array(8).fill(0), ...body]);
  t.meta.logMessages = (t.meta.logMessages ?? []).filter((l) => !/Program log: from /.test(l));
  const all = { [t.transaction.signatures[0]]: t, [solSwap.transaction.signatures[0]]: solSwap };
  const store = createMemoryStore();
  const asked = [];
  const r = await syncPool(POOL30, deps(fakeRpc({ history: newestFirst(Object.values(all)), transactions: all }), store, { resolveSender: async (...a) => { asked.push(a); return SENDER; }, now: atSeconds(t.blockTime) }));
  assert.deepEqual([r.stopped, r.rows, store.state.unresolved.size, asked.length], [null, 1, 1, 0]);
  const [u] = [...store.state.unresolved.values()];
  assert.deepEqual([u.reason, u.trader, u.status], ["unrecoverable_signature", null, "success"]);
});

test("a successful EVM-lane swap whose Rome EVM instruction cannot be read is unresolved at once (reason unreadable_instruction), the next action is written and the pool does not stop", async () => {
  const t = fixture("evm-swap");
  t.transaction.message.instructions[0].data = b58encode([0, 1, 2, 3]); // none of the layouts
  const all = { [t.transaction.signatures[0]]: t, [solSwap.transaction.signatures[0]]: solSwap };
  const store = createMemoryStore();
  const asked = [];
  const logged = [];
  const r = await syncPool(POOL30, deps(fakeRpc({ history: newestFirst(Object.values(all)), transactions: all }), store, { resolveSender: async (...a) => { asked.push(a); return SENDER; }, now: atSeconds(t.blockTime), onUnresolved: (u) => logged.push(u.reason) }));
  assert.deepEqual([r.stopped, r.rows, store.state.unresolved.size, asked.length, logged], [null, 1, 1, 0, ["unreadable_instruction"]]);
  const [u] = [...store.state.unresolved.values()];
  assert.deepEqual([u.reason, u.trader, u.rubicon_tx_hash, u.status, u.lane, u.kind, "unresolved_reason" in u, "expect_sender" in u], ["unreadable_instruction", null, null, "success", "evm", "swap", false, false]);
  assert.deepEqual([...store.state.actions.values()].map((x) => x.lane), ["solana"]);
  assert.deepEqual(store.state.through, { slot: 600_000_000, block_time: 1_800_000_000 });
});

// A holder form of a wallet-authorized body: the hash names no sender, so two wallets that authorize the same body share it.
// The Ed25519 verifier at index 0 says who signed this one, and only that wallet's EVM RPC answer is taken.
const authTx = (() => {
  const t = structuredClone(holderTx);
  const authHash = Buffer.from("9a995ac6ab859a6cff70be1c154e7e1074f311b9bf79c3c3852bfc2a18c4f819", "hex"); // the hash holderTx names
  const u16 = (v) => [v & 0xff, v >> 8];
  const header = 2 + 14;
  // one entry: signature at header, key after it, the 32 hash bytes as the message
  const data = [1, 0, ...u16(header), ...u16(0xffff), ...u16(header + 64), ...u16(0xffff), ...u16(header + 96), ...u16(32), ...u16(0xffff), ...new Array(64).fill(1), ...new Array(32).fill(7), ...authHash];
  t.transaction.message.instructions.unshift({ programId: "Ed25519SigVerify111111111111111111111111111", accounts: [], data: b58encode(data) });
  for (const g of t.meta.innerInstructions) g.index += 1;
  return t;
})();
const AUTH_SIGNER = "0x" + keccak256(new Uint8Array(32).fill(7)).slice(2 + 24);
const authAll = { [authTx.transaction.signatures[0]]: authTx, [solSwap.transaction.signatures[0]]: solSwap };

test("a holder form of a wallet-authorized body takes the EVM RPC's answer only when it is the Ed25519 signer; another wallet's answer counts as an unknown hash", async () => {
  const run = (resolveSender, now) => { const store = createMemoryStore(); return syncPool(POOL30, deps(fakeRpc({ history: newestFirst(Object.values(authAll)), transactions: authAll }), store, { resolveSender, now })).then((r) => ({ r, store })); };
  // the signer's own answer: written to actions with that trader
  const ok = await run(async () => AUTH_SIGNER, atSeconds(authTx.blockTime));
  assert.deepEqual([ok.r.stopped, ok.r.rows, ok.store.state.unresolved.size], [null, 2, 0]);
  assert.ok([...ok.store.state.actions.values()].some((x) => x.lane === "evm" && x.trader === AUTH_SIGNER));
  // the other wallet's answer, inside the grace period: the pool waits, nothing is written for it, never a wrong trader
  const other = await run(async () => SENDER, atSeconds(authTx.blockTime + UNKNOWN_GRACE_S - 1));
  assert.match(other.r.stopped.why, /cannot find the EVM sender/);
  assert.equal(other.store.state.actions.size + other.store.state.unresolved.size, 0);
  // after the grace period: unresolved as unknown_hash, and the pool moves on
  const late = await run(async () => SENDER, atSeconds(authTx.blockTime + UNKNOWN_GRACE_S));
  assert.deepEqual([late.r.stopped, late.r.rows, late.store.state.unresolved.size], [null, 1, 1]);
  assert.deepEqual([...late.store.state.unresolved.values()].map((u) => [u.reason, u.trader]), [["unknown_hash", null]]);
  assert.ok([...late.store.state.actions.values()].every((x) => x.trader !== SENDER));
});

test("a chain this instance does not serve is no unresolved row either: it is left out and logged", async () => {
  const store = createMemoryStore();
  const r = await syncPool(POOL30, deps(fakeRpc({ history: mixedHistory, transactions: mixed }), store, { resolveSender: async () => NOT_SERVED, now: atSeconds(holderTx.blockTime + 99999) }));
  assert.deepEqual([r.stopped, r.rows, store.state.unresolved.size], [null, 1, 0]);
});

test("one rule for a chain this instance does not serve: a signed DoTx and a holder form of that chain both make no row and do not stop the pool", async () => {
  const signed = fixture("evm-swap"); // a signed DoTx on chain 200010
  const holderForm = structuredClone(signed);
  const hash = Buffer.from("9a995ac6ab859a6cff70be1c154e7e1074f311b9bf79c3c3852bfc2a18c4f819", "hex");
  holderForm.transaction.signatures = [b58encode(new Uint8Array(64).fill(9))];
  holderForm.transaction.message.instructions[0].data = b58encode([3, ...new Array(8).fill(0), ...hash, ...[0x03, 0xe9, 0x01, 0, 0, 0, 0, 0], 0, ...new Array(8).fill(0)]); // chain 125187
  holderForm.slot += 1;
  const all = { [signed.transaction.signatures[0]]: signed, [holderForm.transaction.signatures[0]]: holderForm };
  const skipped = [];
  const served = (program, chain) => chain === 125187;
  for (const [keep, serves] of [[1, served], [0, () => false], [2, () => true]]) {
    const store = createMemoryStore();
    skipped.length = 0;
    const r = await syncPool(POOL30, deps(fakeRpc({ history: Object.values(all).map(sigInfo).sort((a, b) => b.slot - a.slot), transactions: all }), store, {
      servesChain: serves, resolveSender: async () => "0xabc0000000000000000000000000000000000001", onSkipped: (w) => skipped.push(w),
    }));
    assert.equal(r.stopped, null);
    assert.equal(r.rows, keep);
    assert.equal(skipped.length, 2 - keep);
  }
});

test("a price feed that cannot be read ends the pass and writes nothing", async () => {
  const store = createMemoryStore();
  await assert.rejects(syncPool(POOL30, deps(fakeRpc({ history }), store, { prices: { forPool: async () => { throw new Error("feed down"); } } })), /feed down/);
  assert.equal(store.state.writes, 0);
});

test("a price feed that is down does not stop the pool: the rows are written estimated and the pool completes through the finalized slot", async () => {
  const store = createMemoryStore();
  const down = { forPool: async () => ({ A: 1, B: null, feedDown: true }) };
  const r = await syncPool(POOL30, deps(fakeRpc({ history }), store, { prices: down }));
  assert.equal(r.stopped, null);
  assert.equal(r.rows, history.length);
  const rows = [...store.state.actions.values()];
  assert.ok(rows.every((x) => x.price_estimated === (x.status === "success")));
  assert.equal(store.state.progress.get(POOL30.swapState).complete_through, 600_000_000);
});

test("indexed_through is the lowest slot any pool is complete through, and never goes back", async () => {
  const store = createMemoryStore();
  const both = [POOL30.swapState, POOL5.swapState];
  const rpc = (slot) => fakeRpc({ history: [], finalized: { slot, time: 1_800_000_000 + slot } });
  await syncPool(POOL30, deps(rpc(1000), store, { allPools: both }));
  assert.equal(store.state.through.slot, 0); // pool 5 has not reported
  await syncPool(POOL5, deps(rpc(900), store, { allPools: both }));
  assert.deepEqual(store.state.through, { slot: 900, block_time: 1_800_000_900 });
  await syncPool(POOL5, deps(rpc(1200), store, { allPools: both }));
  assert.equal(store.state.through.slot, 1000); // pool 30 is the slow one now
  await syncPool(POOL30, deps(rpc(800), store, { allPools: both })); // a pool's progress does not move backwards either
  assert.equal(store.state.progress.get(POOL30.swapState).complete_through, 1000);
  assert.equal(store.state.through.slot, 1000);
});

test("lowestComplete: null until every configured pool has progress; pools no longer configured do not count", () => {
  const progress = [{ pool: "a", complete_through: 5, complete_time: 50 }, { pool: "old", complete_through: 1, complete_time: 10 }];
  assert.equal(lowestComplete(progress, ["a", "b"]), null);
  assert.deepEqual(lowestComplete(progress, ["a"]), { slot: 5, blockTime: 50 });
});

test("a first start, a later pass and a long-idle pool all list the same way: Helius is the only source and holds the whole history", async () => {
  const store = createMemoryStore();
  const first = fakeRpc({ history });
  const r = await syncPool(POOL30, deps(first, store));
  assert.equal(r.rows, 4); // every row from the first listing
  assert.ok(first.calls.signatures.every((c) => !("paidFirst" in c)), "no per-call routing option");
  assert.equal(first.calls.signatures[0].until, undefined); // nothing anchored yet: the whole history
  const next = fakeRpc({ history });
  await syncPool(POOL30, deps(next, store));
  assert.equal(next.calls.signatures[0].until, history[0].signature); // a later pass lists only what is newer than the last signature
  // A listing error is never retried against another source: it fails the pass.
  const broken = fakeRpc({ history });
  broken.signatures = async () => { throw new Error("getSignaturesForAddress: {\"code\":-32020,\"message\":\"not found\"}"); };
  await assert.rejects(syncPool(POOL30, deps(broken, store)), /-32020/);
});

test("every listing page asks for the finalized slot read first, and an upstream that lags makes the pass fail with nothing written", async () => {
  const store = createMemoryStore();
  const ok = fakeRpc({ history });
  await syncPool(POOL30, deps(ok, store, { chunkSize: 100 }));
  assert.ok(ok.calls.signatures.every((c) => c.minContextSlot === 600_000_000));
  const fresh = createMemoryStore();
  await assert.rejects(syncPool(POOL30, deps(fakeRpc({ history, behind: true }), fresh)), /-32016/);
  assert.equal(fresh.state.writes, 0);
  assert.equal(fresh.state.progress.size, 0);
  assert.equal(fresh.state.through.slot, 0);
});

test("failed junk transactions on the pool do not stop it: the real rows after them are still written", async () => {
  const junk = fixture("sol-swap");
  junk.transaction.signatures = ["junkSignature1"];
  junk.slot = 515069957 + 1; // sits between the real transactions
  junk.meta.err = { InstructionError: [0, "NotEnoughAccountKeys"] };
  const dex = junk.transaction.message.instructions.find((ix) => ix.programId === POOL30.program);
  dex.accounts = [POOL30.swapState]; // names only the swap state
  junk.transaction.message.accountKeys = [junk.transaction.message.accountKeys[0], { pubkey: POOL30.swapState, signer: false, writable: true }];
  junk.meta.innerInstructions = [];
  junk.meta.preTokenBalances = []; junk.meta.postTokenBalances = [];
  const all = { ...txs, junkSignature1: junk };
  const list = newestFirst(Object.values(all));
  const store = createMemoryStore();
  const r = await syncPool(POOL30, deps(fakeRpc({ history: list, transactions: all }), store));
  assert.equal(r.stopped, null);
  assert.equal(store.state.actions.size, 4);
  assert.equal(store.state.progress.get(POOL30.swapState).complete_through, 600_000_000);
});

test("poolsAddedLate: a configured pool with no progress once indexed_through has moved; none on a fresh database", () => {
  assert.deepEqual(poolsAddedLate([{ pool: "a" }], ["a", "b"], 500), ["b"]);
  assert.deepEqual(poolsAddedLate([], ["a", "b"], 0), []);
  assert.deepEqual(poolsAddedLate([{ pool: "a" }, { pool: "b" }], ["a", "b"], 500), []);
});
