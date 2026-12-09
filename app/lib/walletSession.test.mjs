import { test } from "node:test";
import assert from "node:assert/strict";
import { applyConnect, restoreTarget, WALLET_KEY, LEGACY_WALLETS_KEY } from "./walletSession.mjs";

// One wallet at a time. The decision lives in one pure function the provider
// applies on every connect — never in the click handlers, which a silent
// restore bypasses (both wallets reconnect without a click).

test("applyConnect: connecting the EVM wallet while Solana is connected evicts Solana", () => {
  const r = applyConnect({ evm: null, solana: "9nMk…PkLm" }, "evm", "0x1111");
  assert.deepEqual(r.next, { evm: "0x1111", solana: null });
  assert.equal(r.evict, "solana");
});

test("applyConnect: connecting Solana while EVM is connected evicts EVM", () => {
  const r = applyConnect({ evm: "0x1111", solana: null }, "solana", "9nMk");
  assert.deepEqual(r.next, { evm: null, solana: "9nMk" });
  assert.equal(r.evict, "evm");
});

test("applyConnect: nothing to evict when the other side is already disconnected", () => {
  const r = applyConnect({ evm: null, solana: null }, "evm", "0x1111");
  assert.deepEqual(r.next, { evm: "0x1111", solana: null });
  assert.equal(r.evict, null);
});

test("restoreTarget: the single remembered wallet is restored", () => {
  assert.deepEqual(restoreTarget({ [WALLET_KEY]: JSON.stringify({ kind: "solana", id: "solflare" }) }), { kind: "solana", id: "solflare" });
});

test("restoreTarget: legacy two-key storage with ONE wallet migrates; with BOTH restores nothing (never guess the identity)", () => {
  assert.deepEqual(restoreTarget({ [LEGACY_WALLETS_KEY]: JSON.stringify({ evm: "io.metamask" }) }), { kind: "evm", id: "io.metamask" });
  assert.equal(restoreTarget({ [LEGACY_WALLETS_KEY]: JSON.stringify({ evm: "io.metamask", solana: "phantom" }) }), null);
});

test("restoreTarget: garbage or empty storage restores nothing", () => {
  assert.equal(restoreTarget({}), null);
  assert.equal(restoreTarget({ [WALLET_KEY]: "{not json" }), null);
  assert.equal(restoreTarget({ [WALLET_KEY]: JSON.stringify({ kind: "tron", id: "x" }) }), null);
});
