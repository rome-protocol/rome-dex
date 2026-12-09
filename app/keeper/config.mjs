// config.mjs: what the order keeper runs on: the settings, the chain's pools and the key.
// Pools and the orders program ids come from the chains file the site serves (every dex tier and the orders entry of KEEPER_CHAIN_ID), never from JSON files or literals.
// A missing setting or an unreadable key ends the process with a plain message; the key itself is never printed.
import { createPrivateKey, createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import { load } from "js-yaml";
import { getChainConfig, normalizeChains } from "../lib/chains/core.mjs";

export const DEFAULT_INTERVAL_MS = 15_000;

export class KeeperConfigError extends Error {}

const need = (env, name) => {
  const v = env[name];
  if (typeof v !== "string" || v.trim() === "") throw new KeeperConfigError(`${name} is not set`);
  return v.trim();
};

/**
 * KEEPER_MIN_FILL_OUT: `mint=raw,mint=raw`, the least a fill must pay out (raw units of that output token) for the keeper to send it.
 * loadConfig refuses to start when a mint of the chain's pools has no entry.
 * @param {string | undefined} text
 * @returns {Map<string, bigint>}
 */
export function parseMinFillOut(text) {
  const out = new Map();
  for (const part of (text ?? "").split(",").map((x) => x.trim()).filter(Boolean)) {
    const [mint, raw, ...rest] = part.split("=").map((x) => x.trim());
    let valid = rest.length === 0 && /^\d+$/.test(raw ?? "") && !out.has(mint);
    try { new PublicKey(mint); } catch { valid = false; }
    if (!valid) throw new KeeperConfigError("KEEPER_MIN_FILL_OUT must be mint=amount pairs (whole raw units), comma separated, one per mint");
    out.set(mint, BigInt(raw));
  }
  return out;
}

/**
 * Every dex tier of the chain, by swapState, with its fee fractions as BigInt (the curve mirror wants them).
 * @param {any} chain a normalized chain entry
 * @returns {Map<string, any>}
 */
export function poolsOfChain(chain) {
  const pools = new Map();
  for (const t of chain.dex?.tiers ?? []) {
    for (const k of ["swapState", "vaultA", "vaultB", "mintA", "mintB", "poolMint", "authority", "feeTradeNum", "feeTradeDen", "feeOwnerNum", "feeOwnerDen"]) {
      if (t[k] === undefined || t[k] === null || t[k] === "") throw new KeeperConfigError(`the chains file's tier ${t.swapState ?? t.poolId ?? "?"} has no ${k}`);
    }
    pools.set(t.swapState, {
      swapState: t.swapState,
      program: t.program ?? chain.dex.dexProgram,
      authority: t.authority,
      vaultA: t.vaultA,
      vaultB: t.vaultB,
      mintA: t.mintA,
      mintB: t.mintB,
      poolMint: t.poolMint,
      label: `${t.pairName ?? t.pairId ?? "pool"} ${t.tier ?? ""}`.trim(),
      fees: { tradeNum: BigInt(t.feeTradeNum), tradeDen: BigInt(t.feeTradeDen), ownerNum: BigInt(t.feeOwnerNum), ownerDen: BigInt(t.feeOwnerDen) },
    });
  }
  return pools;
}

// PKCS8 prefix of an Ed25519 private key: the 32-byte seed follows it.
const PKCS8_ED25519 = Buffer.from("302e020100300506032b657004220420", "hex");

/**
 * A Solana keypair file (a JSON array of 64 numbers) as a signer. The seed and public half must agree.
 * Errors never carry the file's contents.
 * @param {string} text the file's text
 */
export function keyFromJson(text) {
  let arr;
  try { arr = JSON.parse(text); } catch { throw new KeeperConfigError("the keeper key file is not a JSON array of 64 numbers"); }
  if (!Array.isArray(arr) || arr.length !== 64 || !arr.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) throw new KeeperConfigError("the keeper key file is not a JSON array of 64 numbers");
  const bytes = Uint8Array.from(arr);
  const privateKey = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, bytes.subarray(0, 32)]), format: "der", type: "pkcs8" });
  const derived = createPublicKey(privateKey).export({ format: "der", type: "spki" }).subarray(-32);
  if (!Buffer.from(derived).equals(Buffer.from(bytes.subarray(32)))) throw new KeeperConfigError("the keeper key file's public half does not match its seed");
  return { publicKey: new PublicKey(bytes.subarray(32)), privateKey };
}

/**
 * @param {Record<string, string | undefined>} env
 * @param {(path: string, enc: "utf8") => string} [readFile] tests pass a fake
 */
export function loadConfig(env = process.env, readFile = readFileSync) {
  const chainsFile = need(env, "CHAINS_FILE");
  const chainId = need(env, "KEEPER_CHAIN_ID");
  const solanaRpc = need(env, "SOLANA_RPC"); // the in-house node: the first tier for point reads and sends
  need(env, "SOLANA_RPC_PAID"); // Helius: the first hosted tier; scans go only to the hosted endpoints, never to the in-house node
  const keyFile = need(env, "KEEPER_KEY_FILE");
  const intervalMs = env.KEEPER_INTERVAL_MS === undefined || env.KEEPER_INTERVAL_MS === "" ? DEFAULT_INTERVAL_MS : Number(env.KEEPER_INTERVAL_MS);
  if (!Number.isInteger(intervalMs) || intervalMs < 1_000) throw new KeeperConfigError("KEEPER_INTERVAL_MS must be a whole number of milliseconds, 1000 or more");

  const minFillOut = parseMinFillOut(env.KEEPER_MIN_FILL_OUT);

  let chains;
  try { chains = normalizeChains(load(readFile(chainsFile, "utf8"))); } catch (e) { throw new KeeperConfigError(`cannot read the chains file ${chainsFile}: ${e instanceof Error ? e.message : "unreadable"}`); }
  const chain = getChainConfig(chains, chainId);
  if (!chain) throw new KeeperConfigError(`KEEPER_CHAIN_ID ${chainId} is not in the chains file`);
  if (chain.status === "preparing") throw new KeeperConfigError(`chain ${chainId} is still preparing; the site does not serve it`);
  // The orders program and the dex its build pins (orders/src/lib.rs DEX_PROGRAM_ID) are the chain's own entry: without one the keeper has nothing to run.
  if (!chain.orders) throw new KeeperConfigError(`chain ${chainId} has no orders entry in the chains file`);
  const { program: ordersProgram, dexProgram } = chain.orders;
  try { new PublicKey(ordersProgram); } catch { throw new KeeperConfigError(`chain ${chainId}: the orders program is not a program id`); }
  try { new PublicKey(dexProgram); } catch { throw new KeeperConfigError(`chain ${chainId}: the orders dexProgram is not a program id`); }
  const pools = poolsOfChain(chain);
  if (pools.size === 0) throw new KeeperConfigError(`chain ${chainId} has no dex pools in the chains file`);
  for (const mint of new Set([...pools.values()].flatMap((p) => [p.mintA, p.mintB]))) {
    if (!(minFillOut.get(mint) > 0n)) throw new KeeperConfigError(`KEEPER_MIN_FILL_OUT has no minimum for ${mint}, a mint of chain ${chainId}'s pools`);
  }

  let keyText;
  try { keyText = readFile(keyFile, "utf8"); } catch { throw new KeeperConfigError(`the keeper key file ${keyFile} cannot be read`); }
  return { chain, chainId, pools, solanaRpc, intervalMs, ordersProgram, dexProgram, minFillOut, key: keyFromJson(keyText) };
}
