// The Rome EVM instruction forms on real Hadrian transactions (fixtures/). Found live: every pool stopped at its
// first old transaction with "cannot read the EVM transaction in the Rome EVM instruction". Those three transactions are
// plain DoTx from before the priority fee existed in the instruction data (an older Rome EVM program build), not holder forms.
// The senders of the three stuck transactions, the DoTxIterative and the DoTxUnsigned were compared with eth_getTransactionByHash
// on Hadrian's EVM RPC (chains.yaml). The old holder forms are older than the RPC's history: their sender is the one
// the program logged.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { load } from "js-yaml";
import { normalizeChains, servedChains } from "../lib/chains/core.mjs";
import { b58decode, parseDexTx } from "../lib/indexer-core.mjs";
import { decodeRomeEvmIx } from "../lib/romeEvmTx.mjs";
import { NOT_SERVED, UNKNOWN_HASH, buildPools, createSenderLookup, evmRpcsByProgram } from "./pools.mjs";
import { fixture } from "./helpers.mjs";
import { closedDexPools } from "./fixtures/closedDex.mjs";
import { createMemoryStore } from "./store.mjs";
import { syncPool } from "./sync.mjs";

// The three plain DoTx are on Hadrian's pools; the holder forms and the flag-4 DoTx are on the pools of the closed dex.
const pools = [...buildPools(servedChains(normalizeChains(load(fs.readFileSync(new URL("../chains.yaml", import.meta.url), "utf8"))))), ...closedDexPools()];
const TRADER = "0x3403e0de09bc76ca7d74762f264e4f6b649a0562";

// The three signatures a pool stopped at, one per Hadrian pool (0.30%, 1.00%, 0.05%).
const STUCK = [
  { file: "hadrian-dotx-no-priority-1", pool: "5td2ALwhjWYo58ABkSWht9HzVSLKxppxcAMbUV64TiKt", hash: "0x0a24b221bf094871448bffa8b84626d71867eb1770d8d6fb44f2bbc58c25d0db", amountB: "8784248" },
  { file: "hadrian-dotx-no-priority-2", pool: "AJ5ZjjX6UiJ6pU3yQGRN6cVZB6n2EQZGPFi6b3yRqjff", hash: "0x5d6b139ccfdef25999d8b0756ac4359dc0946b43dffeb30cbfec7346cac74071", amountB: "9298342" },
  { file: "hadrian-dotx-no-priority-3", pool: "9zod7AYEDVTr1goUP4Kpsrf3Yqse3YDgW7ALRocEG8WR", hash: "0x81ba633b72f709784256f85c3888d0f6d3d94987427df97ed72a92ecfb4460ec", amountB: "9382097" },
];

for (const s of STUCK) {
  test(`${s.file}: an old DoTx without a priority fee gives the trader, the hash and the swap`, () => {
    const t = fixture(s.file);
    const pool = pools.find((p) => p.swapState === s.pool);
    const r = parseDexTx(t, pool, { program: pool.program, romeEvm: pool.romeEvm });
    assert.deepEqual(r.problems, []);
    assert.equal(r.actions.length, 1);
    const a = r.actions[0];
    assert.equal(a.lane, "evm");
    assert.equal(a.kind, "swap");
    assert.equal(a.trader, TRADER);
    assert.equal(a.needsSender, false);
    assert.equal(a.rubicon_tx_hash, s.hash);
    assert.equal(a.amount_a, "1000000");
    assert.equal(a.amount_b, s.amountB);
  });
}

// Real instructions of Hadrian's Rome EVM program, one per form. evmRpcFrom is what Hadrian's EVM RPC answered to
// eth_getTransactionByHash(evmHash) (null: it does not know the hash). The holder-iterative one is on chain 121215,
// which has no RPC in chains.yaml, so only its hash and chain id can be read off.
const forms = fixture("hadrian-rome-evm-forms");
for (const f of forms) {
  test(`${f.form}: the real instruction ${f.signature.slice(0, 8)} gives the EVM hash${f.evmRpcFrom ? " and the sender the EVM RPC reports" : " and the chain it ran on"}`, () => {
    const got = decodeRomeEvmIx(b58decode(f.data), { signature: f.signature, topIndex: f.topIndex, signer: f.signer });
    assert.equal(got?.hash, f.evmHash);
    if (f.evmRpcFrom) assert.equal(got.sender, f.evmRpcFrom);
    else { assert.equal(got.sender, null); assert.equal(got.chainId, f.evmChain); }
  });
}

// The real DoTxHolder on Hadrian's chain (200010): the instruction has the hash only; the program logged the sender.
const holder = fixture("hadrian-dotx-holder-1");
const holderPool = pools.find((p) => p.swapState === "7BKUfZymmGuAypvPUWjHfbMV8A3LYVxakJkBSJ9UzPCo");
const parseHolder = (t) => parseDexTx(t, holderPool, { program: holderPool.program, romeEvm: holderPool.romeEvm });
const HOLDER_HASH = "0xc82a20821da0b03a383af4e2cd76b63d4346b10bc5df755dcdf71ef62c2ec051";
const HADRIAN_EVM = "RPTWwELXAY4KC9ZPHhaxp7Sq1hHtU3HNEgLbSegCcWf";
const HOLDER_FROM = "0x1f4946be340f06c46a50e65084790968abcc48f6";

test("DoTxHolder: the hash and chain come from the instruction, the sender from the program's own log", () => {
  const r = parseHolder(holder);
  assert.deepEqual(r.problems, []);
  assert.equal(r.actions.length, 1);
  assert.equal(r.actions[0].rubicon_tx_hash, HOLDER_HASH);
  assert.equal(r.actions[0].trader, HOLDER_FROM);
  assert.equal(r.actions[0].needsSender, false);
});

test("DoTxHolder without the log: the row asks for the sender by hash on the instruction's own chain; a forged log is no answer", () => {
  const t = structuredClone(holder);
  t.meta.logMessages = t.meta.logMessages.filter((l) => !/Program log: from /.test(l));
  const a = parseHolder(t).actions[0];
  assert.deepEqual([a.needsSender, a.trader, a.rubicon_tx_hash, a.evm_chain_id], [true, null, HOLDER_HASH, 200010]);
  // A program the EVM program called writes the same text inside its own call: it does not count.
  const at = t.meta.logMessages.findIndex((l) => /invoke \[2\]/.test(l));
  t.meta.logMessages.splice(at + 1, 0, "Program log: from " + "ab".repeat(20));
  assert.equal(parseHolder(t).actions[0].needsSender, true);
  // Nor does one that is not straight after Init, even at the top of the call stack.
  const forged = structuredClone(holder);
  const init = forged.meta.logMessages.indexOf("Program log: Init");
  forged.meta.logMessages.splice(init + 2, 0, "Program log: from " + "ab".repeat(20));
  forged.meta.logMessages.splice(init + 2, 0, "Program log: Execute");
  assert.equal(parseHolder(forged).actions[0].trader, HOLDER_FROM); // the real one is still the only one that counts
  forged.meta.logMessages.splice(init + 1, 1); // take the real one out
  assert.equal(parseHolder(forged).actions[0].needsSender, true);
});

test("DoTxHolder: the sender lookup answers what the chain's EVM RPC says, a chain it does not serve is skipped, an unknown hash is UNKNOWN_HASH (sync.test.mjs: it waits, then goes to unresolved_actions)", async () => {
  const rpcs = evmRpcsByProgram(servedChains(normalizeChains(load(fs.readFileSync(new URL("../chains.yaml", import.meta.url), "utf8")))));
  const answer = (result) => async () => ({ json: async () => ({ result }) });
  assert.equal(await createSenderLookup(rpcs, answer({ hash: HOLDER_HASH, from: HOLDER_FROM }))(HADRIAN_EVM, HOLDER_HASH, 200010), HOLDER_FROM);
  assert.equal(await createSenderLookup(rpcs, answer(null))(HADRIAN_EVM, HOLDER_HASH, 200010), UNKNOWN_HASH);
  assert.equal(await createSenderLookup(rpcs, answer({ hash: HOLDER_HASH, from: HOLDER_FROM }))(HADRIAN_EVM, HOLDER_HASH, 121215), NOT_SERVED);
});

// Two more real old transactions from the closed dex's pools, which read like the stuck ones: a DoTxHolder with a second
// pool, and a DoTx whose fee header is flag 4 + recipient + base price (no priority fee).
test("the other old Hadrian forms: a second DoTxHolder (sender in the log) and a flag-4 DoTx (sender from the signature, the log agrees)", () => {
  const p = (addr) => pools.find((x) => x.swapState === addr);
  const run = (file, addr) => parseDexTx(fixture(file), p(addr), { program: p(addr).program, romeEvm: p(addr).romeEvm });
  const h2 = run("hadrian-dotx-holder-2", "9GBQXmk3febUYDHtZkrDaeDdt99b9NHZi9pDjqRjMcRY");
  assert.deepEqual(h2.problems, []);
  assert.deepEqual([h2.actions[0].trader, h2.actions[0].rubicon_tx_hash], [TRADER, "0xa3c28e919ddfc1fe62771119c6382560d58d640be1ce0a453fe65b4f7d14baca"]);
  const f4 = run("hadrian-dotx-flag4", "DGN698hwXTmgGZAurTCHgZn2eus7DHL25b7AYYcZgdRi");
  assert.deepEqual(f4.problems, []);
  assert.deepEqual([f4.actions[0].trader, f4.actions[0].rubicon_tx_hash, f4.actions[0].needsSender], ["0xc5dd0c5d2bd6814b9f0314cf508c0930a7f03950", "0x9581852e91b2aed1780177deb0b7e00ca6750be3508d336bff77982b690cc357", false]);
  assert.ok(fixture("hadrian-dotx-flag4").meta.logMessages.includes("Program log: from c5dd0c5d2bd6814b9f0314cf508c0930a7f03950"));
});

// Every real old Hadrian transaction in fixtures/ through syncPool with an EVM RPC that knows no hash at all (Hadrian's does not know
// the old holder forms): each either resolves from the instruction or the program's own log, or lands in unresolved_actions after the
// grace period; none stops its pool. The three stuck ones (stuck-sigs: 3tzQbk7a, 4j4T6xLb, 4rVCD7eS) resolve: plain DoTx, sender from the signature.
const REAL = [
  { file: "hadrian-dotx-no-priority-1", pool: STUCK[0].pool, sender: TRADER, via: "the signature" },
  { file: "hadrian-dotx-no-priority-2", pool: STUCK[1].pool, sender: TRADER, via: "the signature" },
  { file: "hadrian-dotx-no-priority-3", pool: STUCK[2].pool, sender: TRADER, via: "the signature" },
  { file: "hadrian-dotx-holder-1", pool: "7BKUfZymmGuAypvPUWjHfbMV8A3LYVxakJkBSJ9UzPCo", sender: HOLDER_FROM, via: "the program's log" },
  { file: "hadrian-dotx-holder-2", pool: "9GBQXmk3febUYDHtZkrDaeDdt99b9NHZi9pDjqRjMcRY", sender: TRADER, via: "the program's log" },
  { file: "hadrian-dotx-flag4", pool: "DGN698hwXTmgGZAurTCHgZn2eus7DHL25b7AYYcZgdRi", sender: "0xc5dd0c5d2bd6814b9f0314cf508c0930a7f03950", via: "the signature" },
];
for (const withoutLog of [false, true]) {
  for (const f of REAL) {
    test(`${f.file}${withoutLog ? " without the program's log" : ""} through syncPool: ${withoutLog && f.via === "the program's log" ? "unresolved_actions (unknown_hash)" : `resolves from ${f.via}`}, the pool does not stop`, async () => {
      const t = fixture(f.file);
      if (withoutLog) t.meta.logMessages = t.meta.logMessages.filter((l) => !/Program log: from /.test(l));
      const pool = pools.find((p) => p.swapState === f.pool);
      const store = createMemoryStore();
      const rpc = {
        finalized: async () => ({ slot: t.slot + 100, time: t.blockTime + 60 }), 
        signatures: async () => [{ signature: t.transaction.signatures[0], slot: t.slot, blockTime: t.blockTime, err: null }],
        transaction: async () => t,
      };
      const r = await syncPool(pool, { rpc, store, prices: { forPool: async () => ({ A: 1, B: 150 }) }, resolveSender: async () => UNKNOWN_HASH, allPools: [f.pool], now: () => (t.blockTime + 3600) * 1000 });
      assert.equal(r.stopped, null);
      assert.equal(store.state.through.slot, t.slot + 100); // indexed_through passed it
      if (withoutLog && f.via === "the program's log") {
        assert.deepEqual([store.state.actions.size, [...store.state.unresolved.values()].map((u) => [u.reason, u.trader])], [0, [["unknown_hash", null]]]);
      } else {
        assert.deepEqual([store.state.unresolved.size, [...store.state.actions.values()].map((a) => a.trader)], [0, [f.sender]]);
      }
    });
  }
}
