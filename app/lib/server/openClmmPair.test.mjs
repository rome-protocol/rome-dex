// A pair the chain configures only as a CONCENTRATED pool (Hadrian: SOL / mSOL) must not hide a SIMPLE open pool of the same pair, listed or not.
// Report: the simple mSOL/SOL pool made on Hadrian was in "Pools you created" but not under Show all. Show all holds only the UNLISTED pools; this pool meets
// the listing rule (both tokens configured, so verified; the SOL side's priced value is above the floor), so it is a row of the default list. These tests pin that neither
// the book nor the table drops it, in either state.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { createOpenBook } from "./openBook.mjs";
import { resolveChain } from "../chains/server.mjs";
import { resolvePoolAddresses, TOKEN_PROGRAM } from "../poolPda.mjs";
import { poolRow, unlistedRow } from "./poolsApi.mjs";
import { mergeUnlisted, tableSections } from "../openPoolsTable.mjs";
import { simpleEntry, clmmEntry, poolTotals } from "../poolsTable.mjs";

const cfg = resolveChain("200010");
const SOL = "So11111111111111111111111111111111111111112";
const MSOL = "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So";
const [A, B] = Buffer.compare(new PublicKey(SOL).toBuffer(), new PublicKey(MSOL).toBuffer()) < 0 ? [SOL, MSOL] : [MSOL, SOL];
const addr = resolvePoolAddresses(cfg.dex.dexProgram, A, B, 30, TOKEN_PROGRAM, TOKEN_PROGRAM);

function dbRow(status) {
  return {
    address: addr.pool, program: cfg.dex.dexProgram, mint_a: A, mint_b: B, fee_bps: 30, creator: "C".repeat(44), routable: true, status, reason: status === "listed" ? "ok" : "priced value below the floor",
    hidden: false, tvl_usd: 3288.5, sym_a: null, name_a: null, dec_a: 9, tp_a: TOKEN_PROGRAM, ver_a: true, look_a: null, sym_b: null, name_b: null, dec_b: 9, tp_b: TOKEN_PROGRAM, ver_b: true, look_b: null,
    state: Object.assign(new Uint8Array(308), { 0: 2, 1: 1 }), read_at: 1_000_000, total: 1,
  };
}

test("the chain configures SOL / mSOL only as a concentrated pool", () => {
  assert.ok((cfg.clmm?.pools ?? []).some((c) => [c.mint0, c.mint1].sort().join() === [SOL, MSOL].sort().join()));
  assert.ok(!(cfg.dex.tiers ?? []).some((t) => [t.mintA, t.mintB].includes(MSOL)));
});

test("unlisted: the book serves the simple pool for Show all, on its own mint-keyed pair, not on a configured one", async () => {
  const book = createOpenBook({ query: async () => ({ rows: [dbRow("unlisted")] }) });
  const page = await book.unlisted(cfg, { limit: 50, offset: 0 });
  assert.equal(page.rows.length, 1);
  assert.equal(page.rows[0].swapState, addr.pool);
  assert.equal(page.rows[0].pairId, `${A}-${B}`);
  assert.deepEqual([page.rows[0].tokenA.configured, page.rows[0].tokenB.configured], [true, true]);
});

test("listed: the book serves it as a tier of the default list", async () => {
  const book = createOpenBook({ query: async () => ({ rows: [dbRow("listed")] }), now: () => 1_000_001 });
  await book.refresh(cfg);
  assert.deepEqual(book.listed(cfg).map((t) => t.swapState), [addr.pool]);
});

test("table, unlisted: Show all holds the pool next to the configured concentrated row, which does not take its place", () => {
  const body = { ok: true, pools: [unlistedRow(dbToTier("unlisted"))], unlisted: { total: 1, limit: 50, offset: 0, returned: 1 } };
  const merged = mergeUnlisted({ rows: [], total: null, next: 0 }, body, 0);
  assert.equal(merged.rows.length, 1);
  const clmm = clmmEntryOf();
  const s = tableSections([clmm], merged.rows, { query: "", sort: { key: "tvl", dir: "desc" }, showAll: true });
  assert.equal(s.main.length, 1); // the concentrated row
  assert.equal(s.unlisted.length, 1);
  assert.equal(s.unlisted[0].ref.swapState, addr.pool);
  const q = tableSections([clmm], merged.rows, { query: "mSOL", sort: { key: "tvl", dir: "desc" }, showAll: true });
  assert.equal(q.unlisted.length, 1); // a search for the pair finds both
});

test("table, listed: the default list holds the simple row AND the concentrated row of the same pair, and both are counted", () => {
  const simple = poolRow({ pairId: `${A}-${B}`, pairName: "SOL / mSOL", poolId: -5, program: cfg.dex.dexProgram, swapState: addr.pool, reserveA: "18435499998", reserveB: "4844133274", lpSupply: "1", feesAccruedA: "0", feesAccruedB: "0", decimalsA: 9, decimalsB: 9, symbolA: "SOL", symbolB: "mSOL" },
    { ...dbToTier("listed"), listed: true }, true);
  const c = cfg.clmm.pools.find((p) => [p.mint0, p.mint1].includes(MSOL));
  const entries = [simpleEntry(simple, 3288.5, undefined), clmmEntry(c, null)]; // what buildEntries (lib/usePoolsSummary.ts) makes of the two
  assert.equal(entries.length, 2);
  assert.deepEqual(entries.map((e) => e.kind).sort(), ["clmm", "simple"]);
  assert.equal(poolTotals(entries).count, 2);
  const s = tableSections(entries, [], { query: "", sort: { key: "tvl", dir: "desc" }, showAll: false });
  assert.equal(s.main.length, 2);
});

function dbToTier(status) {
  return {
    pairId: `${A}-${B}`, pairName: "SOL / mSOL", poolId: -5, tier: "0.30%", bps: 30, program: cfg.dex.dexProgram, swapState: addr.pool, authority: addr.authority,
    mintA: A, mintB: B, vaultA: addr.vaultA, vaultB: addr.vaultB, poolMint: addr.lpMint, decimalsA: 9, decimalsB: 9, symbolA: "SOL", symbolB: "mSOL",
    tokenA: { configured: true, verified: true }, tokenB: { configured: true, verified: true }, creator: "C", listing: { status, reason: null, tvlUsd: 3288.5 },
    feeTradeNum: 25, feeTradeDen: 10000, feeOwnerNum: 5, feeOwnerDen: 10000,
  };
}
function clmmEntryOf() {
  const c = cfg.clmm.pools.find((p) => [p.mint0, p.mint1].includes(MSOL));
  return { key: `c${c.pool}`, kind: "clmm", a: c.symbol0, b: c.symbol1, name: "SOL / mSOL", bps: c.feePips / 100, tvl: null, vol: null, apr: null, ref: c };
}
