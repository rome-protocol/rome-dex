import test from "node:test";
import assert from "node:assert/strict";
import {
  parseTokenBalance, parseAccountData, readErrorText, RpcReadError, AccountMissingError,
  isRpcReadError, isAccountMissing,
} from "./rpcRead.mjs";

test("balance: a real amount", () => {
  assert.deepEqual(parseTokenBalance(true, { result: { value: { amount: "12345" } } }), { ok: true, amount: 12345n });
  assert.deepEqual(parseTokenBalance(true, { result: { value: { amount: "0" } } }), { ok: true, amount: 0n });
});

test("balance: a token account that does not exist is a real zero", () => {
  assert.deepEqual(parseTokenBalance(true, { error: { message: "Invalid param: could not find account" } }), { ok: true, amount: 0n });
});

test("balance: an RPC error, a bad status, or a malformed answer is a FAILED read, not zero", () => {
  assert.deepEqual(parseTokenBalance(true, { error: { message: "Node is behind by 500 slots" } }), { ok: false });
  assert.deepEqual(parseTokenBalance(false, null), { ok: false });
  assert.deepEqual(parseTokenBalance(false, { result: { value: { amount: "5" } } }), { ok: false });
  assert.deepEqual(parseTokenBalance(true, {}), { ok: false });
  assert.deepEqual(parseTokenBalance(true, { result: { value: { amount: "abc" } } }), { ok: false });
});

test("account: found, missing and error are three different answers", () => {
  const b64 = Buffer.from([1, 2, 3]).toString("base64");
  const found = parseAccountData(true, { result: { value: { data: [b64, "base64"] } } });
  assert.equal(found.kind, "found");
  assert.deepEqual([...found.data], [1, 2, 3]);
  assert.deepEqual(parseAccountData(true, { result: { value: null } }), { kind: "missing" });
  assert.deepEqual(parseAccountData(true, { error: { message: "boom" } }), { kind: "error" });
  assert.deepEqual(parseAccountData(false, null), { kind: "error" });
  assert.deepEqual(parseAccountData(true, {}), { kind: "error" });
});

test("screen text tells a missing account from a failed read", () => {
  assert.equal(readErrorText(new AccountMissingError("This pool"), "This pool"), "This pool does not exist on this chain.");
  const failed = readErrorText(new RpcReadError(""), "This pool");
  assert.ok(/could not be read/.test(failed));
  assert.ok(!/does not exist/.test(failed));
  // Any other error (a bad account layout, a bad stored key) is neither of the two.
  const other = readErrorText(new Error("bad layout"), "This pool");
  assert.ok(!/network problem/.test(other) && !/does not exist/.test(other));
  assert.ok(isRpcReadError(new RpcReadError("")) && !isAccountMissing(new RpcReadError("")));
});
