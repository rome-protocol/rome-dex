import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { dump, load } from "js-yaml";
import { DEFAULT_INTERVAL_MS, KeeperConfigError, keyFromJson, loadConfig } from "./config.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const CHAINS_FILE = path.join(here, "..", "chains.yaml");

// A real Solana keypair file: 32-byte seed then the 32-byte public half.
function keypairJson() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const seed = privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32);
  const pub = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  return JSON.stringify([...seed, ...pub]);
}
const dir = mkdtempSync(path.join(tmpdir(), "keeper-test-"));
const keyFile = path.join(dir, "keeper.json");
writeFileSync(keyFile, keypairJson(), { mode: 0o600 });
const USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU", WSOL = "So11111111111111111111111111111111111111112"; // the mints of Hadrian's pools in chains.yaml
const env = { CHAINS_FILE, KEEPER_CHAIN_ID: "200010", SOLANA_RPC: "https://rpc.example/", SOLANA_RPC_PAID: "https://paid.example/?api-key=abcd1234", KEEPER_KEY_FILE: keyFile };
env.KEEPER_MIN_FILL_OUT = `${USDC}=600000,${WSOL}=4000000`;
const fails = (e, re) => { try { loadConfig(e); } catch (x) { assert.ok(x instanceof KeeperConfigError, String(x)); assert.match(x.message, re); return x.message; } assert.fail("loadConfig did not throw"); };

test("a Hadrian tier pool resolves from chains.yaml, with its fee fractions", () => {
  const cfg = loadConfig(env);
  assert.equal(cfg.chainId, "200010");
  assert.equal(cfg.intervalMs, DEFAULT_INTERVAL_MS);
  const p = cfg.pools.get("5td2ALwhjWYo58ABkSWht9HzVSLKxppxcAMbUV64TiKt"); // Hadrian USDC/SOL 0.30%
  assert.ok(p, "the 0.30% tier is a pool");
  assert.equal(p.program, "6uGAEN6UJgJUcDoUNHtGQoGwcSRSx4nEBtsYtfkhyaey");
  assert.deepEqual(p.fees, { tradeNum: 25n, tradeDen: 10000n, ownerNum: 5n, ownerDen: 10000n });
  assert.equal(p.mintB, "So11111111111111111111111111111111111111112");
  assert.ok(cfg.pools.size >= 3, "every tier of the chain");
  assert.equal(cfg.key.publicKey.toBase58().length > 30, true);
});

test("every missing setting is named and nothing starts", () => {
  for (const name of ["CHAINS_FILE", "KEEPER_CHAIN_ID", "SOLANA_RPC", "SOLANA_RPC_PAID", "KEEPER_KEY_FILE"]) {
    assert.match(fails({ ...env, [name]: undefined }, new RegExp(`${name} is not set`)), new RegExp(name));
  }
  fails({ ...env, KEEPER_INTERVAL_MS: "10" }, /KEEPER_INTERVAL_MS/);
  fails({ ...env, KEEPER_CHAIN_ID: "999" }, /not in the chains file/);
  fails({ ...env, CHAINS_FILE: path.join(dir, "nope.yaml") }, /cannot read the chains file/);
});

test("an unreadable key file is named, and the key never appears in any message", () => {
  const secret = "SECRET-KEY-BYTES-12345";
  const msg = fails({ ...env, KEEPER_KEY_FILE: path.join(dir, "missing.json") }, /cannot be read/);
  assert.ok(!msg.includes(secret));
  // A file with other content: the message says what is wrong, not what is inside.
  const bad = path.join(dir, "bad.json");
  writeFileSync(bad, `["${secret}"]`);
  assert.ok(!fails({ ...env, KEEPER_KEY_FILE: bad }, /64 numbers/).includes(secret));
  // A reader that throws with the file's text in its error: the config's own message replaces it.
  const leak = (p, enc) => { if (p === bad) throw new Error(`EACCES ${secret}`); return readFileSync(p, enc); };
  try { loadConfig({ ...env, KEEPER_KEY_FILE: bad }, leak); assert.fail("no throw"); } catch (e) { assert.ok(!e.message.includes(secret)); }
  // Seed and public half that disagree.
  const arr = JSON.parse(readFileSync(keyFile, "utf8")); arr[40] = (arr[40] + 1) % 256;
  assert.throws(() => keyFromJson(JSON.stringify(arr)), /does not match/);
  assert.throws(() => keyFromJson("[1,2,3]"), /64 numbers/);
});

const chainsYaml = load(readFileSync(CHAINS_FILE, "utf8"));
const chainsFileWith = (mutate) => {
  const doc = structuredClone(chainsYaml);
  mutate(doc.chains.find((c) => c.chainId === "200010"));
  const file = path.join(dir, `chains-${Math.random().toString(36).slice(2)}.yaml`);
  writeFileSync(file, dump(doc));
  return file;
};

test("the orders program and the dex it pins come from the chain's orders entry in the chains file", () => {
  const cfg = loadConfig(env);
  const orders = chainsYaml.chains.find((c) => c.chainId === "200010").orders;
  assert.ok(orders, "chains.yaml gives Hadrian an orders entry");
  assert.equal(cfg.ordersProgram, orders.program);
  assert.equal(cfg.dexProgram, orders.dexProgram);
  const mine = { program: "11111111111111111111111111111111", dexProgram: orders.dexProgram }; // the orders entry must name the chain's own dex (normalizeChains)
  const other = loadConfig({ ...env, CHAINS_FILE: chainsFileWith((c) => { c.orders = mine; }) });
  assert.deepEqual([other.ordersProgram, other.dexProgram], [mine.program, mine.dexProgram]);
});

test("a chain with no orders entry: the keeper refuses to start and says so", () => {
  fails({ ...env, CHAINS_FILE: chainsFileWith((c) => { delete c.orders; }) }, /chain 200010 has no orders/);
  fails({ ...env, CHAINS_FILE: chainsFileWith((c) => { c.orders = { program: "not a key", dexProgram: "6uGAEN6UJgJUcDoUNHtGQoGwcSRSx4nEBtsYtfkhyaey" }; }) }, /orders program is not a program id/);
});

test("every orders entry's dex is the one the orders program pins (read from orders/src/lib.rs, so the two cannot drift)", () => {
  const lib = readFileSync(path.join(here, "..", "..", "orders", "src", "lib.rs"), "utf8");
  const m = lib.match(/DEX_PROGRAM_ID[^=]*=\s*solana_program::pubkey!\("([1-9A-HJ-NP-Za-km-z]{32,44})"\)/);
  assert.ok(m, "orders/src/lib.rs has a DEX_PROGRAM_ID");
  const entries = chainsYaml.chains.filter((c) => c.orders);
  assert.ok(entries.length > 0);
  for (const c of entries) assert.equal(c.orders.dexProgram, m[1], `chain ${c.chainId}`);
});

test("KEEPER_MIN_FILL_OUT sets a dust minimum per output mint, raw units", () => {
  const a = WSOL, b = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
  assert.deepEqual([...loadConfig(env).minFillOut], [[USDC, 600_000n], [WSOL, 4_000_000n]]);
  assert.deepEqual([...loadConfig({ ...env, KEEPER_MIN_FILL_OUT: ` ${USDC}=7 , ${WSOL}=5 ` }).minFillOut], [[USDC, 7n], [WSOL, 5n]]);
  for (const bad of ["x", `${a}=`, `${a}=1.5`, `${a}=-1`, `nope=5`, `${a}=5,${a}=6`, `${b}=`]) fails({ ...env, KEEPER_MIN_FILL_OUT: bad }, /KEEPER_MIN_FILL_OUT/);
});

test("a mint of the chain's pools without a minimum: the keeper refuses to start and names the mint (the cap is never off by omission)", () => {
  const cases = [[undefined, USDC], ["", USDC], [`${USDC}=600000`, WSOL], [`${WSOL}=4000000`, USDC], [`${USDC}=0,${WSOL}=4000000`, USDC]];
  for (const [text, missing] of cases) fails({ ...env, KEEPER_MIN_FILL_OUT: text }, new RegExp(`KEEPER_MIN_FILL_OUT has no minimum for ${missing}`));
  const unused = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
  assert.equal(loadConfig({ ...env, KEEPER_MIN_FILL_OUT: `${USDC}=1,${WSOL}=1,${unused}=1` }).minFillOut.size, 3, "a minimum for a mint no pool uses is harmless");
});
