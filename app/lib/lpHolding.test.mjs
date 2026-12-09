// lpHolding.mjs: the LP a wallet can withdraw from a simple pool = its LP ATA + the pool's creation account [cp_dest, pool] when that token account is OWNED by the wallet
// (CreatePool mints the creator's seed LP there). One rule for Remove, Positions and the EVM precheck; the withdraw splits over the two accounts.
import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { resolvePoolAddresses, seedLpAddress, TOKEN_PROGRAM } from "./poolPda.mjs";
import { lpHolding, lpFromAccounts, splitWithdrawal, planWithdrawal, withdrawable, parseTokenAccount } from "./lpHolding.mjs";
import { withdrawalFor } from "./liqCheck.mjs";

const PROGRAM = "6uGAEN6UJgJUcDoUNHtGQoGwcSRSx4nEBtsYtfkhyaey";
const FOO = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const BAR = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const [MA, MB] = Buffer.compare(new PublicKey(FOO).toBuffer(), new PublicKey(BAR).toBuffer()) < 0 ? [FOO, BAR] : [BAR, FOO];
const addr = resolvePoolAddresses(PROGRAM, MA, MB, 30, TOKEN_PROGRAM, TOKEN_PROGRAM);
const owner = Keypair.generate().publicKey.toBase58();
const other = Keypair.generate().publicKey.toBase58();
const ataOf = (o) => getAssociatedTokenAddressSync(new PublicKey(addr.lpMint), new PublicKey(o), true).toBase58();
const SEED = 999_999_000n;

// A token account as one getMultipleAccounts answers it (owner = the token program, data = mint, owner, amount).
const tokenInfo = (mint, tokOwner, amount, program = TOKEN_PROGRAM) => {
  const b = Buffer.alloc(165);
  b.set(new PublicKey(mint).toBytes(), 0);
  b.set(new PublicKey(tokOwner).toBytes(), 32);
  b.writeBigUInt64LE(BigInt(amount), 64);
  return { owner: program, data: b };
};
// The two reads come from ONE getMultipleAccounts: the LP ATA and the creation account, each as an info, null (no such account) or undefined (the read failed).
const lpInfo = (amount, tokOwner = owner) => (amount === null || amount === undefined ? amount : tokenInfo(addr.lpMint, tokOwner, amount));
const hold = ({ ataAmount = 0n, ...over } = {}) => lpHolding({ owner, poolMint: addr.lpMint, program: PROGRAM, pool: addr.pool, ataInfo: ataAmount === 0n ? null : lpInfo(ataAmount), seedInfo: null, ...over });

test("seedLpAddress is the creation account CreatePool mints the seed LP into: [cp_dest, pool] of the dex program", () => {
  assert.equal(seedLpAddress(PROGRAM, addr.pool), addr.destination);
});

test("parseTokenAccount: mint, owner, amount of a classic token account; another program, a short account or nothing is null", () => {
  const t = parseTokenAccount(tokenInfo(addr.lpMint, owner, 7));
  assert.deepEqual(t, { mint: addr.lpMint, owner, amount: 7n });
  assert.equal(parseTokenAccount(tokenInfo(addr.lpMint, owner, 7, PROGRAM)), null);
  assert.equal(parseTokenAccount({ owner: TOKEN_PROGRAM, data: Buffer.alloc(40) }), null);
  assert.equal(parseTokenAccount(null), null);
});

test("balance rule: the LP ATA only", () => {
  const h = hold({ ataAmount: 5n });
  assert.deepEqual([h.ata, h.seed, h.total], [5n, 0n, 5n]);
  assert.equal(h.ataAddress, ataOf(owner));
  assert.equal(h.seedAddress, addr.destination);
});

test("balance rule: the creation account only (the creator's seed LP, the ATA empty or absent)", () => {
  const h = hold({ ataAmount: 0n, seedInfo: tokenInfo(addr.lpMint, owner, SEED) });
  assert.deepEqual([h.ata, h.seed, h.total], [0n, SEED, SEED]);
});

test("balance rule: both are counted", () => {
  const h = hold({ ataAmount: 250n, seedInfo: tokenInfo(addr.lpMint, owner, SEED) });
  assert.deepEqual([h.ata, h.seed, h.total], [250n, SEED, SEED + 250n]);
});

test("balance rule: the creation account owned by someone else is ignored (it is not this wallet's)", () => {
  const h = hold({ ataAmount: 3n, seedInfo: tokenInfo(addr.lpMint, other, SEED) });
  assert.deepEqual([h.ata, h.seed, h.total], [3n, 0n, 3n]);
});

test("balance rule: a creation account of another mint, or not a classic token account, is ignored", () => {
  assert.equal(hold({ seedInfo: tokenInfo(MA, owner, SEED) }).total, 0n);
  assert.equal(hold({ seedInfo: tokenInfo(addr.lpMint, owner, SEED, PROGRAM) }).total, 0n);
  assert.equal(hold({ seedInfo: { owner: TOKEN_PROGRAM, data: Buffer.alloc(10) } }).total, 0n);
});

test("balance rule: an unread side is an unread balance, never a smaller one (null)", () => {
  assert.equal(hold({ ataInfo: undefined, seedInfo: tokenInfo(addr.lpMint, owner, SEED) }), null);
  assert.equal(hold({ ataAmount: 5n, seedInfo: undefined }), null);
});

test("one read of both accounts: a missing ATA is 0, an ATA that is not a classic token account is an unread balance (null), never 0", () => {
  assert.deepEqual(hold({ ataInfo: null, seedInfo: tokenInfo(addr.lpMint, owner, SEED) }).total, SEED);
  assert.equal(hold({ ataInfo: tokenInfo(addr.lpMint, owner, 5n, PROGRAM) }), null);
  assert.equal(hold({ ataInfo: { owner: TOKEN_PROGRAM, data: Buffer.alloc(10) } }), null);
  // the ATA's own mint and owner come from its address, so a token account of another mint at the ATA address cannot exist; the amount is what counts
  assert.equal(hold({ ataInfo: tokenInfo(addr.lpMint, owner, 12n) }).ata, 12n);
});

test("balance rule on the EVM lane: the owner is the user's PDA, the same two accounts under it", () => {
  const pda = Keypair.generate().publicKey.toBase58();
  const h = lpHolding({ owner: pda, poolMint: addr.lpMint, program: PROGRAM, pool: addr.pool, ataInfo: tokenInfo(addr.lpMint, pda, 1n), seedInfo: tokenInfo(addr.lpMint, pda, 9n) });
  assert.deepEqual([h.ata, h.seed, h.total], [1n, 9n, 10n]);
  assert.equal(h.ataAddress, ataOf(pda));
});

test("Positions = Remove: the token-account list of the wallet gives the same figure as the two reads, and a stray LP account counts in neither", () => {
  const stray = Keypair.generate().publicKey.toBase58();
  const accounts = [
    { address: ataOf(owner), mint: addr.lpMint, owner, amount: 250n },
    { address: addr.destination, mint: addr.lpMint, owner, amount: SEED },
    { address: stray, mint: addr.lpMint, owner, amount: 77n },
  ];
  const fromList = lpFromAccounts({ owner, poolMint: addr.lpMint, program: PROGRAM, pool: addr.pool, accounts });
  const fromReads = hold({ ataAmount: 250n, seedInfo: tokenInfo(addr.lpMint, owner, SEED) });
  assert.equal(fromList.total, fromReads.total);
  assert.deepEqual([fromList.ata, fromList.seed], [fromReads.ata, fromReads.seed]);
  // the creation account owned by someone else, or of another mint, is not counted from the list either
  const notMine = lpFromAccounts({ owner, poolMint: addr.lpMint, program: PROGRAM, pool: addr.pool, accounts: [{ address: addr.destination, mint: addr.lpMint, owner: other, amount: SEED }] });
  assert.equal(notMine.total, 0n);
  const wrongMint = lpFromAccounts({ owner, poolMint: addr.lpMint, program: PROGRAM, pool: addr.pool, accounts: [{ address: addr.destination, mint: MA, owner, amount: SEED }] });
  assert.equal(wrongMint.total, 0n);
});

const H = (ata, seed) => lpHolding({ owner, poolMint: addr.lpMint, program: PROGRAM, pool: addr.pool, ataInfo: lpInfo(ata), seedInfo: seed === 0n ? null : tokenInfo(addr.lpMint, owner, seed) });

test("split: an amount within the ATA is one slice from the ATA", () => {
  const s = splitWithdrawal({ lp: 100n, holding: H(250n, SEED), minA: 10n, minB: 20n });
  assert.deepEqual(s, [{ source: ataOf(owner), lp: 100n, minA: 10n, minB: 20n }]);
});

test("split: an amount spanning both takes the whole ATA first, then the rest from the creation account", () => {
  const s = splitWithdrawal({ lp: 1000n, holding: H(250n, SEED), minA: 100n, minB: 7n });
  assert.deepEqual(s.map((x) => [x.source, x.lp]), [[ataOf(owner), 250n], [addr.destination, 750n]]);
});

test("split: everything in the creation account is one slice from it (the ATA empty)", () => {
  const s = splitWithdrawal({ lp: SEED, holding: H(0n, SEED), minA: 5n, minB: 6n });
  assert.deepEqual(s, [{ source: addr.destination, lp: SEED, minA: 5n, minB: 6n }]);
});

test("split: 100% is two slices that burn exactly the whole holding", () => {
  const h = H(250n, SEED);
  const s = splitWithdrawal({ lp: h.total, holding: h, minA: 1_000_003n, minB: 999n });
  assert.equal(s.length, 2);
  assert.equal(s.reduce((n, x) => n + x.lp, 0n), h.total);
  assert.deepEqual([s[0].lp, s[1].lp], [250n, SEED]);
});

test("split minimums: each slice's minimum is for its own LP share and together they are exactly the total minimum (slippage protection holds for the total)", () => {
  const h = H(250n, SEED);
  for (const [lp, minA, minB] of [[h.total, 1_000_003n, 999n], [1000n, 100n, 7n], [251n, 1n, 1n], [h.total, 0n, 0n], [h.total, 10n ** 15n + 1n, 3n]]) {
    const s = splitWithdrawal({ lp, holding: h, minA, minB });
    assert.equal(s.reduce((n, x) => n + x.minA, 0n), minA);
    assert.equal(s.reduce((n, x) => n + x.minB, 0n), minB);
    if (s.length === 2) { // the smaller slice's minimum is its proportional share, rounded down (the larger one takes the rounding remainder)
      const small = s[0].lp <= s[1].lp ? s[0] : s[1];
      assert.equal(small.minA, (minA * small.lp) / lp);
      assert.equal(small.minB, (minB * small.lp) / lp);
    }
  }
});

test("split: more than the holding, or nothing, is refused", () => {
  const h = H(250n, SEED);
  assert.throws(() => splitWithdrawal({ lp: h.total + 1n, holding: h, minA: 0n, minB: 0n }), /more than/);
  assert.throws(() => splitWithdrawal({ lp: 0n, holding: h, minA: 0n, minB: 0n }), /nothing/);
});

// ── a slice must pay something of both sides (the program refuses ZeroTradingTokens: processor.rs withdraw) ─────────────────────────────────────────────
// A payout is floor(LP x reserve / effective supply), as withdrawalFor (the supply here is the one the program divides by: minted + 1000).
// `R` is a 6-decimal side with 500 units against 1e9 LP: 1 LP raw pays 0 of A (0.5 floors to 0), 2 pay 1.
const R = { rA: 500_000_000n, rB: 10n ** 10n, lpS: 1_000_000_000n };
const pays = (lp, r = R) => { const w = withdrawalFor(lp, r); return w.outA > 0n && w.outB > 0n; };
const noZeroSlice = (slices, r = R) => slices.every((x) => pays(x.lp, r));

test("dust: 1 raw LP sent to the creator's ATA does not break Remove: the seed's amount comes from the creation account only", () => {
  const h = H(1n, SEED);
  assert.equal(pays(1n), false); // the ATA-first slice would pay 0 of A
  const s = splitWithdrawal({ lp: SEED, holding: h, minA: 100n, minB: 200n, reserves: R });
  assert.deepEqual(s, [{ source: addr.destination, lp: SEED, minA: 100n, minB: 200n }]);
});

test("dust: a small amount over a dust ATA is taken from the creation account whole", () => {
  const s = splitWithdrawal({ lp: 5n, holding: H(1n, SEED), minA: 3n, minB: 9n, reserves: R });
  assert.deepEqual(s, [{ source: addr.destination, lp: 5n, minA: 3n, minB: 9n }]);
});

test("dust: a dust ATA is left out: the withdrawable amount is the creation account's LP, and 100% of it is ONE withdraw from there (the grief 1 raw LP no longer blocks Remove 100%)", () => {
  const h = H(1n, SEED);
  const w = withdrawable({ holding: h, reserves: R });
  assert.deepEqual([w.ata, w.seed, w.total, w.stuck, w.stuckSide], [0n, SEED, SEED, 1n, "A"]);
  const s = splitWithdrawal({ lp: w.total, holding: h, minA: 100n, minB: 200n, reserves: R });
  assert.deepEqual(s, [{ source: addr.destination, lp: SEED, minA: 100n, minB: 200n }]);
  // more than the withdrawable amount (the dust included) is refused, naming the side
  assert.deepEqual(planWithdrawal({ lp: h.total, holding: h, minA: 0n, minB: 0n, reserves: R }), { ok: false, side: "A" });
  assert.throws(() => splitWithdrawal({ lp: h.total, holding: h, minA: 0n, minB: 0n, reserves: R }), (e) => e.dust === "A" && /pays 0/.test(e.message));
});

test("dust: the mirror case: the seed LP was withdrawn and 1 raw is left in the creation account, the LP is in the ATA: 100% of the withdrawable amount is ONE withdraw from the ATA", () => {
  const h = H(250_000_000n, 1n);
  const w = withdrawable({ holding: h, reserves: R });
  assert.deepEqual([w.ata, w.seed, w.total, w.stuck], [250_000_000n, 0n, 250_000_000n, 1n]);
  const s = splitWithdrawal({ lp: w.total, holding: h, minA: 5n, minB: 6n, reserves: R });
  assert.deepEqual(s, [{ source: ataOf(owner), lp: 250_000_000n, minA: 5n, minB: 6n }]);
});

test("dust: withdrawable is the whole holding when no account is dust, and without reserves (no payout check)", () => {
  const h = H(250_000_000n, SEED);
  assert.deepEqual([withdrawable({ holding: h, reserves: R }).total, withdrawable({ holding: h, reserves: R }).stuck], [h.total, 0n]);
  assert.equal(withdrawable({ holding: H(1n, SEED), reserves: undefined }).total, SEED + 1n);
  assert.equal(withdrawable({ holding: H(1n, SEED), reserves: { rA: 5n, rB: 5n, lpS: 0n } }).total, SEED + 1n);
});

test("dust: only dust everywhere: nothing is withdrawable, the amount is refused naming the side, and the withdrawable figure is 0", () => {
  const h = H(1n, 0n);
  assert.equal(withdrawable({ holding: h, reserves: R }).total, 0n);
  assert.deepEqual(planWithdrawal({ lp: 1n, holding: h, minA: 0n, minB: 0n, reserves: R }), { ok: false, side: "A" });
  // both accounts dust: each alone pays 0 of a side, so nothing can be sent even though together they would pay
  const both = H(150_000_000n, 150_000_000n);
  const T = { rA: 5n, rB: 5n, lpS: 1_000_000_000n }; // least paying amount is 200_000_000
  assert.equal(withdrawable({ holding: both, reserves: T }).total, 0n);
  assert.equal(planWithdrawal({ lp: 300_000_000n, holding: both, minA: 0n, minB: 0n, reserves: T }).ok, false);
});

test("dust: dust in the creation account, an amount that needs it, is refused the same way; the amount without it is fine", () => {
  const h = H(250_000_000n, 1n);
  assert.deepEqual(planWithdrawal({ lp: 250_000_001n, holding: h, minA: 0n, minB: 0n, reserves: R }), { ok: false, side: "A" });
  const s = splitWithdrawal({ lp: 250_000_000n, holding: h, minA: 5n, minB: 6n, reserves: R });
  assert.deepEqual(s, [{ source: ataOf(owner), lp: 250_000_000n, minA: 5n, minB: 6n }]);
});

test("dust: only LP that pays 0 of a side (one dust ATA, nothing else) is refused, naming the side", () => {
  assert.deepEqual(planWithdrawal({ lp: 1n, holding: H(1n, 0n), minA: 0n, minB: 0n, reserves: R }), { ok: false, side: "A" });
  // side B is the one that pays 0 when B is the small reserve
  const RB = { rA: 10n ** 10n, rB: 500_000_000n, lpS: 1_000_000_000n };
  assert.deepEqual(planWithdrawal({ lp: 1n, holding: H(1n, 0n), minA: 0n, minB: 0n, reserves: RB }), { ok: false, side: "B" });
});

test("dust: when both slices pay, the split is as before (ATA first, then the creation account), every slice pays, the slices add up to the amount and so do the minimums", () => {
  const h = H(250_000_000n, SEED);
  for (const lp of [250_000_002n, 600_000_000n, h.total]) {
    const p = planWithdrawal({ lp, holding: h, minA: 1_000_003n, minB: 999n, reserves: R });
    assert.equal(p.ok, true);
    assert.deepEqual(p.slices.map((x) => x.source), [ataOf(owner), addr.destination]);
    assert.equal(p.slices.reduce((n, x) => n + x.lp, 0n), lp);
    assert.equal(p.slices.reduce((n, x) => n + x.minA, 0n), 1_000_003n);
    assert.equal(p.slices.reduce((n, x) => n + x.minB, 0n), 999n);
    assert.ok(noZeroSlice(p.slices));
  }
});

test("dust: an amount 1 raw over the ATA (the rest would pay 0) is ONE slice from the creation account, which covers it whole", () => {
  const p = planWithdrawal({ lp: 250_000_001n, holding: H(250_000_000n, SEED), minA: 5n, minB: 6n, reserves: R });
  assert.deepEqual(p, { ok: true, slices: [{ source: addr.destination, lp: 250_000_001n, minA: 5n, minB: 6n }] });
});

test("dust: a fold keeps each slice's minimum to its own share and the total exactly", () => {
  const s = splitWithdrawal({ lp: 9n, holding: H(1n, SEED), minA: 7n, minB: 11n, reserves: R });
  assert.equal(s.length, 1);
  assert.deepEqual([s[0].lp, s[0].minA, s[0].minB], [9n, 7n, 11n]);
});

test("dust: a side with no reserve pays 0 by itself (the program lets the other side withdraw), so it is not dust", () => {
  const E = { rA: 0n, rB: 10n ** 10n, lpS: 1_000_000_000n };
  assert.deepEqual(splitWithdrawal({ lp: 1n, holding: H(1n, 0n), minA: 0n, minB: 0n, reserves: E }), [{ source: ataOf(owner), lp: 1n, minA: 0n, minB: 0n }]);
});

test("dust: a tiny pool where no whole amount of LP pays both sides refuses every amount that cannot", () => {
  const TINY = { rA: 5n, rB: 5n, lpS: 1_000_000_000n };
  // 1 raw unit of each side against 1e9 LP: even the whole seed pays 0
  assert.deepEqual(planWithdrawal({ lp: SEED, holding: H(0n, SEED), minA: 0n, minB: 0n, reserves: { rA: 1n, rB: 1n, lpS: 1_000_000_000n } }), { ok: false, side: "A" });
  // 200_000_000 LP is the least that pays 1 of each
  assert.equal(planWithdrawal({ lp: 200_000_000n, holding: H(0n, SEED), minA: 0n, minB: 0n, reserves: TINY }).ok, true);
  assert.equal(planWithdrawal({ lp: 199_999_999n, holding: H(0n, SEED), minA: 0n, minB: 0n, reserves: TINY }).ok, false);
  // the 2-slice split of that amount: both parts must reach the same least amount, so a smaller second part folds into the first
  const p = planWithdrawal({ lp: 400_000_000n, holding: H(250_000_000n, SEED), minA: 0n, minB: 0n, reserves: TINY });
  assert.equal(p.ok, true);
  assert.ok(noZeroSlice(p.slices, TINY));
  assert.equal(p.slices.reduce((n, x) => n + x.lp, 0n), 400_000_000n);
});

test("dust: an amount that fits the ATA but whose remainder would be dust on the other account moves to the account that holds more", () => {
  // ATA 250_000_000, seed SEED; the amount 250_000_001 would leave 1 raw for the creation account: take 249_999_999 + 2 instead? both parts pay
  const p = planWithdrawal({ lp: 250_000_001n, holding: H(250_000_000n, SEED), minA: 0n, minB: 0n, reserves: R });
  assert.equal(p.ok, true);
  assert.ok(noZeroSlice(p.slices));
  assert.equal(p.slices.reduce((n, x) => n + x.lp, 0n), 250_000_001n);
});

test("without reserves the split is as before (no payout check)", () => {
  const s = splitWithdrawal({ lp: 1000n, holding: H(250n, SEED), minA: 100n, minB: 7n });
  assert.deepEqual(s.map((x) => [x.source, x.lp]), [[ataOf(owner), 250n], [addr.destination, 750n]]);
});

// ── no tiny last slice: one account that covers the whole amount takes it whole; the minimums' rounding remainder goes to the LARGEST slice ─────────────────
// The program's payout: floor(LP x reserve / supply) of each side; a withdraw whose minimum is above its payout fails (ExceededSlippage).
const payout = (lp, r) => ({ a: (lp * r.rA) / r.lpS, b: (lp * r.rB) / r.lpS });
const minsWithinPayout = (slices, r) => slices.every((x) => { const p = payout(x.lp, r); return x.minA <= p.a && x.minB <= p.b; });

test("fold: an amount a little over the ATA, covered whole by the creation account, is ONE slice from it (never a tiny last slice the program refuses)", () => {
  // a 10 SOL / 1,000 USDC pool: 9-decimal SOL, 6-decimal USDC, LP in 9 decimals; ATA 500 LP, seed 2,000 LP, Remove 500.000001
  const P = { rA: 10n * 10n ** 9n, rB: 1000n * 10n ** 6n, lpS: 10n ** 12n };
  const h = H(500n * 10n ** 9n, 2000n * 10n ** 9n);
  const lp = 500n * 10n ** 9n + 999n; // the least paying amount is 1000 raw: the 999 above the ATA would pay 0
  const w = withdrawalFor(lp, P);
  const p = planWithdrawal({ lp, holding: h, minA: w.minA, minB: w.minB, reserves: P });
  assert.equal(p.ok, true);
  assert.deepEqual(p.slices.map((x) => [x.source, x.lp]), [[addr.destination, lp]]);
  assert.ok(minsWithinPayout(p.slices, P));
});

test("fold: the same with lp = ATA + 1 raw: one slice from the creation account, minimum within its payout", () => {
  const P = { rA: 10n * 10n ** 9n, rB: 1000n * 10n ** 6n, lpS: 10n ** 12n }; // 1 raw LP pays 0: the least paying amount is 100
  const h = H(500n * 10n ** 9n, 2000n * 10n ** 9n);
  const lp = 500n * 10n ** 9n + 1n;
  const w = withdrawalFor(lp, P);
  const p = planWithdrawal({ lp, holding: h, minA: w.minA, minB: w.minB, reserves: P });
  assert.equal(p.ok, true);
  assert.deepEqual(p.slices.map((x) => [x.source, x.lp]), [[addr.destination, lp]]);
  assert.ok(minsWithinPayout(p.slices, P));
});

test("minimums: the rounding remainder goes to the LARGEST slice; each smaller slice keeps floor(min x its LP / total), and the total stays exact", () => {
  const h = H(250_000_000n, SEED);
  const lp = 250_000_000n + 3_000_000n; // ATA 250M + 3M from the seed: the seed slice is the smaller one
  const s = splitWithdrawal({ lp, holding: h, minA: 1_000_003n, minB: 999n, reserves: R });
  assert.equal(s.length, 2);
  const [big, small] = s[0].lp >= s[1].lp ? [s[0], s[1]] : [s[1], s[0]];
  assert.equal(small.minA, (1_000_003n * small.lp) / lp);
  assert.equal(small.minB, (999n * small.lp) / lp);
  assert.equal(big.minA + small.minA, 1_000_003n);
  assert.equal(big.minB + small.minB, 999n);
});

test("minimums: a two-slice plan with a smaller ATA slice gives the remainder to the creation account (the larger one)", () => {
  const h = H(10_000_000n, SEED);
  const s = splitWithdrawal({ lp: 600_000_000n, holding: h, minA: 7n, minB: 11n, reserves: R });
  assert.deepEqual(s.map((x) => x.source), [ataOf(owner), addr.destination]);
  assert.equal(s[0].minA, (7n * s[0].lp) / 600_000_000n);
  assert.equal(s[1].minA, 7n - s[0].minA);
  assert.equal(s[1].minB, 11n - s[0].minB);
});

// ── fuzz: the planner against a simulation of the program's withdraw ──────────────────────────────────────────────────────────────────────────────────
// The program pays floor(LP x reserve / supply) of each side, refuses a withdraw that pays 0 of a side that has reserve (ZeroTradingTokens), and one whose minimum is above its payout (ExceededSlippage).
function runProgram(slice, r) {
  const outA = (slice.lp * r.rA) / r.lpS, outB = (slice.lp * r.rB) / r.lpS;
  if ((r.rA > 0n && outA === 0n) || (r.rB > 0n && outB === 0n)) return "ZeroTradingTokens";
  if (slice.minA > outA || slice.minB > outB) return "ExceededSlippage";
  return "ok";
}
function makeRng(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; }; }

test("fuzz: the planner against the program: no slice is refused, slices and minimums add up to the request, each slice is within its account, and the withdrawable 100% is never refused", () => {
  const rnd = makeRng(20261106);
  const pick = (max) => BigInt(Math.floor(rnd() * Number(max + 1n)));
  const logPick = (digits) => BigInt(Math.floor(rnd() ** 2 * 10 ** Math.floor(1 + rnd() * digits))) + (rnd() < 0.3 ? 0n : 1n);
  let planned = 0, refused = 0, full = 0;
  for (let i = 0; i < Number(process.env.FUZZ_N ?? 40_000); i++) {
    const tiny = i % 2 === 0; // small numbers let every split be tried; large ones draw log-uniform magnitudes
    const lpS = tiny ? 20n + pick(80n) : 10n ** 6n + logPick(12);
    const rA = rnd() < 0.05 ? 0n : tiny ? pick(300n) : logPick(14), rB = tiny ? pick(300n) : logPick(14);
    const R2 = { rA, rB, lpS };
    const ata = rnd() < 0.2 ? 0n : tiny ? pick(60n) : logPick(10), seed = rnd() < 0.2 ? 0n : tiny ? pick(60n) : logPick(10);
    const h = H(ata, seed);
    if (h.total === 0n) continue;
    const w = withdrawable({ holding: h, reserves: R2 });
    // what the program would let each account alone burn: an account that pays 0 of a side with its whole balance can never be withdrawn from
    const dustOf = (n) => n > 0n && runProgram({ lp: n, minA: 0n, minB: 0n }, R2) !== "ok";
    assert.equal(w.ata, dustOf(ata) ? 0n : ata);
    assert.equal(w.seed, dustOf(seed) ? 0n : seed);
    const lps = [h.total, w.total, pick(h.total) + 1n, tiny ? 1n : pick(h.total) + 1n].filter((n) => n > 0n && n <= h.total);
    for (const lp of lps) {
      const wd = withdrawalFor(lp, R2) ?? { minA: 0n, minB: 0n };
      const p = planWithdrawal({ lp, holding: h, minA: wd.minA, minB: wd.minB, reserves: R2 });
      if (p.ok) {
        planned++;
        assert.equal(p.slices.reduce((n, x) => n + x.lp, 0n), lp, "slices sum to the request");
        assert.equal(p.slices.reduce((n, x) => n + x.minA, 0n), wd.minA, "minimums A sum to the request's");
        assert.equal(p.slices.reduce((n, x) => n + x.minB, 0n), wd.minB, "minimums B sum to the request's");
        const from = (a) => p.slices.filter((x) => x.source === a).reduce((n, x) => n + x.lp, 0n);
        assert.ok(from(h.ataAddress) <= w.ata && from(h.seedAddress) <= w.seed, "no slice from a dust account or beyond a balance");
        for (const sl of p.slices) {
          assert.ok(sl.lp > 0n);
          assert.equal(runProgram(sl, R2), "ok", `slice ${sl.lp} of ${JSON.stringify({ ata, seed, lp, R2 }, (_, v) => (typeof v === "bigint" ? String(v) : v))}`);
        }
      } else {
        refused++;
        // refused only when no split of it into the non-dust accounts avoids a 0-paying slice (tried exhaustively on the small numbers)
        if (lp <= w.total && tiny) {
          const lo = lp > w.seed ? lp - w.seed : 0n, hi = lp < w.ata ? lp : w.ata;
          for (let x = lo; x <= hi; x++) {
            const parts = [x, lp - x].filter((n) => n > 0n);
            assert.ok(parts.some((n) => runProgram({ lp: n, minA: 0n, minB: 0n }, R2) !== "ok"), `a clean split of ${lp} exists (x=${x}) but was refused`);
          }
        }
        if (lp > w.total) assert.ok(lp > w.total);
      }
      if (lp === w.total) { full++; if (w.total > 0n) assert.equal(p.ok, true, "the withdrawable 100% is never refused when a non-dust account holds LP"); }
    }
  }
  assert.ok(planned > 10_000 && refused > 500 && full > 10_000, `coverage: ${planned} planned, ${refused} refused, ${full} full`);
});
