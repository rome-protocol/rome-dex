// The Positions page finds a wallet's LP in open pools without scanning every pool: it reads the wallet's token accounts once and asks the server which of those
// mints are the LP mint of an open pool (/api/pools?open=1&lp=<mint>,<mint>...). The ask is bounded (20 mints), counted by the open-pools limiter, and answered from the database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createOpenBook, openRequest, openLpMints, LP_LOOKUP_MAX } from "./openBook.mjs";
import { lpRow } from "./poolsApi.mjs";
import { resolvePoolAddresses, TOKEN_PROGRAM } from "../poolPda.mjs";

const PROGRAM = "6uGAEN6UJgJUcDoUNHtGQoGwcSRSx4nEBtsYtfkhyaey";
const WSOL = "So11111111111111111111111111111111111111112";
const MINT_REG = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs";
const MINT_JUP = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const cfg = { chainId: "200010", solanaCluster: "devnet", dex: { dexProgram: PROGRAM, tiers: [] } };
const p = (s) => new URLSearchParams(s);
// 20 distinct base58 mints
const MINTS = Array.from({ length: 25 }, (_, i) => resolvePoolAddresses(PROGRAM, MINT_REG, MINT_JUP, 1 + i, TOKEN_PROGRAM, TOKEN_PROGRAM).lpMint);

test("openLpMints: valid base58 mints, each once, at most 20; more is too many", () => {
  assert.deepEqual(openLpMints(p(`lp=${MINTS[0]},${MINTS[1]},${MINTS[0]}`)), { mints: [MINTS[0], MINTS[1]], tooMany: false });
  assert.deepEqual(openLpMints(p("lp=")), { mints: [], tooMany: false });
  assert.deepEqual(openLpMints(p("")), { mints: [], tooMany: false });
  assert.deepEqual(openLpMints(p(`lp=${MINTS[0]},not-a-mint!,${MINTS[1]}`)), { mints: [MINTS[0], MINTS[1]], tooMany: false }); // what is no address is dropped
  assert.equal(openLpMints(p(`lp=${MINTS.slice(0, LP_LOOKUP_MAX).join(",")}`)).tooMany, false);
  assert.equal(openLpMints(p(`lp=${MINTS.slice(0, LP_LOOKUP_MAX).join(",")}`)).mints.length, 20);
  assert.equal(LP_LOOKUP_MAX, 20);
  const over = openLpMints(p(`lp=${MINTS.slice(0, 21).join(",")}`));
  assert.equal(over.tooMany, true);
  assert.deepEqual(over.mints, []);
});

test("openRequest: an lp lookup is an open-pools read (counted by the limiter); with the switch off it is ignored; without lp nothing changes", () => {
  assert.deepEqual(openRequest("off", p(`open=1&lp=${MINTS[0]}`)), { include: false, all: false, limit: 0, offset: 0 });
  assert.deepEqual(openRequest("on", p("open=1")), { include: true, all: false, limit: 50, offset: 0 }); // no lp key at all
  const r = openRequest("on", p(`open=1&lp=${MINTS[0]},${MINTS[1]}`));
  assert.equal(r.include, true);
  assert.deepEqual(r.lp, { mints: [MINTS[0], MINTS[1]], tooMany: false });
  assert.equal(openRequest("team", p(`lp=${MINTS[0]}`)).include, true); // lp alone asks for open pools too
  assert.equal(openRequest("on", p(`open=1&lp=${MINTS.slice(0, 21).join(",")}`)).lp.tooMany, true);
});

// A row as the SQL answers it (see openBook.test.mjs dbRow).
function dbRow(fee, status) {
  const r = resolvePoolAddresses(PROGRAM, MINT_REG, MINT_JUP, fee, TOKEN_PROGRAM, TOKEN_PROGRAM);
  return {
    address: r.pool, lp: r.lpMint, program: PROGRAM, mint_a: MINT_REG, mint_b: MINT_JUP, fee_bps: fee, creator: "Creator1111111111111111111111111111111111111", routable: true, status, reason: status === "listed" ? "ok" : "below the floor",
    hidden: false, tvl_usd: 5, sym_a: "REG", name_a: null, dec_a: 6, tp_a: TOKEN_PROGRAM, ver_a: true, look_a: null, sym_b: "JUP", name_b: null, dec_b: 6, tp_b: TOKEN_PROGRAM, ver_b: true, look_b: null,
  };
}

function fakeQuery(rows) {
  const calls = [];
  const query = async (text, params) => {
    calls.push({ text, params });
    if (/ANY\(/.test(text)) return { rows: rows.filter((r) => params[3].includes(r.address)) }; // the rows of the pools asked for
    return { rows: rows.map((r) => ({ address: r.address, program: r.program })) }; // every non-hidden pool address (the index)
  };
  return { query, calls };
}

test("byLp: the pools whose LP mint was asked for, listed or not, each row carrying the LP mint it was matched on", async () => {
  const rows = [dbRow(5, "listed"), dbRow(30, "unlisted"), dbRow(100, "unlisted")];
  const { query, calls } = fakeQuery(rows);
  const book = createOpenBook({ query });
  const out = await book.byLp(cfg, [rows[1].lp, rows[0].lp, MINTS[24]]);
  assert.deepEqual(out.map((r) => r.swapState).sort(), [rows[0].address, rows[1].address].sort());
  const one = out.find((r) => r.swapState === rows[1].address);
  assert.equal(one.poolMint, rows[1].lp);
  assert.equal(one.listing.status, "unlisted");
  assert.equal(out.find((r) => r.swapState === rows[0].address).listing.status, "listed");
  assert.equal(one.vaultA, resolvePoolAddresses(PROGRAM, MINT_REG, MINT_JUP, 30, TOKEN_PROGRAM, TOKEN_PROGRAM).vaultA);
  // the rows are asked for by address, only for the pools that matched (a bounded query), never every pool
  const rowsCall = calls.find((c) => /ANY\(/.test(c.text));
  assert.deepEqual([...rowsCall.params[3]].sort(), [rows[0].address, rows[1].address].sort());
});

test("byLp: nothing matched asks for no rows; a mint that is not an open pool's LP gives nothing", async () => {
  const { query, calls } = fakeQuery([dbRow(30, "unlisted")]);
  const book = createOpenBook({ query });
  assert.deepEqual(await book.byLp(cfg, [MINTS[24]]), []);
  assert.equal(calls.filter((c) => /ANY\(/.test(c.text)).length, 0);
  assert.deepEqual(await book.byLp(cfg, []), []);
});

test("byLp: the index of LP mints is kept for the ttl, so a burst of lookups is one read of the addresses", async () => {
  const rows = [dbRow(30, "unlisted")];
  const { query, calls } = fakeQuery(rows);
  const book = createOpenBook({ query });
  await book.byLp(cfg, [rows[0].lp]);
  await book.byLp(cfg, [rows[0].lp]);
  await book.byLp(cfg, [rows[0].lp]);
  assert.equal(calls.filter((c) => !/ANY\(/.test(c.text)).length, 1);
});

test("lpRow: an open pool's row for a lookup keeps whether it is listed; it has no numbers (the app reads the pool itself)", () => {
  const rows = [dbRow(30, "unlisted"), dbRow(5, "listed")];
  const t = (r, listed) => ({ pairId: "P", pairName: "REG / JUP", poolId: -1, tier: "0.30%", bps: r.fee_bps, program: PROGRAM, swapState: r.address, symbolA: "REG", symbolB: "JUP", decimalsA: 6, decimalsB: 9, mintA: MINT_REG, mintB: MINT_JUP, listed, poolMint: r.lp, tokenA: {}, tokenB: {}, listing: {} });
  const u = lpRow(t(rows[0], false)), l = lpRow(t(rows[1], true));
  assert.equal(u.listed, false);
  assert.equal(l.listed, true);
  assert.equal(l.source, "open");
  assert.equal(l.reserveA, null);
  assert.equal(l.poolMint, rows[1].lp);
});
