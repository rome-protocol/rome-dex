// poolPda.mjs: the pool's addresses from (program, mint A, mint B, fee), pinned to the real Hadrian USDC/SOL 0.30% pool
// (app/chains.yaml, poolId 30) so it cannot drift from lib/createPool.ts, which builds the same addresses for CreatePool.
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolvePoolAddresses, TOKEN_PROGRAM, TOKEN_2022_PROGRAM } from "./poolPda.mjs";
import { POOL30, PROGRAM, USDC, WSOL } from "../indexer/helpers.mjs";

test("the derivation gives Hadrian's configured USDC/SOL 0.30% pool, its LP mint and its vaults", () => {
  const r = resolvePoolAddresses(PROGRAM, USDC, WSOL, 30, TOKEN_PROGRAM, TOKEN_PROGRAM);
  assert.equal(r.pool, POOL30.swapState);
  assert.equal(r.lpMint, POOL30.poolMint);
  assert.equal(r.vaultA, POOL30.vaultA);
  assert.equal(r.vaultB, POOL30.vaultB);
  assert.ok(r.destination.length >= 32 && r.authority.length >= 32);
  assert.ok(Number.isInteger(r.authorityBump) && r.authorityBump >= 0 && r.authorityBump <= 255);
});

test("the order of the mints is part of the seed, and each vault uses its own mint's token program", () => {
  const swapped = resolvePoolAddresses(PROGRAM, WSOL, USDC, 30, TOKEN_PROGRAM, TOKEN_PROGRAM);
  assert.notEqual(swapped.pool, POOL30.swapState);
  const mixed = resolvePoolAddresses(PROGRAM, USDC, WSOL, 30, TOKEN_PROGRAM, TOKEN_2022_PROGRAM);
  assert.equal(mixed.pool, POOL30.swapState);
  assert.equal(mixed.vaultA, POOL30.vaultA);
  assert.notEqual(mixed.vaultB, POOL30.vaultB);
});

test("the fee is a u16 seed", () => {
  assert.notEqual(resolvePoolAddresses(PROGRAM, USDC, WSOL, 5, TOKEN_PROGRAM, TOKEN_PROGRAM).pool, POOL30.swapState);
  assert.throws(() => resolvePoolAddresses(PROGRAM, USDC, WSOL, 70000, TOKEN_PROGRAM, TOKEN_PROGRAM));
});
