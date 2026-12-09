// The parser over real Hadrian transactions (indexer/fixtures/) plus a few small constructed ones for the cases the
// retained history has none of (create_pool, a second dex instruction on one pool). Constructed ones are named as such.
import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeRlp } from "ethers";
import { b58decode, parseDexTx } from "../lib/indexer-core.mjs";
import { fixture, b58encode, CHAIN, POOL30, POOL5, PROGRAM, ROME_EVM_HADRIAN, ROME_EVM_OTHER, USDC, WSOL } from "./helpers.mjs";

const parse = (name, pool = POOL30) => parseDexTx(fixture(name), pool, CHAIN(pool));
const one = (name, pool) => {
  const r = parse(name, pool);
  assert.deepEqual(r.problems, []);
  assert.equal(r.actions.length, 1);
  return r.actions[0];
};

test("base58 keeps leading zero bytes", () => {
  assert.deepEqual([...b58decode("1112")], [0, 0, 0, 1]);
  assert.deepEqual([...b58decode("2")], [1]);
  assert.equal(b58decode("0OIl"), null);
});

test("Solana-lane swap: the wallet that signed, what went in and out, the reserves after", () => {
  const a = one("sol-swap");
  assert.equal(a.lane, "solana");
  assert.equal(a.kind, "swap");
  assert.equal(a.status, "success");
  assert.equal(a.trader, "HKQMGv77NhXkPmDRAgt3pRmwNyLz1DfvrHquLyAVZmw7");
  assert.equal(a.ix_index, 0);
  assert.equal(a.solana_signature, "z86kgbSp4J7BGJBZuGChQDoSmKLjygH83w85xupRgAGaaRJrYJiDm4QqrPcQA8jC8voYR77mQUeAEesqXVo6uvK");
  assert.equal(a.pool, POOL30.swapState);
  assert.deepEqual([a.token_a, a.amount_a, a.token_b, a.amount_b], [USDC, "10000", WSOL, "7513"]);
  assert.deepEqual([a.reserve_a_after, a.reserve_b_after], ["349953969", "263751209"]);
  assert.equal(a.rubicon_tx_hash, null);
  assert.equal(a.lp_amount, null);
  assert.equal(a.slot, 515069957);
  assert.equal(a.block_time, 1792955125);
});

test("EVM-lane swap: the sender and hash come from the signed Ethereum transaction (the on-chain test's hash)", () => {
  const a = one("evm-swap");
  assert.equal(a.lane, "evm");
  assert.equal(a.kind, "swap");
  assert.equal(a.rubicon_tx_hash, "0x9a995ac6ab859a6cff70be1c154e7e1074f311b9bf79c3c3852bfc2a18c4f819");
  assert.equal(a.trader, "0x244655a239d76c2d0ce8a468c5c4277784098764");
  assert.equal(a.solana_signature, "3Wo2DPTp2UimpEheyEhBD5ewdj9C14GhGzMn2CYm4YViuDKWWbz27vtmjYFNwAhTjT1A26i1CaYS3efvLJtvC21w");
  assert.deepEqual([a.token_a, a.amount_a, a.token_b, a.amount_b], [USDC, "10000", WSOL, "7514"]);
  assert.equal(a.needsSender, false);
});

test("a swap leaves the pool's other transactions alone: a transaction of pool 5 gives nothing for pool 30", () => {
  assert.deepEqual(parse("evm-swap", POOL5), { actions: [], problems: [], skipped: [] });
  assert.equal(one("evm-swap-other-chain", POOL5).pool, POOL5.swapState);
});

test("an EVM-lane swap sent through another Rome chain's program counts when that program is listed", () => {
  const a = one("evm-swap-other-chain", POOL5);
  assert.equal(a.lane, "evm");
  assert.match(a.trader, /^0x[0-9a-f]{40}$/);
  assert.equal(a.rubicon_tx_hash, "0x24d6a457a044731760a98df9eda6e47c0e767bc7092af37f37c5d0ba93539c52");
  // Not listed: the dex call comes from a program that is not a known Rome chain, so it reads as a call from some other
  // program, whose "trader" account is a program-owned account that did not sign: no row, and the caller is told why.
  const unlisted = parseDexTx(fixture("evm-swap-other-chain"), POOL5, { program: PROGRAM, romeEvm: [ROME_EVM_HADRIAN] });
  assert.equal(unlisted.actions.length, 0);
  assert.deepEqual(unlisted.problems, []);
  assert.match(unlisted.skipped[0], /did not sign/);
});

test("EVM-lane add: both amounts deposited and the pool tokens minted", () => {
  const a = one("evm-add", POOL5);
  assert.equal(a.lane, "evm");
  assert.equal(a.kind, "add_liquidity");
  assert.deepEqual([a.token_a, a.amount_a, a.token_b, a.amount_b], [USDC, "120027", WSOL, "63975"]);
  assert.equal(a.lp_amount, "92263935");
  assert.equal(a.trader, "0xc54a1038f2ff3790f5f0f447bbc52b77d81080af");
  assert.match(a.rubicon_tx_hash, /^0x[0-9a-f]{64}$/);
});

test("Solana-lane add and remove: deposited and withdrawn amounts, pool tokens minted and burned, the owner wallet", () => {
  const add = one("sol-add");
  const remove = one("sol-remove");
  assert.equal(add.kind, "add_liquidity");
  assert.equal(remove.kind, "remove_liquidity");
  assert.equal(add.lane, "solana");
  assert.equal(remove.lane, "solana");
  assert.equal(add.trader, "55R41dbRU13QhLpAgha1841wR5M6sAcZhXd4S1LGupBn");
  assert.equal(remove.trader, add.trader);
  assert.equal(add.lp_amount, "1000000");
  assert.equal(remove.lp_amount, "1000000");
  for (const x of [add, remove]) {
    assert.deepEqual([x.token_a, x.token_b], [USDC, WSOL]);
    assert.ok(BigInt(x.amount_a) > 0n && BigInt(x.amount_b) > 0n);
  }
  // The remove gets back no more than the add paid in (the pool takes a rounding unit on each side).
  assert.ok(BigInt(remove.amount_a) <= BigInt(add.amount_a) && BigInt(remove.amount_b) <= BigInt(add.amount_b));
});

test("a failed transaction is a failed row with no amounts", () => {
  const t = fixture("sol-swap");
  t.meta.err = { InstructionError: [0, "Custom"] };
  const a = parseDexTx(t, POOL30, CHAIN(POOL30)).actions[0];
  assert.equal(a.status, "failed");
  assert.equal(a.trader, "HKQMGv77NhXkPmDRAgt3pRmwNyLz1DfvrHquLyAVZmw7");
  assert.deepEqual([a.token_a, a.amount_a, a.token_b, a.amount_b, a.lp_amount, a.reserve_a_after], [null, null, null, null, null, null]);
});

test("a successful action whose Rome EVM instruction cannot be read is one row with no trader and the reason unreadable_instruction, never a problem", () => {
  const t = fixture("evm-swap");
  t.transaction.message.instructions[0].data = b58encode([0, 1, 2, 3]); // not a signed Ethereum transaction
  const r = parseDexTx(t, POOL30, CHAIN(POOL30));
  assert.deepEqual(r.problems, []);
  assert.equal(r.actions.length, 1);
  const a = r.actions[0];
  assert.deepEqual([a.trader, a.rubicon_tx_hash, a.unresolved_reason, a.needsSender, a.lane, a.status], [null, null, "unreadable_instruction", false, "evm", "success"]);
  assert.equal(a.kind, "swap");
});

// ---- constructed transactions ----

const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return [...b]; };
const bal = (accountIndex, amount) => ({ accountIndex, uiTokenAmount: { amount: String(amount) } });
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

// Account keys 0.. in a fixed order so a test can point at them.
const KEYS = ["payer", "userA", "userB", "userLp", POOL30.vaultA, POOL30.vaultB, POOL30.swapState, POOL30.poolMint, "creator"];
const dexIx = (tag, accounts, rest = []) => ({ programId: PROGRAM, accounts, data: b58encode([tag, ...rest]) });
const swapIx = () => dexIx(1, [POOL30.swapState, "auth", "payer", "userA", POOL30.vaultA, POOL30.vaultB, "userB", POOL30.poolMint], [...u64(1), ...u64(0)]);
const tx = (instructions, inner, pre, post) => ({
  slot: 100, blockTime: 1_800_000_000,
  transaction: { signatures: ["sig"], message: { accountKeys: KEYS.map((pubkey) => ({ pubkey, signer: pubkey === "payer" || pubkey === "creator" })), instructions } },
  meta: { err: null, innerInstructions: inner, preTokenBalances: pre, postTokenBalances: post },
});
const transfer = (source, destination, amount, stackHeight) => ({ program: "spl-token", programId: TOKEN, stackHeight, parsed: { type: "transfer", info: { source, destination, amount: String(amount) } } });

const mint = (account, amount, stackHeight) => ({ program: "spl-token", programId: TOKEN, stackHeight, parsed: { type: "mintTo", info: { account, mint: POOL30.poolMint, amount: String(amount) } } });
const burn = (account, amount, stackHeight) => ({ program: "spl-token", programId: TOKEN, stackHeight, parsed: { type: "burn", info: { account, mint: POOL30.poolMint, amount: String(amount) } } });

test("constructed: create_pool takes the creator as trader and the seed as the amounts", () => {
  const create = dexIx(7, ["creator", POOL30.swapState, "auth", USDC, WSOL, POOL30.vaultA, POOL30.vaultB, POOL30.poolMint, "userLp"], [0, 0]);
  const inner = [{ index: 0, instructions: [transfer("userA", POOL30.vaultA, 5000, 2), transfer("userB", POOL30.vaultB, 7000, 2), mint("userLp", 1234, 2)] }];
  const t = tx([create], inner, [bal(4, 0), bal(5, 0), bal(3, 0)], [bal(4, 5000), bal(5, 7000), bal(3, 1234)]);
  const r = parseDexTx(t, POOL30, CHAIN(POOL30));
  assert.deepEqual(r.problems, []);
  const a = r.actions[0];
  assert.equal(a.kind, "create_pool");
  assert.equal(a.trader, "creator");
  assert.deepEqual([a.token_a, a.amount_a, a.token_b, a.amount_b, a.lp_amount], [USDC, "5000", WSOL, "7000", "1234"]);
});

test("constructed: two swaps on one pool in one transaction get their own amounts and ordinals from their own token transfers", () => {
  const inner = [{ index: 0, instructions: [transfer("userA", POOL30.vaultA, 100, 2), transfer(POOL30.vaultB, "userB", 60, 2)] },
    { index: 1, instructions: [transfer("userA", POOL30.vaultA, 200, 2), transfer(POOL30.vaultB, "userB", 110, 2)] }];
  const t = tx([swapIx(), swapIx()], inner, [bal(4, 1000), bal(5, 1000)], [bal(4, 1300), bal(5, 830)]);
  const r = parseDexTx(t, POOL30, CHAIN(POOL30));
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.actions.map((a) => [a.ix_index, a.amount_a, a.amount_b]), [[0, "100", "60"], [1, "200", "110"]]);
});

test("constructed: two dex instructions inside one Rome EVM instruction (a real signed transaction) count their own deeper token transfers", () => {
  const evm = { programId: ROME_EVM_HADRIAN, accounts: [], data: fixture("evm-swap").transaction.message.instructions[0].data };
  const inner = [{ index: 0, instructions: [
    { ...swapIx(), stackHeight: 2 }, transfer("userA", POOL30.vaultA, 100, 3), transfer(POOL30.vaultB, "userB", 60, 3),
    { ...swapIx(), stackHeight: 2 }, transfer("userA", POOL30.vaultA, 200, 3), transfer(POOL30.vaultB, "userB", 110, 3),
  ] }];
  const t = tx([evm], inner, [bal(4, 1000), bal(5, 1000)], [bal(4, 1300), bal(5, 830)]);
  const r = parseDexTx(t, POOL30, CHAIN(POOL30));
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.actions.map((a) => [a.ix_index, a.lane, a.amount_a, a.amount_b]), [[0, "evm", "100", "60"], [1, "evm", "200", "110"]]);
  assert.equal(new Set(r.actions.map((a) => a.rubicon_tx_hash)).size, 1);
});

test("constructed: two dex instructions on one pool with no call depth to tell them apart are a problem, not a guess", () => {
  const t = tx([swapIx(), swapIx()], [], [bal(4, 1000), bal(5, 1000)], [bal(4, 1300), bal(5, 830)]);
  // Top-level instructions have no inner group here, so their token transfers (none) are what they moved: no swap at all.
  const r = parseDexTx(t, POOL30, CHAIN(POOL30));
  assert.equal(r.actions.length, 0);
  assert.equal(r.problems.length, 2);
});

// ---- the cases anyone can put on chain: none of them may stop the indexer, and none may give a wrong row ----

const txKeys = (keys, signers, instructions, inner, pre, post, err = null) => ({
  slot: 100, blockTime: 1_800_000_000,
  transaction: { signatures: ["sig"], message: { accountKeys: keys.map((pubkey) => ({ pubkey, signer: signers.includes(pubkey) })), instructions } },
  meta: { err, innerInstructions: inner, preTokenBalances: pre, postTokenBalances: post },
});
const topTransfer = (source, destination, amount) => ({ program: "spl-token", programId: TOKEN, parsed: { type: "transfer", info: { source, destination, amount: String(amount) } } });
const run = (t) => parseDexTx(t, POOL30, CHAIN(POOL30));

test("constructed: a swap plus a plain token transfer into a vault in the same transaction: the swap keeps its own amounts", () => {
  const inner = [{ index: 0, instructions: [transfer("userA", POOL30.vaultA, 100, 2), transfer(POOL30.vaultB, "userB", 60, 2)] }];
  // Both vaults end up higher than they began, which the net change would read as a broken swap.
  const t = txKeys(KEYS, ["payer"], [swapIx(), topTransfer("userB", POOL30.vaultB, 100)], inner, [bal(4, 1000), bal(5, 1000)], [bal(4, 1100), bal(5, 1040)]);
  const r = run(t);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.actions.map((a) => [a.amount_a, a.amount_b]), [["100", "60"]]);
  assert.deepEqual([r.actions[0].reserve_a_after, r.actions[0].reserve_b_after], ["1100", "1040"]);
});

test("constructed: a swap plus a CollectProtocolFees (tag 12) on the same pool: the fee outflow is not part of the swap", () => {
  const inner = [
    { index: 0, instructions: [transfer("userA", POOL30.vaultA, 100, 2), transfer(POOL30.vaultB, "userB", 60, 2)] },
    { index: 1, instructions: [transfer(POOL30.vaultB, "treasury", 5, 2)] },
  ];
  const collect = dexIx(12, [POOL30.swapState, "auth", POOL30.vaultA, POOL30.vaultB]);
  const t = txKeys(KEYS, ["payer"], [swapIx(), collect], inner, [bal(4, 1000), bal(5, 1000)], [bal(4, 1100), bal(5, 935)]);
  const r = run(t);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.actions.map((a) => [a.kind, a.amount_a, a.amount_b]), [["swap", "100", "60"]]);
});

test("constructed: an add whose pool tokens are moved on in the same transaction still reports what was minted", () => {
  const add = dexIx(2, [POOL30.swapState, "auth", "payer", "userA", "userB", POOL30.vaultA, POOL30.vaultB, POOL30.poolMint, "userLp"], [...u64(500), ...u64(9e9), ...u64(9e9)]);
  const inner = [{ index: 0, instructions: [transfer("userA", POOL30.vaultA, 400, 2), transfer("userB", POOL30.vaultB, 300, 2), mint("userLp", 500, 2)] }];
  // The pool tokens go on to a farm in the next instruction: the user's account ends unchanged.
  const t = txKeys(KEYS, ["payer"], [add, topTransfer("userLp", "farm", 500)], inner, [bal(3, 0), bal(4, 1000), bal(5, 1000)], [bal(3, 0), bal(4, 1400), bal(5, 1300)]);
  const r = run(t);
  assert.deepEqual(r.problems, []);
  assert.deepEqual([r.actions[0].amount_a, r.actions[0].amount_b, r.actions[0].lp_amount], ["400", "300", "500"]);
});

test("constructed: a failed junk transaction that names only the swap state makes no row and no problem", () => {
  const err = { InstructionError: [0, "NotEnoughAccountKeys"] };
  // The pool vaults are not in the transaction at all.
  const a = run(txKeys(["payer", POOL30.swapState], ["payer"], [dexIx(1, [POOL30.swapState])], [], [], [], err));
  assert.deepEqual(a, { actions: [], problems: [], skipped: [] });
  // The vaults are there, but the instruction names fewer than three accounts.
  const b = run(txKeys(KEYS, ["payer"], [dexIx(1, [POOL30.swapState, POOL30.vaultA])], [], [], [], err));
  assert.deepEqual(b, { actions: [], problems: [], skipped: [] });
  // A failed swap of a real shape is still a failed row.
  const c = run(txKeys(KEYS, ["payer"], [swapIx()], [], [], [], err));
  assert.deepEqual(c.problems, []);
  assert.equal(c.actions[0].status, "failed");
});

test("constructed: a failed transaction with an EVM instruction nobody can read makes no row and no problem", () => {
  const evm = { programId: ROME_EVM_HADRIAN, accounts: [], data: b58encode([0, 1, 2, 3]) };
  const inner = [{ index: 0, instructions: [{ ...swapIx(), stackHeight: 2 }] }];
  const err = { InstructionError: [0, "Custom"] };
  assert.deepEqual(run(txKeys(KEYS, ["payer"], [evm], inner, [], [], err)), { actions: [], problems: [], skipped: [] });
  // The same call in a transaction that succeeded is a DEX action with no determinable sender: a row for unresolved_actions, never a problem.
  const ok = run(txKeys(KEYS, ["payer"], [evm], [{ index: 0, instructions: [{ ...swapIx(), stackHeight: 2 }, transfer("userA", POOL30.vaultA, 1, 3), transfer(POOL30.vaultB, "userB", 1, 3)] }], [bal(4, 1), bal(5, 2)], [bal(4, 2), bal(5, 1)]));
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.actions.length, 1);
  assert.deepEqual([ok.actions[0].trader, ok.actions[0].unresolved_reason], [null, "unreadable_instruction"]);
});

test("constructed: a Rome EVM instruction with a wallet-authorized (unsigned) DoTx gives the hash and asks for the sender", () => {
  const rlpFields = [0x03e9, 7, 0, 0, 2_000_000].map((v) => (v === 0 ? "0x" : "0x" + v.toString(16).padStart(v > 255 ? 4 : 2, "0")));
  const body = Uint8Array.from(Buffer.from(encodeRlp([...rlpFields, "0x" + "ab".repeat(20), "0x", "0x1234", []]).slice(2), "hex"));
  const data = b58encode([0, 0, ...new Array(8).fill(0), 0x02, ...body]);
  const inner = [{ index: 0, instructions: [{ ...swapIx(), stackHeight: 2 }, transfer("userA", POOL30.vaultA, 100, 3), transfer(POOL30.vaultB, "userB", 60, 3)] }];
  const t = txKeys(KEYS, ["payer"], [{ programId: ROME_EVM_HADRIAN, accounts: [], data }], inner, [bal(4, 1000), bal(5, 1000)], [bal(4, 1100), bal(5, 940)]);
  const r = run(t);
  assert.deepEqual(r.problems, []);
  assert.equal(r.actions[0].needsSender, true);
  assert.equal(r.actions[0].trader, null);
  assert.match(r.actions[0].rubicon_tx_hash, /^0x[0-9a-f]{64}$/);
  assert.equal(r.actions[0].lane, "evm");
});

test("constructed: a dex call made by another program (an orders-Execute shape) is credited to a wallet only when the wallet signed", () => {
  const ORDERS = "ordWTztSEuMvaEPDfJ9YkVHBSVC8LFyGhxFGUNDkExJ";
  const orderPda = "orderPdaAccount";
  const keys = [...KEYS, ORDERS, orderPda];
  const cpiSwap = (trader) => ({ ...dexIx(1, [POOL30.swapState, "auth", trader, "userA", POOL30.vaultA, POOL30.vaultB, "userB", POOL30.poolMint], [...u64(1), ...u64(0)]), stackHeight: 2 });
  const inner = (trader) => [{ index: 0, instructions: [cpiSwap(trader), transfer("userA", POOL30.vaultA, 100, 3), transfer(POOL30.vaultB, "userB", 60, 3)] }];
  const outer = { programId: ORDERS, accounts: [], data: b58encode([1]) };
  const bals = [[bal(4, 1000), bal(5, 1000)], [bal(4, 1100), bal(5, 940)]];
  // The order's PDA is the transfer authority and signed through invoke_signed: it is not a transaction signer.
  const pda = run(txKeys(keys, ["payer"], [outer], inner(orderPda), ...bals));
  assert.deepEqual(pda.actions, []);
  assert.deepEqual(pda.problems, []);
  assert.match(pda.skipped[0], /did not sign/);
  // The wallet itself signed the transaction: credited as before.
  const wallet = run(txKeys(keys, ["payer"], [outer], inner("payer"), ...bals));
  assert.equal(wallet.actions[0].trader, "payer");
  assert.equal(wallet.actions[0].lane, "solana");
});

test("constructed: a failed swap whose account 2 did not sign makes no row and no problem", () => {
  const err = { InstructionError: [0, "Custom"] };
  const swapFor = (trader) => dexIx(1, [POOL30.swapState, "auth", trader, "userA", POOL30.vaultA, POOL30.vaultB, "userB", POOL30.poolMint], [...u64(1), ...u64(0)]);
  // Someone else's wallet named at account 2, not signing: nothing is credited to it.
  assert.deepEqual(run(txKeys(KEYS, ["payer"], [swapFor("userA")], [], [], [], err)), { actions: [], problems: [], skipped: [] });
  // The same call signed by that wallet is a failed row, as before.
  const signed = run(txKeys(KEYS, ["payer", "userA"], [swapFor("userA")], [], [], [], err));
  assert.deepEqual(signed.actions.map((a) => [a.status, a.trader]), [["failed", "userA"]]);
});

test("constructed: a transfer-fee mint: the only dex instruction takes the vault's own balance change, not the gross transfer amount", () => {
  const add = dexIx(2, [POOL30.swapState, "auth", "payer", "userA", "userB", POOL30.vaultA, POOL30.vaultB, POOL30.poolMint, "userLp"], [...u64(500), ...u64(9e9), ...u64(9e9)]);
  const inner = [{ index: 0, instructions: [transfer("userA", POOL30.vaultA, 1000, 2), transfer("userB", POOL30.vaultB, 300, 2), mint("userLp", 500, 2)] }];
  // A transferChecked of 1000 into vault A leaves it 990 higher (a 1% transfer fee).
  const t = txKeys(KEYS, ["payer"], [add], inner, [bal(3, 0), bal(4, 1000), bal(5, 1000)], [bal(3, 500), bal(4, 1990), bal(5, 1300)]);
  const r = run(t);
  assert.deepEqual(r.problems, []);
  assert.deepEqual([r.actions[0].amount_a, r.actions[0].amount_b, r.actions[0].lp_amount], ["990", "300", "500"]);
  // With a plain transfer into a vault elsewhere in the transaction, the vault change is shared, so the instruction's own amounts stay.
  const shared = run(txKeys(KEYS, ["payer"], [add, topTransfer("userB", POOL30.vaultB, 100)], inner, [bal(3, 0), bal(4, 1000), bal(5, 1000)], [bal(3, 500), bal(4, 1990), bal(5, 1400)]));
  assert.deepEqual([shared.actions[0].amount_a, shared.actions[0].amount_b], ["1000", "300"]);
});

test("constructed: pool tokens count only when minted to or burned from the user's pool token account", () => {
  const add = dexIx(2, [POOL30.swapState, "auth", "payer", "userA", "userB", POOL30.vaultA, POOL30.vaultB, POOL30.poolMint, "userLp"], [...u64(500), ...u64(9e9), ...u64(9e9)]);
  const inner = [{ index: 0, instructions: [transfer("userA", POOL30.vaultA, 400, 2), transfer("userB", POOL30.vaultB, 300, 2), mint("userLp", 500, 2), mint("someoneElse", 7, 2)] }];
  const r = run(txKeys(KEYS, ["payer"], [add], inner, [bal(3, 0), bal(4, 1000), bal(5, 1000)], [bal(3, 500), bal(4, 1400), bal(5, 1300)]));
  assert.equal(r.actions[0].lp_amount, "500");
});

// ---- a vault balance that changes without a transfer (a donation plus syncNative) is never the instruction's amount ----

const sysTransferTo = (destination, lamports) => ({ program: "system", programId: "11111111111111111111111111111111", parsed: { type: "transfer", info: { source: "payer", destination, lamports } } });
const syncNativeOf = (account) => ({ program: "spl-token", programId: TOKEN, parsed: { type: "syncNative", info: { account } } });

test("constructed: a donation to a vault (lamports plus syncNative) never changes a swap's amounts and never stops the pool", () => {
  const inner = [{ index: 0, instructions: [transfer("userA", POOL30.vaultA, 100, 2), transfer(POOL30.vaultB, "userB", 50, 2)] }];
  const ixs = [swapIx(), sysTransferTo(POOL30.vaultB, 1000), syncNativeOf(POOL30.vaultB)];
  const pre = [bal(4, 1000), bal(5, 1000)];
  // The out side: vault B paid 50 and was donated 1000, or 30.
  for (const postB of [1000 - 50 + 1000, 1000 - 50 + 30]) {
    const r = run(txKeys(KEYS, ["payer"], ixs, inner, pre, [bal(4, 1100), bal(5, postB)]));
    assert.deepEqual(r.problems, []);
    assert.deepEqual(r.actions.map((a) => [a.amount_a, a.amount_b]), [["100", "50"]]);
  }
  // The in side: vault A was donated 30 on top of the 100 paid in.
  const inSide = run(txKeys(KEYS, ["payer"], [swapIx(), sysTransferTo(POOL30.vaultA, 30), syncNativeOf(POOL30.vaultA)], inner, pre, [bal(4, 1000 + 100 + 30), bal(5, 950)]));
  assert.deepEqual(inSide.problems, []);
  assert.deepEqual(inSide.actions.map((a) => [a.amount_a, a.amount_b]), [["100", "50"]]);
});

test("constructed: a donation to a vault never changes a remove_liquidity's amounts", () => {
  const remove = dexIx(3, [POOL30.swapState, "auth", "payer", POOL30.poolMint, "userLp", POOL30.vaultA, POOL30.vaultB, "userA", "userB"], [...u64(500), ...u64(0), ...u64(0)]);
  const inner = [{ index: 0, instructions: [burn("userLp", 500, 2), transfer(POOL30.vaultA, "userA", 400, 2), transfer(POOL30.vaultB, "userB", 300, 2)] }];
  const pre = [bal(3, 500), bal(4, 1000), bal(5, 1000)];
  const ixsFor = (vault) => [remove, sysTransferTo(vault, 1000), syncNativeOf(vault)];
  // Out side: vault B paid 300 and was donated 1000 (or 30).
  for (const postB of [1000 - 300 + 1000, 1000 - 300 + 30]) {
    const r = run(txKeys(KEYS, ["payer"], ixsFor(POOL30.vaultB), inner, pre, [bal(3, 0), bal(4, 600), bal(5, postB)]));
    assert.deepEqual(r.problems, []);
    assert.deepEqual(r.actions.map((a) => [a.kind, a.amount_a, a.amount_b]), [["remove_liquidity", "400", "300"]]);
  }
  // Both vaults pay out, so the instruction's amounts are used whatever the vault change says, here a donation to A larger than its payout.
  const r = run(txKeys(KEYS, ["payer"], ixsFor(POOL30.vaultA), inner, pre, [bal(3, 0), bal(4, 1000 - 400 + 1000), bal(5, 700)]));
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.actions.map((a) => [a.amount_a, a.amount_b]), [["400", "300"]]);
});

test("constructed: a donation on the in side of an add never raises the deposit above what the instruction sent", () => {
  const add = dexIx(2, [POOL30.swapState, "auth", "payer", "userA", "userB", POOL30.vaultA, POOL30.vaultB, POOL30.poolMint, "userLp"], [...u64(500), ...u64(9e9), ...u64(9e9)]);
  const inner = [{ index: 0, instructions: [transfer("userA", POOL30.vaultA, 400, 2), transfer("userB", POOL30.vaultB, 300, 2), mint("userLp", 500, 2)] }];
  const r = run(txKeys(KEYS, ["payer"], [add, sysTransferTo(POOL30.vaultB, 30), syncNativeOf(POOL30.vaultB)], inner, [bal(3, 0), bal(4, 1000), bal(5, 1000)], [bal(3, 500), bal(4, 1400), bal(5, 1330)]));
  assert.deepEqual(r.problems, []);
  assert.deepEqual([r.actions[0].amount_a, r.actions[0].amount_b], ["400", "300"]);
});

// ---- orders program (limit orders and DCA): found on the devnet USDC-SOL 0.30% pool ----
// The keeper's Execute makes the dex swap through invoke_signed with the ORDER PDA as the transfer authority, so account 2 never signs the transaction. The parser used to
// leave every such fill out ("a trader account that did not sign"): 8 keeper fills of 11-04 and 11-05 were in no table. The owner of the order is who receives the output:
// the owner of the swap's destination account, which the orders program itself pins to the order's owner.

const ORDERS_ID = "ordWTztCBW7fpoq6eLHQBp2aeoB17CAbmAx6FjtfQ7C";
const OWNER = "52VUB1qDZUW3P65WNp3aYboJvhm5PTc8ZyM3jmpDY7HM"; // the order's owner in the real fill below

test("a real keeper fill (orders Execute, on Hadrian's devnet) is a swap of the order's owner, with what moved through the pool", () => {
  const r = parse("orders-keeper-fill");
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.skipped, []);
  assert.equal(r.actions.length, 1);
  const a = r.actions[0];
  assert.deepEqual([a.kind, a.lane, a.status, a.trader, a.rubicon_tx_hash], ["swap", "solana", "success", OWNER, null]);
  // 75,000 lamports of the order went to the keeper as its fee (not pool volume); 74,924,994 lamports went into the pool and 8,765,121 USDC units came out.
  assert.deepEqual([a.token_a, a.amount_a, a.token_b, a.amount_b], [WSOL, "74924994", USDC, "8765121"]);
});

test("the orders program is the chain's own: a fill is credited to the owner only when the chain names that program", () => {
  const fill = fixture("orders-keeper-fill");
  const chain = CHAIN(POOL30);
  assert.ok(chain.orders, "the chain carries its orders program (chains.yaml)");
  assert.equal(parseDexTx(fill, POOL30, chain).actions[0].trader, OWNER);
  const without = parseDexTx(fill, POOL30, { program: chain.program, romeEvm: chain.romeEvm }); // a chain with no orders entry: nothing is built in
  assert.deepEqual(without.actions, []);
  assert.match(without.skipped[0], /did not sign/);
  assert.deepEqual(parseDexTx(fill, POOL30, { ...chain, orders: "11111111111111111111111111111111" }).actions, []); // another program's fill
});

test("a Place or Cancel of an order sent from an EVM wallet names the pool but calls no dex instruction: no row, no problem, nothing skipped", () => {
  const r = parse("evm-order-place");
  assert.deepEqual(r, { actions: [], problems: [], skipped: [] });
});

test("account setup plus an order Place on the Solana lane makes no row (no dex instruction)", () => {
  assert.deepEqual(parse("order-setup"), { actions: [], problems: [], skipped: [] });
});

test("constructed: only the orders program's own fill is credited to the destination's owner; another program's, a failed fill, and a destination with no owner are not", () => {
  const OTHER = "ordWTztSEuMvaEPDfJ9YkVHBSVC8LFyGhxFGUNDkExJ";
  const keys = [...KEYS, ORDERS_ID, OTHER, "orderPdaAccount"];
  const cpiSwap = { ...dexIx(1, [POOL30.swapState, "auth", "orderPdaAccount", "userA", POOL30.vaultA, POOL30.vaultB, "userB", POOL30.poolMint], [...u64(1), ...u64(0)]), stackHeight: 2 };
  const inner = [{ index: 0, instructions: [cpiSwap, transfer("userA", POOL30.vaultA, 100, 3), transfer(POOL30.vaultB, "userB", 60, 3)] }];
  const pre = [bal(4, 1000), bal(5, 1000)];
  const withOwner = [{ ...bal(2, 60), owner: "ownerWallet" }, bal(4, 1100), bal(5, 940)];
  const fill = (program, post, err = null) => run(txKeys(keys, ["payer"], [{ programId: program, accounts: [], data: b58encode([1]) }], inner, pre, post, err));
  const ok = fill(ORDERS_ID, withOwner);
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.actions.map((a) => [a.kind, a.lane, a.trader, a.amount_a, a.amount_b]), [["swap", "solana", "ownerWallet", "100", "60"]]);
  assert.deepEqual(fill(OTHER, withOwner).actions, []); // not the orders program: the wallet that signed, or nobody
  assert.match(fill(OTHER, withOwner).skipped[0], /did not sign/);
  assert.deepEqual(fill(ORDERS_ID, withOwner, { InstructionError: [0, "Custom"] }), { actions: [], problems: [], skipped: [] }); // a failed one makes no row
  const noOwner = fill(ORDERS_ID, [bal(4, 1100), bal(5, 940)]); // the destination's owner is not in the balances: skipped, never a guess
  assert.deepEqual([noOwner.actions, noOwner.problems], [[], []]);
  assert.match(noOwner.skipped[0], /did not sign/);
});
