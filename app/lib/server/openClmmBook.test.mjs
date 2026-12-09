// open CLMM pools, the site's book: read from the database only. The query is a fake that answers the rows the SQL would.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createOpenClmmBook, openClmmRequest, clmmAddressList, CLMM_ADDRESSES_MAX, clmmRowStatus } from "./openClmmBook.mjs";
import { clmmVaults } from "../clmmOpen.mjs";
import { CLMM, M0, M1, poolBytes } from "../fixtures/clmmPool.mjs";

const cfg = {
  chainId: "200010", solanaCluster: "devnet", openPoolFloorUsd: 500,
  dex: { dexProgram: "6uGAEN6UJgJUcDoUNHtGQoGwcSRSx4nEBtsYtfkhyaey", tiers: [] },
  clmm: { program: CLMM, router: "R", pools: [{ pool: "CfgPool1111111111111111111111111111111111111", mint0: M0, mint1: M1, symbol0: "AAA", symbol1: "BBB", decimals0: 6, decimals1: 9 }] },
};
const pick = (o, k, d) => (k in o ? o[k] : d);
const tokenRow = (side, o) => ({ [`sym_${side}`]: pick(o, "symbol", null), [`name_${side}`]: pick(o, "name", null), [`dec_${side}`]: pick(o, "dec", 6), [`tp_${side}`]: pick(o, "tp", "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"), [`ver_${side}`]: pick(o, "verified", true), [`look_${side}`]: pick(o, "look", null) });
/** A row as the SQL answers it. */
function dbRow({ fee = 3000, status = "listed", hidden = false, tvl = 5000, reason = "both tokens verified", a = {}, b = {}, creator = "Creator1111111111111111111111111111111111111", total } = {}) {
  const p = poolBytes({ feePips: fee, spacing: fee === 500 ? 8 : fee === 10000 ? 128 : 64 });
  return {
    address: p.address, program: CLMM, mint_a: M0, mint_b: M1, fee_bps: fee / 100, creator, status, reason, hidden, tvl_usd: tvl, routable: true,
    ...tokenRow("a", { symbol: "AAA", name: "Aaa", ...a }), ...tokenRow("b", { symbol: "BBB", name: "Bbb", ...b }), ...(total != null ? { total } : {}),
  };
}
function fakeQuery({ listed = [], unlisted = [], fail = false } = {}) {
  const calls = [];
  const query = async (text, params) => {
    calls.push({ text, params });
    if (fail) throw new Error("db down");
    return { rows: /LIMIT \$4/.test(text) ? unlisted : listed };
  };
  return { query, calls };
}

test("a listed pool is a row: pool address, mints, vaults, fee, spacing, tokens, listing; the A/B names carry the same facts as 0/1", async () => {
  const row = dbRow();
  const { query, calls } = fakeQuery({ listed: [row] });
  const book = createOpenClmmBook({ query });
  await book.refresh(cfg);
  const [r] = book.listed(cfg);
  const v = clmmVaults(row.address, M0, M1);
  assert.equal(r.kind, "clmm"); assert.equal(r.source, "open"); assert.equal(r.listed, true);
  assert.equal(r.pool, row.address); assert.equal(r.swapState, row.address); assert.equal(r.program, CLMM);
  assert.equal(r.mintA, M0); assert.equal(r.mintB, M1); assert.equal(r.vaultA, v.vault0); assert.equal(r.vaultB, v.vault1);
  assert.equal(r.feePips, 3000); assert.equal(r.tickSpacing, 64); assert.equal(r.tier, "0.30%"); assert.equal(r.bps, 30);
  assert.equal(r.symbolA, "AAA"); assert.equal(r.decimalsA, 6); assert.equal(r.tokenA.verified, true);
  assert.equal(r.creator, "Creator1111111111111111111111111111111111111");
  assert.deepEqual(r.listing, { status: "listed", reason: "both tokens verified", tvlUsd: 5000, floorUsd: 500 });
  // the query is bound to the CLMM program and the chain's cluster, never the simple program
  assert.deepEqual(calls[0].params.slice(0, 3), ["200010", "devnet", CLMM]);
});

test("each tier's spacing follows its fee; a row with a fee off the table is dropped", async () => {
  const { query } = fakeQuery({ listed: [dbRow({ fee: 500 }), dbRow({ fee: 10000 }), { ...dbRow({ fee: 3000 }), fee_bps: 77 }] });
  const book = createOpenClmmBook({ query });
  await book.refresh(cfg);
  assert.deepEqual(book.listed(cfg).map((r) => [r.feePips, r.tickSpacing]), [[500, 8], [10000, 128]]);
});

test("hidden is never served, whatever the query returned; a configured pool is not an open pool", async () => {
  const cfgPool = { ...dbRow(), address: cfg.clmm.pools[0].pool };
  const { query } = fakeQuery({ listed: [dbRow({ hidden: true }), dbRow({ status: "hidden" }), cfgPool] });
  const book = createOpenClmmBook({ query });
  await book.refresh(cfg);
  assert.deepEqual(book.listed(cfg), []);
});

test("a database failure keeps the last list and never throws", async () => {
  let fail = false;
  const rows = [dbRow()];
  const book = createOpenClmmBook({ query: async () => { if (fail) throw new Error("db down"); return { rows }; }, ttlMs: 0, now: (() => { let t = 0; return () => (t += 1000); })() });
  await book.refresh(cfg);
  fail = true;
  await book.refresh(cfg);
  assert.equal(book.listed(cfg).length, 1);
});

test("a chain without a concentrated program reads nothing", async () => {
  const { query, calls } = fakeQuery({ listed: [dbRow()] });
  const book = createOpenClmmBook({ query });
  const noClmm = { ...cfg, clmm: undefined };
  await book.refresh(noClmm);
  assert.deepEqual(book.listed(noClmm), []);
  assert.deepEqual(await book.unlisted(noClmm, {}), { rows: [], total: 0 });
  assert.equal(calls.length, 0);
});

test("unlisted: a page at a time, with the total; the row says unlisted and carries the reason; no state is needed", async () => {
  const { query, calls } = fakeQuery({ unlisted: [dbRow({ status: "unlisted", reason: "priced value below the floor", tvl: 12, total: 3 })] });
  const book = createOpenClmmBook({ query });
  const page = await book.unlisted(cfg, { limit: 50, offset: 0 });
  assert.equal(page.total, 3);
  assert.equal(page.rows[0].listed, false);
  assert.equal(page.rows[0].listing.reason, "priced value below the floor");
  assert.deepEqual(calls[0].params, ["200010", "devnet", CLMM, 50, 0]);
});

test("a token that is not read yet leaves decimals null and the symbol is its short address, not a crash", async () => {
  const row = dbRow({ status: "unlisted", a: { symbol: null, name: null, dec: null, tp: null, verified: null } });
  const { query } = fakeQuery({ unlisted: [row] });
  const book = createOpenClmmBook({ query });
  const [r] = (await book.unlisted({ ...cfg, clmm: { ...cfg.clmm, pools: [] } }, {})).rows;
  assert.equal(r.decimalsA, null);
  assert.match(r.symbolA, /…/);
});

test("by creator and by address: unlisted and listed rows both, hidden never, one query each, kept for the ttl", async () => {
  const row = dbRow({ status: "unlisted" });
  const { query, calls } = fakeQuery({ listed: [row, dbRow({ hidden: true })] });
  const book = createOpenClmmBook({ query });
  const mine = await book.byCreator(cfg, "Creator1111111111111111111111111111111111111");
  assert.equal(mine.length, 1); assert.equal(mine[0].listed, false);
  await book.byCreator(cfg, "Creator1111111111111111111111111111111111111");
  assert.equal(calls.length, 1);
  const found = await book.byAddresses(cfg, [row.address]);
  assert.equal(found.length, 1);
  assert.deepEqual(calls[1].params, ["200010", "devnet", CLMM, [row.address]]);
  assert.deepEqual(await book.byAddresses(cfg, []), []);
});

test("the request: only with the switch on, open=1 lists the listed rows, all=1 pages, pool=/pools= look up addresses (at most 20), creator= asks one creator", () => {
  const p = (q) => new URLSearchParams(q);
  assert.deepEqual(openClmmRequest("off", p("open=1")), { include: false });
  assert.deepEqual(openClmmRequest("on", p("")), { include: false });
  assert.equal(openClmmRequest("on", p("open=1")).include, true);
  const all = openClmmRequest("on", p("all=1&limit=200&offset=400"));
  assert.deepEqual([all.all, all.limit, all.offset], [true, 200, 400]);
  assert.deepEqual(openClmmRequest("on", p(`pool=${"A".repeat(32)}`)).addresses, ["A".repeat(32)]);
  assert.deepEqual(openClmmRequest("team", p("creator=Creator1111111111111111111111111111111111111")).creator, "Creator1111111111111111111111111111111111111");
  assert.deepEqual(clmmAddressList(p("pools=" + ["a".repeat(32), "b".repeat(32), "not an address", "a".repeat(32)].join(","))), { addresses: ["a".repeat(32), "b".repeat(32)], tooMany: false });
  const many = Array.from({ length: 21 }, (_, i) => `${"c".repeat(31)}${"ABCDEFGHJKLMNPQRSTUVW"[i]}`).join(",");
  assert.deepEqual(clmmAddressList(p(`pools=${many}`)), { addresses: [], tooMany: true });
  assert.equal(openClmmRequest("on", p(`pools=${many}`)).tooMany, true);
  assert.equal(CLMM_ADDRESSES_MAX, 20);
});

test("row status helper: listed, unlisted, hidden", () => {
  assert.equal(clmmRowStatus({ listed: true }), "listed");
  assert.equal(clmmRowStatus({ listed: false }), "unlisted");
});
