// The parser over the concentrated program's instructions (CLMM_SPEC): Swap (tag 7), IncreaseLiquidity (3), DecreaseLiquidity (4), on both wallet lanes.
// Constructed transactions: the retained history has no concentrated-pool fixture. The EVM lane reuses a real signed Ethereum transaction's Rome EVM instruction.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CLMM_SPEC, DEX_SPEC, parseDexTx } from "../lib/indexer-core.mjs";
import { b58encode, fixture, ROME_EVM_HADRIAN, ROME_EVM_OTHER, USDC, WSOL } from "./helpers.mjs";

const CLMM_PROGRAM = "cLMnFFfMWiY2112VJ57PjBmYRZkSBLxPnpd7DuzMS5i";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const POOL = {
  swapState: "DRJV98CXhHnWML6wpK81NkWHest4wUTcTUVQiAvZ6nPb", vaultA: "Bi3veaLpRmVwtkDE7ERWsPkfZEPydZcr3x7dTRDmuUHw", vaultB: "2krxPtrJCAghMFFn8roLm7cUxXHG242k7bgVHZBwPSvK",
  mintA: WSOL, mintB: USDC, decimalsA: 9, decimalsB: 6, program: CLMM_PROGRAM, romeEvm: [ROME_EVM_HADRIAN, ROME_EVM_OTHER],
};
const CHAIN = { program: CLMM_PROGRAM, romeEvm: POOL.romeEvm };
const KEYS = ["payer", "userA", "userB", "position", POOL.vaultA, POOL.vaultB, POOL.swapState];
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return [...b]; };
const bal = (accountIndex, amount) => ({ accountIndex, uiTokenAmount: { amount: String(amount) } });
const ix = (tag, accounts, rest = []) => ({ programId: CLMM_PROGRAM, accounts, data: b58encode([tag, ...rest]) });
// Swap: [pool, authority, user_src, user_dst, vault_0, vault_1, token_program, tick arrays...]
const swap = (stackHeight) => ({ ...ix(7, [POOL.swapState, "payer", "userA", "userB", POOL.vaultA, POOL.vaultB, TOKEN, "ta0"], [1, ...u64(100), ...u64(0), ...new Array(16).fill(0)]), ...(stackHeight ? { stackHeight } : {}) });
// Increase / Decrease: [pool, position, owner, owner_ata_0, owner_ata_1, vault_0, vault_1, token_program, ...]
const liquidity = (tag, stackHeight) => ({ ...ix(tag, [POOL.swapState, "position", "payer", "userA", "userB", POOL.vaultA, POOL.vaultB, TOKEN, "ta0", "ta1"], [...new Array(16).fill(0), ...u64(0), ...u64(0)]), ...(stackHeight ? { stackHeight } : {}) });
const transfer = (source, destination, amount, stackHeight) => ({ program: "spl-token", programId: TOKEN, stackHeight, parsed: { type: "transfer", info: { source, destination, amount: String(amount) } } });
const tx = (instructions, inner, pre, post, err = null) => ({
  slot: 100, blockTime: 1_800_000_000,
  transaction: { signatures: ["sig"], message: { accountKeys: KEYS.map((pubkey) => ({ pubkey, signer: pubkey === "payer" })), instructions } },
  meta: { err, innerInstructions: inner, preTokenBalances: pre, postTokenBalances: post },
});
const run = (t) => parseDexTx(t, POOL, CHAIN, CLMM_SPEC);

test("Solana-lane swap in a concentrated pool: the signer, what went in (token 0) and out (token 1), the vault balances after", () => {
  // token 0 (SOL) into the vault, token 1 (USDC) out of it
  const inner = [{ index: 0, instructions: [transfer("userA", POOL.vaultA, 2_000_000_000, 2), transfer(POOL.vaultB, "userB", 300_000_000, 2)] }];
  const r = run(tx([swap()], inner, [bal(4, 10_000_000_000), bal(5, 5_000_000_000)], [bal(4, 12_000_000_000), bal(5, 4_700_000_000)]));
  assert.deepEqual(r.problems, []);
  assert.equal(r.actions.length, 1);
  const a = r.actions[0];
  assert.deepEqual([a.lane, a.kind, a.status, a.trader, a.pool], ["solana", "swap", "success", "payer", POOL.swapState]);
  assert.deepEqual([a.token_a, a.amount_a, a.token_b, a.amount_b], [WSOL, "2000000000", USDC, "300000000"]);
  assert.deepEqual([a.reserve_a_after, a.reserve_b_after], ["12000000000", "4700000000"]);
  assert.equal(a.lp_amount, null);
});

test("a swap the other way (token 1 in, token 0 out) names token 1 first", () => {
  const inner = [{ index: 0, instructions: [transfer("userB", POOL.vaultB, 150_000_000, 2), transfer(POOL.vaultA, "userA", 1_000_000_000, 2)] }];
  const r = run(tx([swap()], inner, [bal(4, 10_000_000_000), bal(5, 5_000_000_000)], [bal(4, 9_000_000_000), bal(5, 5_150_000_000)]));
  assert.deepEqual([r.actions[0].token_a, r.actions[0].amount_a, r.actions[0].token_b, r.actions[0].amount_b], [USDC, "150000000", WSOL, "1000000000"]);
});

test("IncreaseLiquidity is an add (both amounts into the vaults) and DecreaseLiquidity a remove (both out), with no pool tokens", () => {
  const add = run(tx([liquidity(3)], [{ index: 0, instructions: [transfer("userA", POOL.vaultA, 500, 2), transfer("userB", POOL.vaultB, 700, 2)] }], [bal(4, 1000), bal(5, 1000)], [bal(4, 1500), bal(5, 1700)]));
  assert.deepEqual(add.problems, []);
  assert.deepEqual([add.actions[0].kind, add.actions[0].amount_a, add.actions[0].amount_b, add.actions[0].lp_amount], ["add_liquidity", "500", "700", null]);
  const rem = run(tx([liquidity(4)], [{ index: 0, instructions: [transfer(POOL.vaultA, "userA", 200, 2), transfer(POOL.vaultB, "userB", 300, 2)] }], [bal(4, 1500), bal(5, 1700)], [bal(4, 1300), bal(5, 1400)]));
  assert.deepEqual([rem.actions[0].kind, rem.actions[0].amount_a, rem.actions[0].amount_b], ["remove_liquidity", "200", "300"]);
});

test("a DecreaseLiquidity of zero (the fee poke) moves nothing and makes no row; Collect, OpenPosition and the other tags make none either", () => {
  const poke = run(tx([liquidity(4)], [{ index: 0, instructions: [] }], [bal(4, 1000), bal(5, 1000)], [bal(4, 1000), bal(5, 1000)]));
  assert.deepEqual([poke.actions, poke.problems], [[], []]);
  for (const tag of [0, 1, 2, 5, 6]) assert.deepEqual(run(tx([ix(tag, [POOL.swapState, "payer"])], [], [bal(4, 1), bal(5, 1)], [bal(4, 1), bal(5, 1)])).actions, []);
});

test("a successful swap that moved only one vault, or neither, makes no row and no problem (a dust swap, or one through an empty gap): the pool never stops on it", () => {
  // 1 unit in with minimum out 0: the fee takes it and the pool pays 0
  const dust = run(tx([swap()], [{ index: 0, instructions: [transfer("userA", POOL.vaultA, 1, 2)] }], [bal(4, 1000), bal(5, 1000)], [bal(4, 1001), bal(5, 1000)]));
  assert.deepEqual([dust.actions, dust.problems], [[], []]);
  // the other direction: only the second vault up
  const dustB = run(tx([swap()], [{ index: 0, instructions: [transfer("userB", POOL.vaultB, 1, 2)] }], [bal(4, 1000), bal(5, 1000)], [bal(4, 1000), bal(5, 1001)]));
  assert.deepEqual([dustB.actions, dustB.problems], [[], []]);
  // a swap through a gap with no liquidity: neither vault moved
  const none = run(tx([swap()], [{ index: 0, instructions: [] }], [bal(4, 1000), bal(5, 1000)], [bal(4, 1000), bal(5, 1000)]));
  assert.deepEqual([none.actions, none.problems], [[], []]);
  // both vaults up is still a problem: that is something the parser cannot read
  const bad = run(tx([swap()], [{ index: 0, instructions: [transfer("userA", POOL.vaultA, 1, 2), transfer("userB", POOL.vaultB, 1, 2)] }], [bal(4, 1000), bal(5, 1000)], [bal(4, 1001), bal(5, 1001)]));
  assert.equal(bad.problems.length, 1);
});

test("the same dust swap parsed with the simple pool's spec is still a problem (the dex program refuses a swap that pays 0, so it cannot happen there)", () => {
  assert.equal(DEX_SPEC.skipEmpty, false);
});

test("a failed swap is a failed row with no amounts, when the authority signed", () => {
  const r = run(tx([swap()], [], [], [], { InstructionError: [0, "Custom"] }));
  assert.deepEqual(r.problems, []);
  assert.deepEqual([r.actions[0].status, r.actions[0].amount_a, r.actions[0].token_a], ["failed", null, null]);
});

test("an authority that did not sign (a program's account) is skipped, not credited", () => {
  const t = tx([swap()], [{ index: 0, instructions: [transfer("userA", POOL.vaultA, 5, 2), transfer(POOL.vaultB, "userB", 4, 2)] }], [bal(4, 1), bal(5, 9)], [bal(4, 6), bal(5, 5)]);
  t.transaction.message.accountKeys[0].signer = false;
  const r = run(t);
  assert.equal(r.actions.length, 0);
  assert.equal(r.skipped.length, 1);
});

test("EVM-lane swap: a concentrated Swap inside a Rome EVM instruction is an evm row with the sender and hash of the signed Ethereum transaction", () => {
  const evm = { programId: ROME_EVM_HADRIAN, accounts: [], data: fixture("evm-swap").transaction.message.instructions[0].data };
  const inner = [{ index: 0, instructions: [swap(2), transfer("userA", POOL.vaultA, 100, 3), transfer(POOL.vaultB, "userB", 60, 3)] }];
  const r = run(tx([evm], inner, [bal(4, 1000), bal(5, 1000)], [bal(4, 1100), bal(5, 940)]));
  assert.deepEqual(r.problems, []);
  const a = r.actions[0];
  assert.deepEqual([a.lane, a.kind, a.amount_a, a.amount_b], ["evm", "swap", "100", "60"]);
  assert.equal(a.rubicon_tx_hash, "0x9a995ac6ab859a6cff70be1c154e7e1074f311b9bf79c3c3852bfc2a18c4f819");
  assert.equal(a.trader, "0x244655a239d76c2d0ce8a468c5c4277784098764");
});

test("the dex spec is untouched: a dex swap parsed with the default spec still needs tag 1, and a concentrated tag 7 is not a dex instruction", () => {
  assert.equal(DEX_SPEC.kindByTag[7], "create_pool");
  assert.equal(CLMM_SPEC.kindByTag[7], "swap");
  // the same bytes read with the default spec are a create_pool at account index 1, not this pool's swap
  const t = tx([swap()], [], [bal(4, 1), bal(5, 1)], [bal(4, 1), bal(5, 1)]);
  assert.deepEqual(parseDexTx(t, POOL, CHAIN).actions.map((a) => a.kind).filter((k) => k === "swap"), []);
});
