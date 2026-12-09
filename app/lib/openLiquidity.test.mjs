// openLiquidity.mjs: add and remove liquidity on a pool anyone created. The pool is PINNED: its config is derived from the entry, and every builder takes that
// config as is (there is no lookup by (pair, tier) anywhere in it). The LP math is the screen's own (liqCheck.mjs) over the live reserves with the program's virtual lock.
import test from "node:test";
import assert from "node:assert/strict";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import { NATIVE_MINT, TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ethers } from "ethers";
import {
  MINIMUM_LP_SUPPLY, openPoolOf, liveReserves, solanaDepositIxs, solanaWithdrawIxs, evmDepositInvoke, evmWithdrawInvoke, withdrawInvokes, depositData, withdrawData,
} from "./openLiquidity.mjs";
import { resolvePoolAddresses, TOKEN_PROGRAM } from "./poolPda.mjs";
import { depositFromA, withdrawalFor } from "./liqCheck.mjs";

const PROGRAM = "6uGAEN6UJgJUcDoUNHtGQoGwcSRSx4nEBtsYtfkhyaey";
const WSOL = NATIVE_MINT.toBase58();
const FOO = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const BAR = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const owner = new PublicKey("Es9vMFrzaCERmJfrF4H2FYD4KCoNyFnHAzFyFgBnMSJt");

const sortedPair = (x, y) => (Buffer.compare(new PublicKey(x).toBuffer(), new PublicKey(y).toBuffer()) < 0 ? [x, y] : [y, x]);
function entryFor(mintA, mintB, feeBps = 30, over = {}) {
  const r = resolvePoolAddresses(PROGRAM, mintA, mintB, feeBps, TOKEN_PROGRAM, TOKEN_PROGRAM);
  return { kind: "simple", pool: r.pool, program: PROGRAM, mintA, mintB, symbolA: "A", symbolB: "B", decimalsA: 6, decimalsB: 9, vaultA: r.vaultA, vaultB: r.vaultB, feeBps, tier: "0.30%", createdSig: "", createdAt: 0, ...over };
}
const [FA, FB] = sortedPair(FOO, BAR);
const [WA, WB] = sortedPair(FOO, WSOL);
const kinds = (ixs) => ixs.map((ix) => (ix.programId.equals(SystemProgram.programId) ? "transfer" : ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) ? "ata" : ix.programId.equals(TOKEN_PROGRAM_ID) ? (ix.data[0] === 17 ? "sync" : ix.data[0] === 9 ? "close" : "token") : ix.programId.toBase58() === PROGRAM ? `dex${ix.data[0]}` : "other"));

test("openPoolOf: the config is derived from the entry (program, mints in the pool's own order, fee), every account canonical", () => {
  const e = entryFor(FA, FB);
  const p = openPoolOf(e);
  const r = resolvePoolAddresses(PROGRAM, FA, FB, 30, TOKEN_PROGRAM, TOKEN_PROGRAM);
  assert.equal(p.swapState.toBase58(), e.pool);
  assert.equal(p.authority.toBase58(), r.authority);
  assert.equal(p.vaultA.toBase58(), r.vaultA);
  assert.equal(p.vaultB.toBase58(), r.vaultB);
  assert.equal(p.poolMint.toBase58(), r.lpMint);
  assert.equal(p.program.toBase58(), PROGRAM);
  assert.deepEqual([p.mintA.toBase58(), p.mintB.toBase58()], [FA, FB]);
  assert.deepEqual([p.tier, p.bps, p.symbolA, p.symbolB, p.decimalsA, p.decimalsB], ["0.30%", 30, "A", "B", 6, 9]);
});

test("openPoolOf: an entry whose pool address is not the one its tokens and fee derive to is refused (the pool is pinned, never another one)", () => {
  const e = entryFor(FA, FB);
  assert.throws(() => openPoolOf({ ...e, pool: owner.toBase58() }), /does not match/);
  assert.throws(() => openPoolOf({ ...e, feeBps: 100 }), /does not match/); // another fee derives another pool
  assert.throws(() => openPoolOf({ ...e, vaultA: owner.toBase58() }), /does not match/); // a stored vault that is not the canonical one
  assert.doesNotThrow(() => openPoolOf({ ...e, vaultA: "", vaultB: "" })); // a row without vaults (not read yet): derived
});

test("MINIMUM_LP_SUPPLY is the program's virtual lock", () => { assert.equal(MINIMUM_LP_SUPPLY, 1_000n); });

test("liveReserves: reserves are the vault balances less the accrued protocol fees; the LP supply is the mint supply plus the 1,000 virtual lock", () => {
  const vault = (amount) => { const b = Buffer.alloc(165); b.writeBigUInt64LE(BigInt(amount), 64); return b; };
  const mint = (supply) => { const b = Buffer.alloc(82); b.writeBigUInt64LE(BigInt(supply), 36); return b; };
  const state = Buffer.alloc(308); state[0] = 2; state[1] = 1; state.writeBigUInt64LE(7n, 292); state.writeBigUInt64LE(11n, 300); // protocol fees A, B
  const r = liveReserves({ vaultA: vault(1_000_007), vaultB: vault(2_000_011), state, mint: mint(5_000_000) });
  assert.deepEqual(r, { rA: 1_000_000n, rB: 2_000_000n, lpS: 5_001_000n });
});

test("liveReserves: any account that is missing or unreadable throws (a failed read is never a zero pool)", () => {
  const ok = () => { const b = Buffer.alloc(165); return b; };
  const mint = Buffer.alloc(82);
  const state = Buffer.alloc(308); state[0] = 2; state[1] = 1;
  assert.throws(() => liveReserves({ vaultA: null, vaultB: ok(), state, mint }), /not read/);
  assert.throws(() => liveReserves({ vaultA: ok(), vaultB: null, state, mint }), /not read/);
  assert.throws(() => liveReserves({ vaultA: ok(), vaultB: ok(), state: null, mint }), /not read/);
  assert.throws(() => liveReserves({ vaultA: ok(), vaultB: ok(), state, mint: null }), /not read/);
  assert.throws(() => liveReserves({ vaultA: ok(), vaultB: ok(), state: Buffer.alloc(308), mint }), /not read/); // not a SwapV2 state
});

test("the screen's quote mirrors over the live reserves: the whole minted supply is not the whole pool (the 1,000 locked units stay)", () => {
  const reserves = { rA: 1_000_000n, rB: 2_000_000n, lpS: 5_001_000n }; // mint supply 5,000,000
  const w = withdrawalFor(5_000_000n, reserves); // the creator holds every minted unit
  assert.ok(w.outA < reserves.rA && w.outB < reserves.rB);
  assert.equal(w.outA, (5_000_000n * 1_000_000n) / 5_001_000n);
  const d = depositFromA(100_000n, reserves);
  assert.equal(d.lp, (100_000n * 5_001_000n) / 1_000_000n);
});

// ---- the Solana lane ----

test("Solana deposit on a pinned pool: ensure A, B and LP accounts, the deposit on THAT pool's accounts, nothing wrapped when no side is SOL", () => {
  const pool = openPoolOf(entryFor(FA, FB));
  const ixs = solanaDepositIxs({ pool, authority: owner, lp: 5n, maxA: 100n, maxB: 200n, balA: null, balB: null });
  assert.deepEqual(kinds(ixs), ["ata", "ata", "ata", "dex2"]);
  const dep = ixs[3];
  assert.equal(dep.programId.toBase58(), PROGRAM);
  const k = dep.keys.map((m) => m.pubkey.toBase58());
  assert.equal(k[0], pool.swapState.toBase58());
  assert.equal(k[1], pool.authority.toBase58());
  assert.equal(k[2], owner.toBase58());
  assert.equal(dep.keys[2].isSigner, true);
  assert.equal(k[3], getAssociatedTokenAddressSync(pool.mintA, owner).toBase58());
  assert.equal(k[4], getAssociatedTokenAddressSync(pool.mintB, owner).toBase58());
  assert.equal(k[5], pool.vaultA.toBase58());
  assert.equal(k[6], pool.vaultB.toBase58());
  assert.equal(k[7], pool.poolMint.toBase58());
  assert.equal(k[8], getAssociatedTokenAddressSync(pool.poolMint, owner).toBase58());
  assert.deepEqual(Array.from(dep.data), Array.from(depositData(5n, 100n, 200n)));
});

test("Solana deposit with a SOL side: the wSOL account is wrapped up to the max and CLOSED last (the unused excess comes back as plain SOL)", () => {
  const pool = openPoolOf(entryFor(WA, WB));
  const solIsB = pool.mintB.equals(NATIVE_MINT);
  const ixs = solanaDepositIxs({ pool, authority: owner, lp: 5n, maxA: 100n, maxB: 5_000_000_000n, balA: solIsB ? null : 0n, balB: solIsB ? 0n : null });
  const k = kinds(ixs);
  assert.deepEqual(k, ["ata", "ata", "ata", "transfer", "sync", "dex2", "close"]);
  assert.equal(k[k.length - 1], "close"); // always closed, whatever the balance was before
  const wsol = getAssociatedTokenAddressSync(NATIVE_MINT, owner);
  assert.ok(ixs[6].keys[0].pubkey.equals(wsol) && ixs[6].keys[1].pubkey.equals(owner));
});

test("Solana deposit with enough wSOL already: nothing wrapped, still closed after", () => {
  const pool = openPoolOf(entryFor(WA, WB));
  const solIsB = pool.mintB.equals(NATIVE_MINT);
  const big = 10_000_000_000n;
  const ixs = solanaDepositIxs({ pool, authority: owner, lp: 5n, maxA: solIsB ? 100n : big, maxB: solIsB ? big : 100n, balA: solIsB ? null : big, balB: solIsB ? big : null });
  assert.deepEqual(kinds(ixs), ["ata", "ata", "ata", "dex2", "close"]);
});

test("Solana withdraw on a pinned pool: ensure the payout accounts, the withdraw on THAT pool, wSOL closed after when a side is SOL", () => {
  const pool = openPoolOf(entryFor(WA, WB));
  const ixs = solanaWithdrawIxs({ pool, authority: owner, lp: 9n, minA: 1n, minB: 2n });
  assert.deepEqual(kinds(ixs), ["ata", "ata", "dex3", "close"]);
  const w = ixs[2];
  const k = w.keys.map((m) => m.pubkey.toBase58());
  assert.equal(k[0], pool.swapState.toBase58());
  assert.equal(k[2], owner.toBase58());
  assert.ok(k.includes(pool.vaultA.toBase58()) && k.includes(pool.vaultB.toBase58()) && k.includes(pool.poolMint.toBase58()));
  assert.deepEqual(Array.from(w.data), Array.from(withdrawData(9n, 1n, 2n)));
  const plain = solanaWithdrawIxs({ pool: openPoolOf(entryFor(FA, FB)), authority: owner, lp: 9n, minA: 1n, minB: 2n });
  assert.deepEqual(kinds(plain), ["ata", "ata", "dex3"]); // no SOL side: no close
});

test("deposit and withdraw instruction data: tag, then three u64 little-endian", () => {
  assert.deepEqual(Array.from(depositData(1n, 2n, 3n)), [2, 1, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(withdrawData(1n, 2n, 3n)[0], 3);
});

// ---- the EVM lane: the owner is the user's external_auth PDA ----

test("EVM deposit and withdraw on a pinned pool: the same accounts with the user's PDA as the signing authority", () => {
  const pool = openPoolOf(entryFor(FA, FB));
  const pda = owner; // any key stands in for the external_auth PDA
  const d = evmDepositInvoke({ pool, owner: pda, lp: 5n, maxA: 100n, maxB: 200n });
  assert.equal(d.accounts[0].pubkey.toBase58(), pool.swapState.toBase58());
  assert.equal(d.accounts[2].pubkey.toBase58(), pda.toBase58());
  assert.equal(d.accounts[2].isSigner, true);
  assert.equal(d.accounts[3].pubkey.toBase58(), getAssociatedTokenAddressSync(pool.mintA, pda).toBase58());
  assert.deepEqual(Array.from(d.data), Array.from(depositData(5n, 100n, 200n)));
  const w = evmWithdrawInvoke({ pool, owner: pda, lp: 9n, minA: 1n, minB: 2n });
  assert.equal(w.accounts[0].pubkey.toBase58(), pool.swapState.toBase58());
  assert.deepEqual(Array.from(w.data), Array.from(withdrawData(9n, 1n, 2n)));
  // the invoke calldata the CPI precompile takes is built from exactly these
  const iface = new ethers.Interface(["function invoke(bytes32 program,(bytes32,bool,bool)[] accounts,bytes data)"]);
  const b32 = (k) => "0x" + Buffer.from(k.toBuffer()).toString("hex");
  const cd = iface.encodeFunctionData("invoke", [b32(pool.program), d.accounts.map((a) => [b32(a.pubkey), a.isSigner, a.isWritable]), "0x" + d.data.toString("hex")]);
  assert.equal(iface.decodeFunctionData("invoke", cd)[0], b32(pool.program));
});

// ---- the creator's seed LP: a withdraw can burn from the creation account [cp_dest, pool] too ----

test("EVM withdraw from another LP account (the creation account): only the LP source changes, the owner still signs", () => {
  const pool = openPoolOf(entryFor(FA, FB));
  const pda = owner;
  const seed = new PublicKey(resolvePoolAddresses(PROGRAM, FA, FB, 30, TOKEN_PROGRAM, TOKEN_PROGRAM).destination);
  const w = evmWithdrawInvoke({ pool, owner: pda, lp: 9n, minA: 1n, minB: 2n, source: seed });
  const base = evmWithdrawInvoke({ pool, owner: pda, lp: 9n, minA: 1n, minB: 2n });
  assert.equal(w.accounts[4].pubkey.toBase58(), seed.toBase58()); // the LP account that is burned from
  assert.equal(base.accounts[4].pubkey.toBase58(), getAssociatedTokenAddressSync(pool.poolMint, pda, true).toBase58());
  w.accounts.forEach((a, i) => { if (i !== 4) assert.deepEqual(a, base.accounts[i]); });
  assert.equal(w.accounts[2].isSigner, true);
  assert.equal(w.accounts[4].isWritable, true);
  assert.deepEqual(Array.from(w.data), Array.from(withdrawData(9n, 1n, 2n)));
});

test("EVM remove builds one invoke per slice, each with its own source, amount and minimums, in order", () => {
  const pool = openPoolOf(entryFor(FA, FB));
  const pda = owner;
  const seed = resolvePoolAddresses(PROGRAM, FA, FB, 30, TOKEN_PROGRAM, TOKEN_PROGRAM).destination;
  const ata = getAssociatedTokenAddressSync(pool.poolMint, pda, true).toBase58();
  const calls = withdrawInvokes({ pool, owner: pda, slices: [{ source: ata, lp: 250n, minA: 3n, minB: 4n }, { source: seed, lp: 750n, minA: 10n, minB: 20n }] });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map((c) => c.accounts[4].pubkey.toBase58()), [ata, seed]);
  assert.deepEqual(calls.map((c) => Array.from(c.data)), [Array.from(withdrawData(250n, 3n, 4n)), Array.from(withdrawData(750n, 10n, 20n))]);
});

test("Solana remove over two LP accounts: ONE transaction, the payout accounts ensured once, two withdraws, the wSOL closed once at the end", () => {
  const pool = openPoolOf(entryFor(WA, WB));
  const seed = resolvePoolAddresses(PROGRAM, WA, WB, 30, TOKEN_PROGRAM, TOKEN_PROGRAM).destination;
  const ata = getAssociatedTokenAddressSync(pool.poolMint, owner, true).toBase58();
  const slices = [{ source: ata, lp: 250n, minA: 3n, minB: 4n }, { source: seed, lp: 750n, minA: 10n, minB: 20n }];
  const ixs = solanaWithdrawIxs({ pool, authority: owner, slices });
  assert.deepEqual(kinds(ixs), ["ata", "ata", "dex3", "dex3", "close"]);
  assert.deepEqual([ixs[2], ixs[3]].map((ix) => ix.keys[4].pubkey.toBase58()), [ata, seed]);
  assert.deepEqual([ixs[2], ixs[3]].map((ix) => Array.from(ix.data)), [Array.from(withdrawData(250n, 3n, 4n)), Array.from(withdrawData(750n, 10n, 20n))]);
  assert.ok([ixs[2], ixs[3]].every((ix) => ix.keys[2].pubkey.equals(owner) && ix.keys[2].isSigner));
  // the single-amount call is unchanged
  assert.deepEqual(kinds(solanaWithdrawIxs({ pool, authority: owner, lp: 9n, minA: 1n, minB: 2n })), ["ata", "ata", "dex3", "close"]);
  const plain = solanaWithdrawIxs({ pool: openPoolOf(entryFor(FA, FB)), authority: owner, slices: [{ source: ata, lp: 1n, minA: 0n, minB: 0n }, { source: seed, lp: 1n, minA: 0n, minB: 0n }] });
  assert.deepEqual(kinds(plain), ["ata", "ata", "dex3", "dex3"]); // no SOL side: no close
});
