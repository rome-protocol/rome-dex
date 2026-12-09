// Shared by the indexer tests: the real Hadrian transactions in fixtures/ and the pool they belong to.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "js-yaml";
import { normalizeChains } from "../lib/chains/core.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

/** A real transaction saved from Hadrian with getTransaction (finalized, jsonParsed, version 1 allowed). */
export const fixture = (name) => JSON.parse(fs.readFileSync(path.join(here, "fixtures", `${name}.json`), "utf8"));

// The ids are read from app/chains.yaml (the chain config), the same file the fixtures' pools and programs come from.
const chains = normalizeChains(load(fs.readFileSync(path.join(here, "..", "chains.yaml"), "utf8")));
const hadrian = chains.find((c) => c.chainId === "200010");
const tier = (poolId) => hadrian.dex.tiers.find((t) => t.poolId === poolId);

export const PROGRAM = hadrian.dex.dexProgram;
export const ROME_EVM_HADRIAN = hadrian.romeEvmProgramId;
export const ROME_EVM_OTHER = chains.find((c) => c.chainId === "121214").romeEvmProgramId; // another Rome chain on the same devnet cluster
export const USDC = tier(30).mintA;
export const WSOL = "So11111111111111111111111111111111111111112";

/** Hadrian's USDC/SOL 0.30% pool (app/chains.yaml, poolId 30). */
export const POOL30 = {
  swapState: tier(30).swapState,
  vaultA: tier(30).vaultA,
  vaultB: tier(30).vaultB,
  poolMint: tier(30).poolMint,
  mintA: USDC,
  mintB: WSOL,
  symbolA: "USDC",
  symbolB: "SOL",
  decimalsA: 6,
  decimalsB: 9,
  program: PROGRAM,
  romeEvm: [ROME_EVM_HADRIAN, ROME_EVM_OTHER],
  orders: hadrian.orders?.program,
  evmRpc: "http://evm.invalid",
  feeds: {},
};
/** Hadrian's USDC/SOL 0.05% pool (poolId 5). */
export const POOL5 = {
  ...POOL30,
  swapState: tier(5).swapState,
  vaultA: tier(5).vaultA,
  vaultB: tier(5).vaultB,
  poolMint: tier(5).poolMint,
};
export const CHAIN = (pool) => ({ program: pool.program, romeEvm: pool.romeEvm, orders: pool.orders });

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** Bytes to base58, to build instruction data in tests. */
export function b58encode(bytes) {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = "";
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b === 0) out = "1" + out; else break; }
  return out;
}
