import { test } from "node:test";
import assert from "node:assert/strict";
import { pickInitialChainId, normalizeChains } from "./core.mjs";
import { CHAIN_STORAGE_KEY } from "./store-constants.mjs";

test("storage key is stable", () => { assert.equal(CHAIN_STORAGE_KEY, "rome-dex.chainId"); });

test("initial selection uses persisted then first", () => {
  const cs = normalizeChains({ chains: [
    { chainId: "1", name: "a", evmRpc: "e", solanaRpc: "s", explorerBase: "x", romeEvmProgramId: "r", dex: { dexProgram: "d" } },
    { chainId: "2", name: "b", evmRpc: "e", solanaRpc: "s", explorerBase: "x", romeEvmProgramId: "r", dex: { dexProgram: "d" } },
  ] });
  assert.equal(pickInitialChainId(cs, "2"), "2");
  assert.equal(pickInitialChainId(cs, null), "1");
});
