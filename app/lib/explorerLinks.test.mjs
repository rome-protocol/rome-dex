import { test } from "node:test";
import assert from "node:assert/strict";
import { addressUrl } from "./explorerLinks.mjs";

const devnet = { explorerBase: "https://via.example/x", solanaCluster: "devnet" };

test("an EVM address opens on the chain's explorer", () => {
  assert.equal(addressUrl("0xabc", "evm", devnet), "https://via.example/x/address/0xabc");
});
test("a chain explorer base that ends in /tx still gives the address page", () => {
  assert.equal(addressUrl("0xabc", "evm", { ...devnet, explorerBase: "https://via.example/tx" }), "https://via.example/address/0xabc");
  assert.equal(addressUrl("0xabc", "evm", { ...devnet, explorerBase: "https://via.example/tx/" }), "https://via.example/address/0xabc");
});
test("a Solana address opens on the Solana explorer, pinned to the chain's cluster", () => {
  assert.equal(addressUrl("So1", "solana", devnet), "https://explorer.solana.com/address/So1?cluster=devnet");
  assert.equal(addressUrl("So1", "solana", { ...devnet, solanaCluster: "testnet" }), "https://explorer.solana.com/address/So1?cluster=testnet");
  assert.equal(addressUrl("So1", "solana", { ...devnet, solanaCluster: "mainnet" }), "https://explorer.solana.com/address/So1");
});
test("no address or no chain gives no link", () => {
  assert.equal(addressUrl("", "evm", devnet), null);
  assert.equal(addressUrl("0xabc", "evm", null), null);
  assert.equal(addressUrl("0xabc", "evm", { solanaCluster: "devnet" }), null);
});
