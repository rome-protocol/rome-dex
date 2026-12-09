// toTxStatus for Solana-lane failures: the screen gets a sentence, the raw text only reaches the console.
// Pure logic, no browser (Playwright transpiles the TS).
import { test, expect } from "./fixtures";
import { toTxStatus } from "../lib/txerror";
import { registerChainPrograms } from "../lib/solErrors.mjs";

const DEX = "6uGAEN6UJgJUcDoUNHtGQoGwcSRSx4nEBtsYtfkhyaey";
const CLMM = "cLMnFFfMWiY2112VJ57PjBmYRZkSBLxPnpd7DuzMS5i";
// A chain that is not the devnet one: the dex and CLMM ids come from the chain config, so any chain is covered.
const MAIN_DEX = "5NHrWdxVg2jMqvX4pEoq7Zi1PQmFuN2n8tqkU9sY3oT1";
const MAIN_CLMM = "8xKfQ3nVt6LcPdW1yMbRgH7sEjA9uZoT4iNqXv2YkB5C";
registerChainPrograms([
  { dex: { dexProgram: DEX, tiers: [] }, clmm: { program: CLMM } },
  { dex: { dexProgram: MAIN_DEX, tiers: [] }, clmm: { program: MAIN_CLMM } },
]);
const RAW = /custom program error|0x[0-9a-f]+|Transaction simulation failed|[1-9A-HJ-NP-Za-km-z]{32,}/i;

const simErr = (id: string, hex: string) => Object.assign(
  new Error(`Transaction simulation failed: Program ${id} failed: custom program error: 0x${hex}`),
  { simulation: { err: { InstructionError: [2, { Custom: parseInt(hex, 16) }] }, logs: [`Program ${id} invoke [1]`, `Program ${id} failed: custom program error: 0x${hex}`] } },
);

test.describe("toTxStatus — Solana program errors", () => {
  for (const [name, err, re] of [
    ["dex create: a seed account is missing (0x18)", simErr(DEX, "18"), /holds none of one of these tokens/],
    ["clmm 0x7: pool or position already exists", simErr(CLMM, "7"), /already exists.*position/],
    ["dex swap: slippage (0x10)", simErr(DEX, "10"), /slippage/],
    ["system program 0x1: not enough SOL", simErr("11111111111111111111111111111111", "1"), /enough SOL/],
  ] as const) {
    test(name, () => {
      const r = toTxStatus(err);
      expect(r.cancelled).toBe(false);
      expect(r.message).toMatch(re);
      expect(r.message).not.toMatch(RAW);
    });
  }

  test("a chain that is not in chains.yaml: its dex and CLMM program ids get the same sentences", () => {
    expect(toTxStatus(simErr(MAIN_DEX, "10")).message).toMatch(/slippage/);
    expect(toTxStatus(simErr(MAIN_DEX, "31")).message).toMatch(/last liquidity/);
    expect(toTxStatus(simErr(MAIN_CLMM, "7")).message).toMatch(/already exists/);
  });

  test("the wallet's own insufficient-funds refusal", () => {
    const r = toTxStatus(new Error("Insufficient funds for transaction"));
    expect(r.message).toMatch(/enough SOL/);
  });

  test("a failure after setup landed keeps the setup sentence and the plain text", () => {
    const r = toTxStatus(simErr(DEX, "10"), { setupLanded: 1 });
    expect(r.message).toMatch(/slippage/);
    expect(r.message).toMatch(/account setup went through/);
    expect(r.message).not.toMatch(RAW);
  });

  test("a landed failure read back as JSON has no program: generic sentence, no code", () => {
    const r = toTxStatus(new Error('transaction failed: {"InstructionError":[2,{"Custom":1}]}'));
    expect(r.message).toMatch(/network refused this step/);
    expect(r.message).not.toMatch(RAW);
  });

  test("the EVM lane's text is unchanged", () => {
    expect(toTxStatus(new Error("mollusk error: Failure(ExceededSlippage)")).message).toMatch(/slippage limit/i);
    expect(toTxStatus(new Error("execution reverted: Slippage")).message).toBe("Reverted: Slippage");
  });
});
