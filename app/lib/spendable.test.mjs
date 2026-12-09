import { test } from "node:test";
import assert from "node:assert/strict";
import { spendableSol, totalSol, solReserve, TOKEN_ACCOUNT_RENT_LAMPORTS, SOL_FEE_RESERVE_LAMPORTS } from "./spendable.mjs";

test("constants: ATA rent 2,039,280 lamports and 0.002 SOL for fees", () => {
  assert.equal(TOKEN_ACCOUNT_RENT_LAMPORTS, 2_039_280n);
  assert.equal(SOL_FEE_RESERVE_LAMPORTS, 2_000_000n);
});

test("spendable SOL = plain + wSOL - rent for each account to create - 0.002 SOL", () => {
  const plain = 1_000_000_000n, wsol = 250_000_000n;
  assert.equal(spendableSol({ plainLamports: plain, wsolRaw: wsol, accountsToCreate: 0 }), 1_248_000_000n);
  assert.equal(spendableSol({ plainLamports: plain, wsolRaw: wsol, accountsToCreate: 1 }), 1_248_000_000n - 2_039_280n);
  assert.equal(spendableSol({ plainLamports: plain, wsolRaw: wsol, accountsToCreate: 2 }), 1_248_000_000n - 2n * 2_039_280n);
});

test("a plain-SOL wallet with no wSOL account can spend (no wrapped-SOL account needed)", () => {
  assert.equal(spendableSol({ plainLamports: 2_000_000_000n, wsolRaw: 0n, accountsToCreate: 2 }), 2_000_000_000n - 2_000_000n - 2n * 2_039_280n);
});

test("never negative", () => {
  assert.equal(spendableSol({ plainLamports: 1_000n, wsolRaw: 0n, accountsToCreate: 2 }), 0n);
  assert.equal(spendableSol({ plainLamports: 0n, wsolRaw: 0n, accountsToCreate: 0 }), 0n);
});

test("a failed read stays null, never 0", () => {
  assert.equal(spendableSol({ plainLamports: null, wsolRaw: 5n, accountsToCreate: 0 }), null);
  assert.equal(spendableSol({ plainLamports: 5n, wsolRaw: null, accountsToCreate: 0 }), null);
  assert.equal(totalSol({ plainLamports: null, wsolRaw: 1n }), null);
});

test("solReserve ignores junk counts; totalSol adds both sides", () => {
  assert.equal(solReserve(-3), 2_000_000n);
  assert.equal(solReserve(undefined), 2_000_000n);
  assert.equal(totalSol({ plainLamports: 3n, wsolRaw: 4n }), 7n);
});
