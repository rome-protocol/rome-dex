import test from "node:test";
import assert from "node:assert/strict";
import { isTestnet, chainTitle } from "./chainLabel.mjs";

test("a test cluster is named a testnet, mainnet is not", () => {
  assert.equal(chainTitle({ name: "Hadrian", solanaCluster: "devnet" }), "Hadrian testnet");
  assert.equal(chainTitle({ name: "Rubicon", solanaCluster: "mainnet-beta" }), "Rubicon");
  assert.equal(isTestnet({ solanaCluster: "mainnet" }), false);
  assert.equal(chainTitle(null), "");
});
