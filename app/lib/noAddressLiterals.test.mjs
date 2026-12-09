// Guard: our own per-network addresses (dex, CLMM, orders, farm programs, pools, mints, Rome EVM programs) come from each chain's
// config (chains.yaml), never from a literal in shipped code. Only the universal Solana constants below may be written out.
// Tests, e2e, fixtures, stubs and chains.yaml itself are not scanned.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { b58decode } from "./base58.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

// Same on every network: System, SPL Token, Token-2022, ATA, Compute Budget, Clock sysvar, wSOL, the signature precompiles, Token Metadata, Pyth receiver and push oracle.
const UNIVERSAL = new Set([
  "11111111111111111111111111111111",
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  "ComputeBudget111111111111111111111111111111",
  "SysvarC1ock11111111111111111111111111111111",
  "So11111111111111111111111111111111111111112",
  "Ed25519SigVerify111111111111111111111111111",
  "KeccakSecp256k11111111111111111111111111111",
  "Secp256r1SigVerify1111111111111111111111111",
  "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s",
  "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ",
  "pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT",
]);

const QUOTED = /(["'`])([1-9A-HJ-NP-Za-km-z]{32,44})\1/g;

/** The quoted 32-byte base58 strings in `text` that are not universal Solana constants. */
export function addressLiterals(text) {
  return [...text.matchAll(QUOTED)].map((m) => m[2]).filter((s) => b58decode(s)?.length === 32 && !UNIVERSAL.has(s));
}

// sdk/rome-dex.ts is the design-stage stub (its header says so): placeholders, not shipped code.
const STUBS = new Set(["sdk/rome-dex.ts"]);
const SKIP_DIR = new Set(["node_modules", ".next", "e2e", "fixtures", "test-results", "playwright-report"]);
const SCANNED = /\.(ts|tsx|mjs|js)$/;
const NOT_SHIPPED = /\.(test|spec)\.|stub|\.d\.ts$/i;

function* shippedFiles(dir) {
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) { if (!SKIP_DIR.has(e.name)) yield* shippedFiles(rel); }
    else if (SCANNED.test(e.name) && !NOT_SHIPPED.test(e.name) && !STUBS.has(rel)) yield rel;
  }
}

test("addressLiterals finds a quoted 32-byte address, in any quote style, and lets the universal constants and non-addresses through", () => {
  const devnetDex = "6uGAEN6UJgJUcDoUNHtGQoGwcSRSx4nEBtsYtfkhyaey";
  assert.deepEqual(addressLiterals(`const A = "${devnetDex}";`), [devnetDex]);
  assert.deepEqual(addressLiterals(`const A = '${devnetDex}'; const B = \`${devnetDex}\`;`), [devnetDex, devnetDex]);
  assert.deepEqual(addressLiterals('const T = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"; const W = "So11111111111111111111111111111111111111112";'), []);
  assert.deepEqual(addressLiterals('const s = "ThisIsJustALongEnglishSentenceWithNoSpaces"; const h = "0x654E2aD87df91ea61e3EAB054e56460A176A7eB5";'), []);
});

test("shipped code in app/ and sdk/ holds no address literal but the universal Solana constants", () => {
  const found = [];
  for (const dir of ["app", "sdk"]) {
    for (const file of shippedFiles(dir)) {
      for (const lit of addressLiterals(fs.readFileSync(path.join(root, file), "utf8"))) found.push(`${file}: ${lit}`);
    }
  }
  assert.deepEqual(found, [], "take these from the chain config (chains.yaml), or add a universal Solana constant to UNIVERSAL");
});
