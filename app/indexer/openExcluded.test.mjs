// Open pools earn no Civitas points and are in no headline volume. Civitas reads the `actions` table; only the pools the chains file
// configures are followed into it (buildPools), and the open pool loops write open_* tables only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildPools } from "./pools.mjs";
import { createMemoryStore } from "./store.mjs";
import { openListedGroups } from "./openListing.mjs";
import { PROGRAM, USDC, WSOL } from "./helpers.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const CONFIGURED = "5td2ALwhjWYo58ABkSWht9HzVSLKxppxcAMbUV64TiKt";
const chain = {
  chainId: "200010", solanaCluster: "devnet", solanaRpc: "http://rpc.invalid",
  dex: { dexProgram: PROGRAM, tiers: [{ swapState: CONFIGURED, vaultA: "A", vaultB: "B", poolMint: "M", mintA: USDC, mintB: WSOL, symbols: { A: "USDC", B: "SOL" }, decimalsA: 6, decimalsB: 9, program: PROGRAM }] },
};

test("the pools followed into `actions` are the configured ones, whatever open pools are stored or listed", async () => {
  const store = createMemoryStore();
  await store.insertOpenPools([{ cluster: "devnet", address: "OPEN1", program: PROGRAM, mint_a: USDC, mint_b: WSOL, fee_bps: 100, creator: null, first_seen_slot: 1, ok: true, routable: true, why: null }]);
  await store.upsertOpenListing([{ chain_id: "200010", address: "OPEN1", tvl_usd: "9999999", listed: true, status: "listed", reason: "x", updated_at: 1 }]);
  assert.deepEqual(buildPools([chain]).map((p) => p.swapState), [CONFIGURED]);
  assert.equal(store.state.actions.size, 0); // the open pool loops never write an action
});

test("listing a pool adds its accounts to the pool accounts read (the site's data) and nothing to the actions feed", async () => {
  const store = createMemoryStore();
  await store.insertOpenPools([{ cluster: "devnet", address: "OPEN1", program: PROGRAM, mint_a: USDC, mint_b: WSOL, fee_bps: 100, creator: null, first_seen_slot: 1, ok: true, routable: true, why: null }]);
  await store.upsertOpenTokens([USDC, WSOL].map((mint) => ({ chain_id: "200010", mint, decimals: 6, token_program: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", symbol: "T", name: "T", source: "registry", verified: true, lookalike_of: null, checked_at: 1 })));
  await store.upsertOpenListing([{ chain_id: "200010", address: "OPEN1", tvl_usd: "5000", listed: true, status: "listed", reason: "x", updated_at: 1 }]);
  assert.equal((await openListedGroups({ chain, store })).length, 1);
  assert.deepEqual(buildPools([chain]).map((p) => p.swapState), [CONFIGURED]);
});

test("the migrations grant nothing on the open_* tables: Civitas's role cannot read them", () => {
  for (const f of readdirSync(path.join(here, "migrations")).filter((x) => /open/.test(x))) {
    assert.doesNotMatch(readFileSync(path.join(here, "migrations", f), "utf8").replace(/--.*$/gm, ""), /\bGRANT\b/i, f);
  }
});

test("only the open pool files and the store touch the open_* tables, and none of them writes to actions", () => {
  const writers = readdirSync(here).filter((f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs") && /\b(FROM|INTO|UPDATE|JOIN)\s+open_(pools|tokens|listing)/.test(readFileSync(path.join(here, f), "utf8")));
  assert.deepEqual(writers.sort(), ["store.mjs"]);
  assert.doesNotMatch(readFileSync(path.join(here, "openListing.mjs"), "utf8"), /insertActions|INSERT INTO actions/);
  assert.doesNotMatch(readFileSync(path.join(here, "openPools.mjs"), "utf8"), /insertActions|INSERT INTO actions/);
});
