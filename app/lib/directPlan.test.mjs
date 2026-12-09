import { test } from "node:test";
import assert from "node:assert/strict";
import { requiredMints, planDirect, isTokenAccount } from "./directPlan.mjs";
import { normalizeChains } from "./chains/core.mjs";

const pool = { mintA: "MintA", mintB: "MintB", poolMint: "MintLP" };
test("requiredMints: swap needs the output token, add needs LP then A and B, remove needs A and B", () => {
  assert.deepEqual(requiredMints("swap", "AtoB", pool), ["MintB"]);
  assert.deepEqual(requiredMints("swap", "BtoA", pool), ["MintA"]);
  assert.deepEqual(requiredMints("add", "AtoB", pool), ["MintLP", "MintA", "MintB"]);
  assert.deepEqual(requiredMints("remove", "AtoB", pool), ["MintA", "MintB"]);
  assert.throws(() => requiredMints("zap", "AtoB", pool), /unknown/);
});

test("planDirect: creates exactly the missing accounts", () => {
  const p = planDirect({ op: "swap", dir: "AtoB", pool, existing: [] });
  assert.deepEqual(p, { create: ["MintB"] });
  const have = planDirect({ op: "swap", dir: "AtoB", pool, existing: ["MintB"] });
  assert.deepEqual(have, { create: [] });
});

test("planDirect: add liquidity creates the LP account and any missing token account", () => {
  const p = planDirect({ op: "add", dir: "AtoB", pool, existing: new Set(["MintA"]) });
  assert.deepEqual(p.create, ["MintLP", "MintB"]);
  const first = planDirect({ op: "add", dir: "AtoB", pool, existing: new Set(["MintA", "MintB"]) });
  assert.deepEqual(first.create, ["MintLP"]);
});

test("planDirect: remove liquidity creates both token accounts when missing", () => {
  assert.deepEqual(planDirect({ op: "remove", dir: "AtoB", pool, existing: ["MintLP"] }).create, ["MintA", "MintB"]);
  assert.deepEqual(planDirect({ op: "remove", dir: "AtoB", pool, existing: ["MintA", "MintB", "MintLP"] }).create, []);
});

test("chains.yaml: a chain that still sets dex.router is refused with a plain message", () => {
  const raw = (dex) => ({ chains: [{ chainId: "1", name: "x", evmRpc: "e", solanaRpc: "s", explorerBase: "x", romeEvmProgramId: "r", dex }] });
  const ok = normalizeChains(raw({ dexProgram: "P", tiers: [] }));
  assert.equal(ok[0].dex.router, undefined);
  assert.throws(
    () => normalizeChains(raw({ dexProgram: "P", router: "0x01", tiers: [] })),
    /dex\.router is no longer supported.*remove it/,
  );
  // an empty value is a stale key too
  assert.throws(() => normalizeChains(raw({ dexProgram: "P", router: "", tiers: [] })), /dex\.router is no longer supported/);
  assert.throws(() => normalizeChains(raw({ router: "0x01" })), /dexProgram|dex\.router/);
});

test("isTokenAccount: only an account owned by the token program counts as present", () => {
  const tok = { equals: (o) => o === tok };
  const sys = { equals: (o) => o === sys };
  assert.equal(isTokenAccount({ owner: tok }, tok), true);
  assert.equal(isTokenAccount({ owner: sys }, tok), false); // lamports sent to the ATA address
  assert.equal(isTokenAccount(null, tok), false);
  assert.equal(isTokenAccount(undefined, tok), false);
});
