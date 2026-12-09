// open CLMM pools: the pure checks the indexer and the site share. No chain call: states are built the way clmm/src/state.rs packs them.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { PublicKey } from "@solana/web3.js";
import { b58decode } from "./base58.mjs";
import { CLMM_POOL_LEN, CLMM_POOL_TIERS, clmmPoolFilters, clmmPoolAddress, clmmVaults, decodeClmmHeader, checkClmmPool, tierOf, initPoolPayer, onChainClmmPool } from "./clmmOpen.mjs";

import { CLMM, A, B, M0, M1, poolBytes } from "./fixtures/clmmPool.mjs";

test("the table is the program's: (500, 8), (3000, 64), (10000, 128), pinned to clmm/src/processor.rs", () => {
  assert.deepEqual(CLMM_POOL_TIERS, [{ feePips: 500, tickSpacing: 8 }, { feePips: 3000, tickSpacing: 64 }, { feePips: 10000, tickSpacing: 128 }]);
  const src = fs.readFileSync(new URL("../../clmm/src/processor.rs", import.meta.url), "utf8");
  const m = src.match(/const POOL_TIERS: &\[\(u32, u16\)\] = &\[(.*?)\];/s);
  const pairs = [...m[1].matchAll(/\((\d+),\s*(\d+)\)/g)].map((x) => ({ feePips: Number(x[1]), tickSpacing: Number(x[2]) }));
  assert.deepEqual(CLMM_POOL_TIERS, pairs);
});

test("the gPA filters: 378 bytes, first byte 1 (initialized)", () => {
  assert.equal(CLMM_POOL_LEN, 378);
  const f = clmmPoolFilters();
  assert.deepEqual(f[0], { dataSize: 378 });
  assert.equal(f[1].memcmp.offset, 0);
  assert.deepEqual([...b58decode(f[1].memcmp.bytes)], [1]);
});

test("the address is the PDA of [pool, mint_0, mint_1, fee_pips_le] and the vaults the pool's SPL ATAs", () => {
  const want = PublicKey.findProgramAddressSync([Buffer.from("pool"), new PublicKey(M0).toBuffer(), new PublicKey(M1).toBuffer(), Buffer.from([0xb8, 0x0b, 0, 0])], new PublicKey(CLMM))[0].toBase58();
  assert.equal(clmmPoolAddress(CLMM, M0, M1, 3000), want);
  const v = clmmVaults(want, M0, M1);
  assert.equal(v.vault0.length >= 32, true);
  assert.notEqual(v.vault0, v.vault1);
});

test("the header decodes mints, vaults, fee and spacing; a short account decodes to null", () => {
  const p = poolBytes();
  const h = decodeClmmHeader(p.data);
  assert.equal(h.mint0, M0); assert.equal(h.mint1, M1); assert.equal(h.feePips, 3000); assert.equal(h.tickSpacing, 64); assert.equal(h.isInitialized, true);
  assert.equal(decodeClmmHeader(new Uint8Array(10)), null);
});

test("tierOf: only a pair in the table has a tier", () => {
  assert.deepEqual(tierOf(3000, 64), { feePips: 3000, tickSpacing: 64 });
  assert.equal(tierOf(3000, 1), undefined);
  assert.equal(tierOf(1234, 64), undefined);
});

test("on-table pool: ok, stored with its mints, fee in bps, routable, no creator yet", () => {
  const p = poolBytes();
  const r = checkClmmPool({ address: p.address, program: CLMM, state: { data: p.data, owner: CLMM } });
  assert.deepEqual(r, { ok: true, why: null, mint_a: M0, mint_b: M1, fee_bps: 30, creator: null, routable: true });
});

test("each on-table tier is ok", () => {
  for (const { feePips, tickSpacing } of CLMM_POOL_TIERS) {
    const p = poolBytes({ feePips, spacing: tickSpacing });
    const r = checkClmmPool({ address: p.address, program: CLMM, state: { data: p.data, owner: CLMM } });
    assert.equal(r.ok, true); assert.equal(r.fee_bps, feePips / 100);
  }
});

test("off-table (fee, spacing) is refused with a reason and nothing it claims is stored (the pre-upgrade squat)", () => {
  const p = poolBytes({ feePips: 3000, spacing: 1 });
  const r = checkClmmPool({ address: p.address, program: CLMM, state: { data: p.data, owner: CLMM } });
  assert.equal(r.ok, false); assert.equal(r.routable, false);
  assert.match(r.why, /tier table/);
  assert.deepEqual([r.mint_a, r.mint_b, r.fee_bps, r.creator], [null, null, null, null]);
  const odd = poolBytes({ feePips: 7777, spacing: 64 });
  assert.equal(checkClmmPool({ address: odd.address, program: CLMM, state: { data: odd.data, owner: CLMM } }).ok, false);
});

test("wrong vaults are refused, even when the pool address is canonical", () => {
  const p = poolBytes({ vault0: A });
  const r = checkClmmPool({ address: p.address, program: CLMM, state: { data: p.data, owner: CLMM } });
  assert.equal(r.ok, false); assert.match(r.why, /vault/);
  const q = poolBytes({ vault1: M0 });
  assert.equal(checkClmmPool({ address: q.address, program: CLMM, state: { data: q.data, owner: CLMM } }).ok, false);
});

test("an address that is not the PDA, unsorted mints, not initialized, wrong owner, no account, short state: all refused", () => {
  const p = poolBytes();
  const wrong = checkClmmPool({ address: "11111111111111111111111111111112", program: CLMM, state: { data: p.data, owner: CLMM } });
  assert.equal(wrong.ok, false); assert.match(wrong.why, /canonical address/);
  assert.equal(checkClmmPool({ address: p.address, program: CLMM, state: { data: p.data, owner: "11111111111111111111111111111112" } }).ok, false);
  assert.equal(checkClmmPool({ address: p.address, program: CLMM, state: null }).ok, false);
  const un = poolBytes({ init: 0 });
  assert.equal(checkClmmPool({ address: un.address, program: CLMM, state: { data: un.data, owner: CLMM } }).ok, false);
  const sw = poolBytes({ mint0: M1, mint1: M0 });
  assert.equal(checkClmmPool({ address: sw.address, program: CLMM, state: { data: sw.data, owner: CLMM } }).ok, false);
  assert.equal(checkClmmPool({ address: p.address, program: CLMM, state: { data: p.data.slice(0, 100), owner: CLMM } }).ok, false);
});

const bs58enc = (bytes) => {
  const ALPHA = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n; for (const b of bytes) n = n * 256n + BigInt(b);
  let s = ""; while (n > 0n) { s = ALPHA[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b === 0) s = "1" + s; else break; }
  return s;
};

test("the creator is the payer account of the InitPool instruction (tag 0), not the fee payer: top-level and inside a CPI", () => {
  const PAYER = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
  const FEEPAYER = "Hr4aDDJAy6qSBSSUmCVSuRdZXzbHQq4GkQdW4RXSokRp";
  const data = bs58enc([0, 255, 184, 11, 0, 0]);
  const accounts = [A, M0, M1, A, B, PAYER, "11111111111111111111111111111111"];
  const ix = { programId: CLMM, accounts, data };
  const top = { transaction: { message: { accountKeys: [{ pubkey: FEEPAYER, signer: true }], instructions: [{ programId: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL" }, ix] } }, meta: { innerInstructions: [], err: null } };
  assert.equal(initPoolPayer(top, CLMM, A), PAYER);
  const inner = { transaction: { message: { accountKeys: [{ pubkey: FEEPAYER }], instructions: [{ programId: "RPTWwELXAY4KC9ZPHhaxp7Sq1hHtU3HNEgLbSegCcWf" }] } }, meta: { innerInstructions: [{ index: 0, instructions: [ix] }], err: null } };
  assert.equal(initPoolPayer(inner, CLMM, A), PAYER);
});

test("no InitPool instruction (a tick-array init, another program, a failed tx, nothing) gives null", () => {
  const A2 = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
  const other = { programId: CLMM, accounts: [A2, A2, A2, A2, A2, A2, A2], data: bs58enc([1, 0, 0, 0, 0, 0]) };
  const tx = { transaction: { message: { accountKeys: [], instructions: [other] } }, meta: { innerInstructions: [], err: null } };
  assert.equal(initPoolPayer(tx, CLMM, A2), null);
  assert.equal(initPoolPayer(null, CLMM, A2), null);
  const failed = { transaction: { message: { accountKeys: [], instructions: [{ programId: CLMM, accounts: [A2, A2, A2, A2, A2, B, A2], data: bs58enc([0]) }] } }, meta: { err: { InstructionError: [0, "x"] }, innerInstructions: [] } };
  assert.equal(initPoolPayer(failed, CLMM, A2), null);
});

test("an InitPool of another pool is not this pool's: only accounts[0] === pool counts", () => {
  const PAYER = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
  const ix = { programId: CLMM, accounts: [A, M0, M1, A, B, PAYER, "11111111111111111111111111111111"], data: bs58enc([0, 255, 184, 11, 0, 0]) };
  const tx = { transaction: { message: { accountKeys: [], instructions: [ix] } }, meta: { innerInstructions: [], err: null } };
  assert.equal(initPoolPayer(tx, CLMM, A), PAYER);
  assert.equal(initPoolPayer(tx, CLMM, B), null);
});

// The site's own read of a pool the book does not serve (hidden, off-table, not indexed yet): the account and the two mints, checked like the indexer checks, but a pool off the tier
// table is still found (Withdraw, Collect and Close are never blocked) and marked so.
const mintAcct = (decimals, owner = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA") => { const d = new Uint8Array(82); d[44] = decimals; return { data: d, owner }; };
const symbols = (m) => (m === M0 ? "AAA" : "BBB");

test("onChainClmmPool: a pool the program owns, at its canonical address, on-table: found as a concentrated MyPool with decimals and symbols", () => {
  const p = poolBytes();
  const out = onChainClmmPool({ address: p.address, program: CLMM, state: { data: p.data, owner: CLMM }, mintAccounts: [mintAcct(9), mintAcct(6)], symbolOf: symbols });
  assert.equal(out.status, "found");
  assert.equal(out.onTable, true);
  assert.deepEqual(out.pool, {
    kind: "clmm", pool: p.address, program: CLMM, mintA: M0, mintB: M1, symbolA: "AAA", symbolB: "BBB", decimalsA: 9, decimalsB: 6,
    vaultA: clmmVaults(p.address, M0, M1).vault0, vaultB: clmmVaults(p.address, M0, M1).vault1, feeBps: 30, tier: "0.30%", createdSig: "", createdAt: 0,
  });
});

test("onChainClmmPool: off the tier table is found and marked (never blocks a withdrawal); a forged address, vaults, owner or a non-SPL mint is none", () => {
  const off = poolBytes({ feePips: 500, spacing: 1 });
  const o = onChainClmmPool({ address: off.address, program: CLMM, state: { data: off.data, owner: CLMM }, mintAccounts: [mintAcct(9), mintAcct(6)], symbolOf: symbols });
  assert.equal(o.status, "found"); assert.equal(o.onTable, false);
  const good = poolBytes();
  const none = (over) => onChainClmmPool({ address: good.address, program: CLMM, state: { data: good.data, owner: CLMM }, mintAccounts: [mintAcct(9), mintAcct(6)], symbolOf: symbols, ...over }).status;
  assert.equal(none({ address: A }), "none");
  assert.equal(none({ state: { data: good.data, owner: A } }), "none");
  assert.equal(none({ state: null }), "none");
  assert.equal(none({ state: { data: poolBytes({ vault0: A }).data, owner: CLMM } }), "none");
  assert.equal(none({ mintAccounts: [mintAcct(9, A), mintAcct(6)] }), "none");
  assert.equal(none({ mintAccounts: [null, mintAcct(6)] }), "none");
});
