// The per-chain floor for listing open pools (chains.yaml `openPoolFloorUsd`): optional, validated, default applied by the indexer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeChains } from "./core.mjs";

const base = {
  chainId: "200010", name: "Hadrian", evmRpc: "https://evm/", solanaRpc: "https://sol/", solanaCluster: "devnet",
  explorerBase: "https://x/tx", romeEvmProgramId: "RPT", oracle: { feeds: {} }, dex: { dexProgram: "P", tiers: [] },
};
const one = (extra) => normalizeChains({ chains: [{ ...base, ...extra }] })[0];

test("openPoolFloorUsd: absent stays absent (the indexer applies its default of $1,000)", () => {
  assert.equal("openPoolFloorUsd" in one({}), false);
});

test("openPoolFloorUsd: a number of zero or more is kept per chain", () => {
  assert.equal(one({ openPoolFloorUsd: 2500 }).openPoolFloorUsd, 2500);
  assert.equal(one({ openPoolFloorUsd: 0 }).openPoolFloorUsd, 0);
  assert.equal(one({ openPoolFloorUsd: 0.5 }).openPoolFloorUsd, 0.5);
});

test("openPoolFloorUsd: anything else is refused at load, naming the setting", () => {
  for (const bad of [-1, "1000", Number.NaN, Infinity, null, true]) {
    assert.throws(() => one({ openPoolFloorUsd: bad }), /openPoolFloorUsd/, String(bad));
  }
});
