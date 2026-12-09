// solErrors.test.mjs — the plain sentences for Solana-lane failures, and the program ids they are keyed on.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import yaml from "js-yaml";
import {
  customErrorText, solanaErrorText, failedProgramFromLogs, registerChainPrograms, SYSTEM_PROGRAM, TOKEN_PROGRAM,
  NOT_ENOUGH_SOL, NOT_ENOUGH_TOKEN, REFUSED,
} from "./solErrors.mjs";

// Program ids come from the chain config, never from this module: a devnet-shaped chain (the repo's chains.yaml ids) ...
const DEX = "6uGAEN6UJgJUcDoUNHtGQoGwcSRSx4nEBtsYtfkhyaey";
const CLMM_PROGRAM = "cLMnFFfMWiY2112VJ57PjBmYRZkSBLxPnpd7DuzMS5i";
const ORDERS_PROGRAM = "ordWTztCBW7fpoq6eLHQBp2aeoB17CAbmAx6FjtfQ7C";
// ... and a chain that is not in chains.yaml (mainnet's dex program is a new id by design).
const MAIN_DEX = "5NHrWdxVg2jMqvX4pEoq7Zi1PQmFuN2n8tqkU9sY3oT1";
const MAIN_TIER = "9Zq2WmrYb7dAkC1sTfH4vLpE6xUjN3oQ8GyRhB5aD2cK";
const MAIN_CLMM = "8xKfQ3nVt6LcPdW1yMbRgH7sEjA9uZoT4iNqXv2YkB5C";
const MAIN_ORDERS = "7Ym4HnWq2dRsKc9TfBvL3xEoPjA6uZgN8iQtVh5XkC1D";
const RAW = /custom program error|0x[0-9a-f]+|Program [1-9A-HJ-NP-Za-km-z]{32,}|InstructionError|Error processing/i;

registerChainPrograms([
  { dex: { dexProgram: DEX, tiers: [{ program: DEX }] }, clmm: { program: CLMM_PROGRAM } },
]);

test("before a chain is registered, its dex and CLMM codes get the generic sentence (ids are not built in)", () => {
  assert.equal(customErrorText(MAIN_DEX, 16), REFUSED);
  assert.equal(customErrorText(MAIN_CLMM, 7), REFUSED);
});

test("a chain that is not in chains.yaml: its dex, tier and CLMM program ids map to the sentences once registered", () => {
  const yaml = fs.readFileSync(new URL("../chains.yaml", import.meta.url), "utf8");
  assert.ok(!yaml.includes(MAIN_DEX) && !yaml.includes(MAIN_TIER) && !yaml.includes(MAIN_CLMM), "these ids must stay outside chains.yaml");
  registerChainPrograms([{ dex: { dexProgram: MAIN_DEX, tiers: [{ program: MAIN_TIER }, {}] }, clmm: { program: MAIN_CLMM } }]);
  assert.match(customErrorText(MAIN_DEX, 0x10), /slippage/i);
  assert.match(customErrorText(MAIN_DEX, 0x31), /last liquidity/i);
  assert.match(customErrorText(MAIN_TIER, 0x10), /slippage/i);
  assert.match(customErrorText(MAIN_CLMM, 0x7), /already exists/i);
  // Through the log path the screens use:
  const sim = (id, hex) => solanaErrorText({ logs: [`Program ${id} invoke [1]`, `Program ${id} failed: custom program error: 0x${hex}`], message: "x" });
  assert.match(sim(MAIN_DEX, "10"), /slippage/i);
  assert.match(sim(MAIN_DEX, "31"), /last liquidity/i);
});

test("registering handles empty or partial chain lists", () => {
  registerChainPrograms(undefined);
  registerChainPrograms([{}, { dex: {} }, { dex: { tiers: [] } }]);
});

test("the repo's chains.yaml: every dex and clmm program id maps once those chains are registered", () => {
  const { chains } = yaml.load(fs.readFileSync(new URL("../chains.yaml", import.meta.url), "utf8"));
  registerChainPrograms(chains);
  let n = 0;
  for (const c of chains) {
    assert.match(customErrorText(c.dex.dexProgram, 16), /slippage/i); n++;
    for (const t of c.dex.tiers ?? []) if (t.program) assert.match(customErrorText(t.program, 16), /slippage/i);
    if (c.clmm?.program) assert.match(customErrorText(c.clmm.program, 7), /already exists/i);
    if (c.orders?.program) assert.match(customErrorText(c.orders.program, 6), /belongs to another wallet/i);
  }
  assert.ok(n > 0);
});

test("the orders program is not built in: its codes get sentences once a chain entry names it", () => {
  assert.equal(customErrorText(MAIN_ORDERS, 6), REFUSED);
  registerChainPrograms([{ orders: { program: MAIN_ORDERS, dexProgram: MAIN_DEX } }]);
  assert.match(customErrorText(MAIN_ORDERS, 6), /belongs to another wallet/i);
  assert.match(customErrorText(MAIN_ORDERS, 7), /no longer open/i);
});

test("the three codes seen on screen", () => {
  // 0x18 on the dex program (create pool): IncorrectTokenProgramId; 0x7 on the clmm program: AlreadyInitialized; 0x1 on the system program.
  assert.match(customErrorText(DEX, 0x18), /holds none/i);
  assert.match(customErrorText(CLMM_PROGRAM, 0x7), /already exists/i);
  assert.equal(customErrorText(SYSTEM_PROGRAM, 0x1), NOT_ENOUGH_SOL);
});

test("dex codes: slippage, pool exists, floor, create refusals", () => {
  assert.match(customErrorText(DEX, 16), /slippage/i);
  assert.match(customErrorText(DEX, 0), /already exists/i);
  assert.match(customErrorText(DEX, 49), /last liquidity/i);
  assert.match(customErrorText(DEX, 50), /pool's order/i);
  assert.match(customErrorText(DEX, 51), /creation fee changed/i);
  assert.match(customErrorText(DEX, 38), /admin/i);
});

test("clmm 3 and 5 describe what the program raises them for: a swap with no liquidity, a trade past the loaded range", () => {
  assert.match(customErrorText(CLMM_PROGRAM, 3), /no liquidity at the current price/i);
  assert.match(customErrorText(CLMM_PROGRAM, 5), /larger than the pool can fill.*price just moved.*smaller amount/i);
});

test("token program: insufficient funds is a balance sentence, for both token programs", () => {
  assert.equal(customErrorText(TOKEN_PROGRAM, 1), NOT_ENOUGH_TOKEN);
  assert.equal(customErrorText("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", 1), NOT_ENOUGH_TOKEN);
});

test("an unknown program or code gets the short generic sentence, never the code", () => {
  assert.equal(customErrorText("Unknown1111111111111111111111111111111111", 5), REFUSED);
  assert.equal(customErrorText(DEX, 999), REFUSED);
});

test("every sentence is plain: no hex, no program id, no enum name", () => {
  for (const p of [DEX, CLMM_PROGRAM, ORDERS_PROGRAM, SYSTEM_PROGRAM, TOKEN_PROGRAM]) {
    for (let c = 0; c < 60; c++) {
      const t = customErrorText(p, c);
      assert.doesNotMatch(t, RAW, t);
      assert.doesNotMatch(t, /[A-Z][a-z]+[A-Z][a-z]+/, `no CamelCase enum name: ${t}`);
    }
  }
});

test("the innermost failing program wins (a swap that fails inside the token program is a balance problem)", () => {
  const logs = [
    `Program ${DEX} invoke [1]`, `Program ${TOKEN_PROGRAM} invoke [2]`, "Program log: Error: insufficient funds",
    `Program ${TOKEN_PROGRAM} failed: custom program error: 0x1`, `Program ${DEX} failed: custom program error: 0x1`,
  ];
  assert.deepEqual(failedProgramFromLogs(logs), { programId: TOKEN_PROGRAM, code: 1 });
  assert.equal(solanaErrorText({ logs, message: "Transaction simulation failed: x" }), NOT_ENOUGH_TOKEN);
});

test("raw lines become sentences", () => {
  const sim = (id, hex) => solanaErrorText({ logs: [`Program ${id} invoke [1]`, `Program ${id} failed: custom program error: 0x${hex}`], message: `Transaction simulation failed: Program ${id} failed: custom program error: 0x${hex}` });
  assert.match(sim(CLMM_PROGRAM, "7"), /already exists/i);
  assert.match(sim(DEX, "18"), /holds none/i);
  assert.equal(sim(SYSTEM_PROGRAM, "1"), NOT_ENOUGH_SOL);
});

test("clmm 0x7 names the position as well as the pool; dex 20 and the unsupported codes are plain", () => {
  assert.match(customErrorText(CLMM_PROGRAM, 7), /position/i);
  assert.match(customErrorText(DEX, 20), /too small for this pool/i);
  assert.equal(customErrorText(DEX, 8), REFUSED);
  assert.equal(customErrorText(DEX, 17), REFUSED);
  assert.equal(customErrorText(DEX, 18), REFUSED);
  assert.doesNotMatch(customErrorText(DEX, 47), /extension/i);
});

test("EVM-lane text is left alone (null), not reworded as a Solana error", () => {
  assert.equal(solanaErrorText({ message: "insufficient funds for transfer (code=INSUFFICIENT_FUNDS, version=6.13.5)" }), null);
  assert.equal(solanaErrorText({ message: 'could not coalesce error (error={ "message": "Transaction simulation failed: x" }, code=UNKNOWN_ERROR, version=6.13.5)' }), null);
});

test("message only (no logs): a named program is mapped; a bare code is the generic sentence", () => {
  assert.match(solanaErrorText({ message: `Transaction simulation failed: Program ${CLMM_PROGRAM} failed: custom program error: 0x7` }), /already exists/i);
  assert.equal(solanaErrorText({ message: "Transaction simulation failed: Error processing Instruction 2: custom program error: 0x1" }), REFUSED);
  assert.equal(solanaErrorText({ message: 'transaction failed: {"InstructionError":[2,{"Custom":1}]}' }), REFUSED);
});

test("balance refusals: insufficient lamports, rent, fee, no account, the wallet's own words", () => {
  assert.equal(solanaErrorText({ logs: ["Transfer: insufficient lamports 5, need 2039280"], message: "x" }), NOT_ENOUGH_SOL);
  assert.match(solanaErrorText({ err: { InsufficientFundsForRent: { account_index: 1 } }, message: "x" }), /open the new accounts/);
  assert.match(solanaErrorText({ err: "InsufficientFundsForFee", message: "x" }), /network fee/);
  assert.match(solanaErrorText({ err: "AccountNotFound", message: "x" }), /no SOL/);
  assert.match(solanaErrorText({ message: "Attempt to debit an account but found no record of a prior credit." }), /no SOL/);
  assert.equal(solanaErrorText({ message: "Insufficient funds for transaction" }), NOT_ENOUGH_SOL);
  assert.equal(solanaErrorText({ message: "Not enough SOL" }), NOT_ENOUGH_SOL);
});

test("not a Solana failure: the EVM lane's text and unrelated errors are left alone", () => {
  assert.equal(solanaErrorText({ message: "could not coalesce error (error={ \"message\": \"insufficient funds for gas * price + value\" })" }), null);
  assert.equal(solanaErrorText({ message: "insufficient funds for gas * price + value" }), null);
  assert.equal(solanaErrorText({ message: "execution reverted: Slippage" }), null);
  assert.equal(solanaErrorText({ message: "mollusk error: Failure(Custom(1))" }), null);
  assert.equal(solanaErrorText({}), null);
});
