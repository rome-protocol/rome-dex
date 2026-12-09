// Unit tests for lib/txerror.toTxStatus — the cancel-aware, safe error mapper
// every wallet-action catch block uses (swap / liquidity / farms). Pure logic,
// no browser needed. Runs in the Playwright suite (transpiles TS).

import { test, expect } from "./fixtures";
import { makeError } from "ethers";
import { toTxStatus } from "../lib/txerror";
import { StillConfirmingError } from "../lib/txWait.mjs";
import { GasEstimateError } from "../lib/gasEstimate.mjs";
import { RpcReadError } from "../lib/rpcRead.mjs";

test.describe("toTxStatus — wallet left on another network", () => {
  test("a wallet that added the network but stayed on its old one is told to switch, not that it cancelled", () => {
    const r = toTxStatus(Object.assign(new Error("Your wallet is still on another network. Switch it to Rome Hadrian and try again."), { code: "WRONG_NETWORK" }));
    expect(r.cancelled).toBe(false);
    expect(r.message).toContain("Switch it to Rome Hadrian");
    expect(r.message).not.toMatch(/cancel/i);
  });
});

test.describe("toTxStatus — cancel detection", () => {
  test("MetaMask EIP-1193 user rejection (code 4001) → cancelled", () => {
    const r = toTxStatus({ code: 4001, message: "MetaMask Tx Signature: User denied transaction signature." });
    expect(r.cancelled).toBe(true);
    expect(r.message).toMatch(/cancelled/i);
    expect(r.message).not.toMatch(/\{|error|0x/i); // no raw blob leaks
  });

  test("ethers v6 ACTION_REJECTED → cancelled", () => {
    const r = toTxStatus({ code: "ACTION_REJECTED", shortMessage: "user rejected action" });
    expect(r.cancelled).toBe(true);
  });

  test("Phantom 'User rejected the request' → cancelled", () => {
    const r = toTxStatus(new Error("User rejected the request."));
    expect(r.cancelled).toBe(true);
  });

  test("plain-string rejection message → cancelled", () => {
    const r = toTxStatus("Error: user rejected the transaction");
    expect(r.cancelled).toBe(true);
  });
});

test.describe("toTxStatus — friendly, non-cancel errors", () => {
  test("on-chain mollusk failure is humanized, not cancelled", () => {
    const r = toTxStatus(new Error("mollusk error: Failure(InvalidAccountData) [program 6uGAEN…]"));
    expect(r.cancelled).toBe(false);
    expect(r.message).toMatch(/account isn't set up yet/i);
  });

  test("slippage failure is humanized", () => {
    const r = toTxStatus(new Error("mollusk error: Failure(ExceededSlippage)"));
    expect(r.cancelled).toBe(false);
    expect(r.message).toMatch(/slippage/i);
  });

  test("GUIDE: pre-flight guidance surfaces verbatim, never as a revert", () => {
    const r = toTxStatus(new Error("GUIDE: Staking needs a one-time account setup that isn't possible from the EVM lane yet. Connect a Solana wallet once and stake any amount."));
    expect(r.cancelled).toBe(false);
    expect(r.message).toMatch(/^Staking needs a one-time account setup/);
    expect(r.message).toMatch(/Connect a Solana wallet/);
    expect(r.message).not.toMatch(/GUIDE:|Reverted/);
  });

  test("unimplemented precompile method → lane guidance (the live create-pool break)", () => {
    const r = toTxStatus(new Error("execution reverted: the feature is unimplemented: method is not supported by HelperProgram 0x8b0caf87 "));
    expect(r.cancelled).toBe(false);
    expect(r.message).toMatch(/isn't available from an EVM wallet yet/);
    expect(r.message).toMatch(/Solana wallet/);
    expect(r.message).not.toMatch(/0x8b0caf87/);
  });

  test("Failure(Custom(1)) → balance-first humanization (the live provide break)", () => {
    const r = toTxStatus(new Error("RPC submit: execution reverted: SimulateTransactionError: mollusk error: Failure(Custom(1)) [program cLMnFFfMWiY2112VJ57PjBmYRZkSBLxPnpd7DuzMS5i]"));
    expect(r.cancelled).toBe(false);
    expect(r.message).toMatch(/not enough token balance/i);
  });

  test("execution-revert reason is extracted", () => {
    const r = toTxStatus(new Error('execution reverted: "LpBelowMinimum"'));
    expect(r.cancelled).toBe(false);
    expect(r.message).toMatch(/LpBelowMinimum/);
  });

  test("giant blob is trimmed to a short one-liner", () => {
    const r = toTxStatus(new Error("x".repeat(5000)));
    expect(r.cancelled).toBe(false);
    expect(r.message.length).toBeLessThanOrEqual(160);
  });

  // The error UI must NEVER render an empty box (standing rule: errors never
  // break the UI). An error with an empty/whitespace message still yields a
  // usable, non-empty status — the empty-string message isn't swallowed.
  test("empty-message Error → non-empty, useful status", () => {
    const r = toTxStatus(new Error(""));
    expect(r.cancelled).toBe(false);
    expect(r.message.trim().length).toBeGreaterThan(0);
  });

  test("object with empty message → non-empty status", () => {
    const r = toTxStatus({ message: "" });
    expect(r.cancelled).toBe(false);
    expect(r.message.trim().length).toBeGreaterThan(0);
  });

  test("whitespace-only message → non-empty status", () => {
    const r = toTxStatus(new Error("   "));
    expect(r.cancelled).toBe(false);
    expect(r.message.trim().length).toBeGreaterThan(0);
  });
});

test.describe("toTxStatus — honest send states", () => {
  test("a wait that timed out is 'still confirming' with the hash, never a failure", () => {
    const r = toTxStatus(new StillConfirmingError("0xabc"));
    expect(r.cancelled).toBe(false);
    expect(r.confirming).toEqual({ txHash: "0xabc" });
    expect(r.message).toMatch(/still confirming/i);
    expect(r.message).not.toMatch(/fail/i);
  });

  test("a setup step that timed out says the action itself was not sent", () => {
    const e = new StillConfirmingError("0xsetup", true);
    const r = toTxStatus(e);
    expect(r.confirming).toEqual({ txHash: "0xsetup" });
    expect(r.message).toMatch(/not sent yet/i);
  });

  test("an estimate failure never shows the RPC address or key", () => {
    const r = toTxStatus(new GasEstimateError("failed: https://paid.example/?api-key=SECRET123"));
    expect(r.message).not.toContain("SECRET123");
    expect(r.message).not.toContain("paid.example");
  });

  test("a send-time error that echoes an RPC address never shows it", () => {
    const r = toTxStatus(new Error("upstream failed: wss://paid.example/ws?api-key=SECRET123"));
    expect(r.message).not.toContain("SECRET123");
    expect(r.message).not.toContain("paid.example");
  });

  test("an estimate failure says nothing was sent", () => {
    const r = toTxStatus(new GasEstimateError("execution reverted: price moved"));
    expect(r.confirming).toBeUndefined();
    expect(r.message).toMatch(/^Nothing was sent/);
    expect(r.message).toMatch(/price moved/);
  });

  test("a failed read before any send says nothing was sent", () => {
    const r = toTxStatus(new RpcReadError("fetch failed https://paid.example/?api-key=SECRET123"));
    expect(r.confirming).toBeUndefined();
    expect(r.cancelled).toBe(false);
    expect(r.message).toMatch(/nothing was sent/);
    expect(r.message).not.toContain("SECRET123");
  });

  test("a transaction the network ran and rejected says it failed", () => {
    // Built the way ethers 6 builds it, detail block included.
    const e = makeError("transaction execution reverted", "CALL_EXCEPTION", {
      action: "sendTransaction", data: null, reason: null, invocation: null, revert: null,
      transaction: { to: "0x1", from: "0x2", data: "" }, receipt: { status: 0 },
    } as never);
    const r = toTxStatus(e);
    expect(r.confirming).toBeUndefined();
    expect(r.message).toBe("Failed on the network.");
  });
});

test.describe("toTxStatus: after account setup landed", () => {
  test("a cancelled swap prompt says the setup went through, not 'No changes made'", () => {
    const r = toTxStatus({ code: 4001, message: "User denied transaction signature." }, { setupLanded: 1 });
    expect(r.cancelled).toBe(true);
    expect(r.message).toMatch(/account setup went through/i);
    expect(r.message).toMatch(/no tokens were swapped/i);
    expect(r.message).not.toMatch(/No changes made|Nothing moved/);
  });

  test("a failed swap says the setup went through and no tokens were swapped", () => {
    const r = toTxStatus(new Error("execution reverted: price moved"), { setupLanded: 2 });
    expect(r.message).toMatch(/^Reverted: price moved/);
    expect(r.message).toMatch(/Your account setup went through; the swap itself did not, so no tokens were swapped\.$/);
  });

  test("an estimate failure after setup does not claim nothing was sent", () => {
    const r = toTxStatus(new GasEstimateError("execution reverted: pool is paused"), { setupLanded: 1 });
    expect(r.message).not.toMatch(/Nothing was sent/);
    expect(r.message).toMatch(/The swap was not sent/);
    expect(r.message).toMatch(/pool is paused/);
    expect(r.message).toMatch(/account setup went through/);
  });

  test("a still-confirming notice keeps its own text", () => {
    const r = toTxStatus(new StillConfirmingError("0xabc"), { setupLanded: 1 });
    expect(r.confirming).toEqual({ txHash: "0xabc" });
    expect(r.message).toMatch(/still confirming/i);
    expect(r.message).not.toMatch(/no tokens were swapped/);
  });

  test("the action noun reaches the texts (liquidity reuses toTxStatus in step 2)", () => {
    const failed = toTxStatus(new Error("execution reverted: slippage"), { setupLanded: 1, action: "deposit" });
    expect(failed.message).toMatch(/the deposit itself did not, so no tokens were deposited\.$/);
    expect(failed.message).not.toMatch(/swap/);
    const cancelled = toTxStatus({ code: 4001 }, { setupLanded: 1, action: "withdrawal" });
    expect(cancelled.message).toMatch(/the withdrawal was not sent, so no tokens were withdrawn/);
    expect(toTxStatus(new GasEstimateError("x"), { setupLanded: 1, action: "deposit" }).message).toMatch(/^The deposit was not sent/);
  });

  test("with no setup landed the messages are exactly what they were", () => {
    expect(toTxStatus({ code: 4001 }, { setupLanded: 0 }).message).toBe("Transaction cancelled. No changes made.");
    expect(toTxStatus(new GasEstimateError("x"), {}).message).toMatch(/^Nothing was sent/);
  });
});
