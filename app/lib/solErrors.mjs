// solErrors.mjs — plain sentences for a failed Solana-lane transaction.
// The network's own text ("Program 6uGAEN… failed: custom program error: 0x18") means nothing to a person,
// so the screen shows a sentence and the raw text goes only to the console (txerror.ts logs it).
// The code tables mirror the Rust enums: program/src/error.rs (SwapError), clmm/src/error.rs (ClmmError),
// orders/src/error.rs (OrderError), SPL Token (TokenError) and the System program.
// Pure: no wallet or network code, so node can test it.

export const SYSTEM_PROGRAM = "11111111111111111111111111111111";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
// The dex, CLMM and orders program ids are not here: they differ per chain (mainnet's dex program is a new id by design), so
// registerChainPrograms() reads them from the chain config the app loads (lib/chains/store.tsx loadChains).

export const NOT_ENOUGH_SOL = "Your wallet doesn't have enough SOL for this and the network fee.";
export const NOT_ENOUGH_TOKEN = "Your wallet doesn't hold enough of one of these tokens.";
export const REFUSED = "The network refused this step. Refresh the page and try again.";
const REFRESH = "An account in this action isn't the one expected. Refresh the page and try again.";
const GROUND = "A required account isn't set up yet. Try again.";

// SwapError (program/src/error.rs), by discriminant.
const DEX = {
  0: "This pool already exists. Add liquidity to it instead.",
  1: REFRESH, 2: REFRESH, 3: REFRESH, 4: REFRESH, 5: REFRESH, 10: REFRESH, 11: REFRESH,
  6: "An amount is zero, or the account paying it is empty.",
  7: "The pool's token already has a supply, so it can't start a new pool.",
  8: REFUSED,
  9: REFRESH, 12: REFRESH,
  13: "The amount is too large or too small for the pool to calculate.",
  14: REFUSED,
  15: "Both sides of this action are the same token.",
  16: "The price moved past your slippage limit.",
  17: REFUSED,
  18: REFUSED,
  19: REFUSED,
  20: "That amount is too small for this pool.",
  21: "The fee can't be calculated for this amount.",
  22: "The amount is too large or too small for the pool to calculate.",
  23: "This fee tier isn't one this DEX offers.",
  24: "Your wallet holds none of one of these tokens, or this DEX doesn't support that token.",
  25: REFUSED, 26: REFUSED, 27: "This action isn't supported by this pool.", 28: REFUSED, 29: REFUSED,
  30: "This fee tier isn't one this DEX offers.",
  31: "That amount is more than the pool has available on that side.",
  32: REFUSED, 33: REFUSED, 34: REFUSED, 35: REFUSED, 36: REFUSED,
  37: "Pool creation isn't open on this chain yet.",
  38: "Pool creation is limited to the chain admin for now.",
  39: REFUSED, 40: REFUSED, 41: REFUSED, 42: REFUSED, 43: REFUSED,
  44: "A token account at this pool's address holds a different token, so this address can't be used.",
  45: "The account paying the starting amount holds a different token.",
  46: "A token account at this pool's address isn't the standard one, so this address can't be used.",
  47: "One of these tokens has a feature this DEX doesn't support.",
  48: "This fee tier isn't one this DEX offers.",
  49: "This would remove the pool's last liquidity. A small amount has to stay in the pool.",
  50: "The two tokens must be in the pool's order (lower address first).",
  51: "The pool creation fee changed. Check the fee and try again.",
};

// ClmmError (clmm/src/error.rs), by discriminant.
const CLMM = {
  0: "That price is outside the range this pool supports.",
  1: "That price is outside the range this pool supports.",
  2: "The amount is too large to calculate.",
  3: "This pool has no liquidity at the current price, so this trade can't go through.",
  4: "That price range isn't valid for this pool.",
  5: "This trade is larger than the pool can fill near the current price, or the price just moved. Refresh the page, or try a smaller amount.",
  6: REFUSED,
  7: "This already exists: the pool, or your position over this exact price range.",
  8: "This pool isn't set up yet.",
  9: REFRESH, 10: REFRESH, 11: REFRESH,
  12: "This position belongs to another wallet.",
  13: "The price moved past your slippage limit.",
  14: "The settings for this action aren't valid.",
};

// OrderError (orders/src/error.rs), by discriminant.
const ORDERS = {
  0: "This order already exists.",
  1: GROUND,
  2: REFRESH, 3: REFRESH, 4: REFRESH, 5: REFRESH,
  6: "This order belongs to another wallet.",
  7: "This order is no longer open.",
  8: "This order hasn't expired yet.",
  9: "The next part of this order isn't due yet.",
  10: "The execution fee is above the allowed limit.",
  11: "These order settings aren't valid.",
  12: "The result would be below the minimum you set.",
  13: "The amount is too large to calculate.",
  14: REFUSED,
};

// SPL Token (and Token-2022) TokenError.
const TOKEN = {
  0: "A token account would be left with too little SOL to stay open.",
  1: NOT_ENOUGH_TOKEN,
  2: REFRESH, 3: REFRESH, 4: REFRESH,
  9: GROUND,
  17: "A token account in this action is frozen, so it can't be used.",
};

// System program: 1 = ResultWithNegativeLamports (a transfer larger than the balance).
const SYSTEM = { 1: NOT_ENOUGH_SOL };

// Programs whose id is fixed on every chain.
const TABLES = new Map([
  [SYSTEM_PROGRAM, SYSTEM], [TOKEN_PROGRAM, TOKEN], [TOKEN_2022_PROGRAM, TOKEN],
]);

// Programs whose id comes from the chain config: the dex program (and each pool tier's program), the CLMM program and the orders program.
const CHAIN_TABLES = new Map();

/** Learn the dex, CLMM and orders program ids of these chains (the chain config the app loaded), so their codes get sentences. */
export function registerChainPrograms(chains) {
  for (const c of chains ?? []) {
    if (c?.dex?.dexProgram) CHAIN_TABLES.set(c.dex.dexProgram, DEX);
    for (const t of c?.dex?.tiers ?? []) if (t?.program) CHAIN_TABLES.set(t.program, DEX);
    if (c?.clmm?.program) CHAIN_TABLES.set(c.clmm.program, CLMM);
    if (c?.orders?.program) CHAIN_TABLES.set(c.orders.program, ORDERS);
  }
}

/** The sentence for a program's custom error code. Unknown program or code: a short generic sentence. */
export function customErrorText(programId, code) {
  return (CHAIN_TABLES.get(programId) ?? TABLES.get(programId))?.[code] ?? REFUSED;
}

// Plain network error names (the `err` of a simulation or a landed transaction, or inside a message).
const NAMED = [
  [/AccountNotFound|found no record of a prior credit/i, "Your wallet has no SOL on this network to pay the network fee."],
  [/InsufficientFundsForRent|insufficient funds for rent/i, "Your wallet doesn't have enough SOL to open the new accounts this needs."],
  [/InsufficientFundsForFee|insufficient funds for fee/i, "Your wallet doesn't have enough SOL for the network fee."],
  [/insufficient lamports/i, NOT_ENOUGH_SOL],
];

// A wallet's own balance refusal ("Insufficient funds", "Not enough SOL"). EVM-lane error text (ethers blobs, "gas",
// reverts) is not ours to reword: it is left to extractReason, so the message-only paths return null for it.
const EVM_LOOKING = /gas|ethers|coalesce|execution reverted|CALL_EXCEPTION|INSUFFICIENT_FUNDS|code=[A-Z_]+|version=6\./i;
const WALLET_SHORT = /insufficient funds|not enough sol|insufficient balance/i;

const FAILED_LINE = /^Program (\S+) failed: custom program error: 0x([0-9a-fA-F]+)/;

/** The first (innermost) failed program in simulation logs: { programId, code } or null. */
export function failedProgramFromLogs(logs) {
  for (const l of logs ?? []) {
    const m = String(l).match(FAILED_LINE);
    if (m) return { programId: m[1], code: parseInt(m[2], 16) };
  }
  return null;
}

function namedText(text) {
  for (const [re, out] of NAMED) if (re.test(text)) return out;
  return null;
}

/** Plain text for a Solana-lane failure, from whatever is at hand, or null when this is not one.
 *  `logs` and `err` come from a simulation (solTx attaches them to its error); `message` is the raw text. */
export function solanaErrorText({ logs, err, message } = {}) {
  const text = String(message ?? "");
  const lines = (logs ?? []).join("\n");
  // The innermost failing program wins: a swap that fails inside the token program is a token problem.
  const f = failedProgramFromLogs(logs);
  if (f) {
    // The system program fails with 0x1 for any transfer or account creation the balance can't cover.
    return customErrorText(f.programId, f.code);
  }
  const named = namedText(lines) ?? (typeof err === "string" ? namedText(err) : err && typeof err === "object" ? namedText(JSON.stringify(err)) : null);
  if (named) return named;
  // No logs (a send refused by the node, or a landed failure read back as JSON): the message is what is left.
  const m = text.match(/Program (\S+) failed: custom program error: 0x([0-9a-fA-F]+)/);
  if (m) return customErrorText(m[1], parseInt(m[2], 16));
  if (EVM_LOOKING.test(text)) return null;
  const nm = namedText(text);
  if (nm) return nm;
  // A bare custom code with no program named ("Error processing Instruction 2: custom program error: 0x1",
  // or {"InstructionError":[2,{"Custom":1}]}): which program it came from is not known, so no meaning is guessed.
  if (/custom program error: 0x[0-9a-f]+|"InstructionError"|Transaction simulation failed|Error processing Instruction/i.test(text)) return REFUSED;
  if (WALLET_SHORT.test(text)) return NOT_ENOUGH_SOL;
  return null;
}
