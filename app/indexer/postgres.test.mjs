// The whole write path against a real Postgres 16 started with docker: the migrations, the store, syncPool over the
// real fixtures, and Civitas's own SELECT (the Civitas rome_dex reader). Skipped when docker is
// not there. The container is started on a free local port with a throwaway password and removed by its id at the end.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { createPgStore, runMigrations, tryLock, unlock } from "./store.mjs";
import { syncPool } from "./sync.mjs";
import { b58encode, fixture, POOL30, POOL5, PROGRAM } from "./helpers.mjs";
import { UNKNOWN_HASH } from "./pools.mjs";
import { createDbAccountReader } from "../lib/server/poolDb.mjs";
import { SnapshotUnavailableError } from "../lib/server/poolSnapshot.mjs";

const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
let hasDocker = true;
try { docker("info", "--format", "{{.ServerVersion}}"); } catch { hasDocker = false; }
const skip = hasDocker ? false : "docker is not available";
const NO_DB = "postgres:16 could not be started with docker";

// Civitas's test schema, column for column and type for type.
const CIVITAS_COLUMNS = {
  solana_signature: ["text", "NO"], ix_index: ["integer", "NO"], slot: ["bigint", "NO"], block_time: ["bigint", "NO"],
  pool: ["text", "NO"], lane: ["text", "NO"], kind: ["text", "NO"], trader: ["text", "NO"],
  token_a: ["text", "YES"], amount_a: ["numeric", "YES"], token_b: ["text", "YES"], amount_b: ["numeric", "YES"],
  lp_amount: ["numeric", "YES"], rubicon_tx_hash: ["text", "YES"], status: ["text", "NO"],
};
// Civitas's reader query, as it is in the reader.
const ACTIONS_QUERY = `SELECT a.slot::bigint AS slot, a.solana_signature::text AS solana_signature, a.ix_index::bigint AS ix_index,
  to_jsonb(a) || jsonb_build_object('amount_a', a.amount_a::text, 'amount_b', a.amount_b::text, 'lp_amount', a.lp_amount::text) AS doc
FROM actions a WHERE (a.slot, a.solana_signature, a.ix_index) > ($1::bigint, $2::text, $3::bigint) AND a.slot <= $4::bigint
ORDER BY a.slot, a.solana_signature, a.ix_index LIMIT $5`;

let id = null;
let db = null;

before(async () => {
  if (skip) return;
  try {
    const password = randomBytes(16).toString("hex");
    id = docker("run", "-d", "-p", "127.0.0.1::5432", "-e", `POSTGRES_PASSWORD=${password}`, "postgres:16");
    const port = docker("port", id, "5432/tcp").split("\n")[0].split(":").pop();
    const pool = new pg.Pool({ host: "127.0.0.1", port: Number(port), user: "postgres", password, database: "postgres", max: 4 });
    pool.on("error", () => {});
    for (let i = 0; ; i++) { // the image restarts once while it initializes
      try { await pool.query("SELECT 1"); break; } catch (e) { if (i > 60) throw e; await new Promise((r) => setTimeout(r, 500)); }
    }
    db = pool;
  } catch {
    db = null; // the tests below skip themselves; `after` still removes a container that did start
  }
});
after(async () => {
  if (db) await db.end().catch(() => {});
  if (id) { try { docker("rm", "-f", id); } catch { /* already gone */ } }
});

const names = ["evm-swap", "sol-swap", "sol-add", "sol-remove"];
const txs = Object.fromEntries(names.map((n) => { const t = fixture(n); return [t.transaction.signatures[0], t]; }));
const history = Object.values(txs).map((t) => ({ signature: t.transaction.signatures[0], slot: t.slot, blockTime: t.blockTime, err: null })).sort((a, b) => b.slot - a.slot);
const rpc = { finalized: async () => ({ slot: 515_100_000, time: 1_792_960_000 }), signatures: async () => history, transaction: async (s) => txs[s] };
const prices = { forPool: async () => ({ A: 1, B: 150 }) };

test("migrations make Civitas's schema, once", { skip }, async (t) => {
  if (!db) return t.skip(NO_DB);
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "migrations");
  assert.deepEqual(await runMigrations(db, dir), ["001_actions.sql", "002_site_columns.sql", "003_unresolved_actions.sql", "004_pool_accounts.sql", "005_open_pools.sql", "006_open_listing.sql", "007_pool_actions.sql", "008_price_estimated.sql"]);
  assert.deepEqual(await runMigrations(db, dir), []);
  const cols = (await db.query("SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name = 'actions'")).rows;
  for (const [name, [type, nullable]] of Object.entries(CIVITAS_COLUMNS)) {
    const c = cols.find((x) => x.column_name === name);
    assert.deepEqual([c?.data_type, c?.is_nullable], [type, nullable], name);
  }
  assert.ok(["usd_value", "reserve_a_after", "reserve_b_after", "tvl_usd_after"].every((n) => cols.some((c) => c.column_name === n)));
  const pk = (await db.query("SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey) WHERE i.indrelid = 'actions'::regclass AND i.indisprimary")).rows;
  assert.deepEqual(pk.map((r) => r.attname).sort(), ["ix_index", "solana_signature"]);
  const idx = (await db.query("SELECT indexname FROM pg_indexes WHERE tablename = 'actions'")).rows.map((r) => r.indexname);
  assert.ok(idx.includes("actions_by_slot") && idx.includes("actions_by_pool_time"));
  assert.equal((await db.query("SELECT count(*) FROM indexed_through")).rows[0].count, "1");
  // unresolved_actions: the columns of actions (trader nullable) plus reason and first_seen, the same primary key.
  const ucols = (await db.query("SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name = 'unresolved_actions'")).rows;
  const shape = (rows) => Object.fromEntries(rows.map((c) => [c.column_name, [c.data_type, c.is_nullable]]));
  assert.deepEqual(shape(ucols), { ...shape(cols), trader: ["text", "YES"], reason: ["text", "NO"], first_seen: ["bigint", "NO"] });
  const upk = (await db.query("SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey) WHERE i.indrelid = 'unresolved_actions'::regclass AND i.indisprimary")).rows;
  assert.deepEqual(upk.map((r) => r.attname).sort(), ["ix_index", "solana_signature"]);
});

test("syncPool writes the rows; Civitas's SELECT reads them in keyset order and never above indexed_through", { skip }, async (t) => {
  if (!db) return t.skip(NO_DB);
  const store = createPgStore(db);
  const both = [POOL30.swapState, POOL5.swapState];
  const r = await syncPool(POOL30, { rpc, store, prices, resolveSender: async () => null, allPools: both });
  assert.equal(r.rows, 4);
  // Pool 5 has not reported, so nothing is marked complete yet and Civitas reads nothing.
  const through = async () => Number((await db.query("SELECT max(slot) AS s FROM indexed_through")).rows[0].s);
  assert.equal(await through(), 0);
  assert.equal((await db.query(ACTIONS_QUERY, [0, "", 0, await through(), 100])).rows.length, 0);

  await syncPool(POOL5, { rpc: { ...rpc, signatures: async () => [] }, store, prices, resolveSender: async () => null, allPools: both });
  assert.equal(await through(), 515_100_000);

  const all = (await db.query(ACTIONS_QUERY, [0, "", 0, await through(), 100])).rows;
  assert.equal(all.length, 4);
  const keys = all.map((x) => [Number(x.slot), x.solana_signature, Number(x.ix_index)]);
  assert.deepEqual(keys, [...keys].sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) || a[2] - b[2]));

  // Page through two at a time, as the reader does with its checkpoint.
  const first = (await db.query(ACTIONS_QUERY, [0, "", 0, await through(), 2])).rows;
  const last = first[1];
  const second = (await db.query(ACTIONS_QUERY, [last.slot, last.solana_signature, last.ix_index, await through(), 2])).rows;
  assert.deepEqual([...first, ...second].map((x) => x.solana_signature), all.map((x) => x.solana_signature));

  // The document Civitas gets: raw amounts as text, every column it needs, the extra columns ignored by it.
  const evm = all.map((x) => x.doc).find((d) => d.lane === "evm");
  assert.equal(evm.trader, "0x244655a239d76c2d0ce8a468c5c4277784098764");
  assert.equal(evm.rubicon_tx_hash, "0x9a995ac6ab859a6cff70be1c154e7e1074f311b9bf79c3c3852bfc2a18c4f819");
  assert.equal(evm.amount_a, "10000");
  assert.equal(evm.status, "success");
  const liquidity = all.map((x) => x.doc).filter((d) => d.kind !== "swap");
  assert.ok(liquidity.every((d) => d.lp_amount === "1000000"));
  assert.equal((await db.query("SELECT count(*) FROM actions WHERE trader = '' OR trader IS NULL")).rows[0].count, "0");
  assert.ok(all.every((x) => x.doc.usd_value !== null && x.doc.tvl_usd_after !== null));

  // A mark below a row hides it.
  const hidden = (await db.query(ACTIONS_QUERY, [0, "", 0, all[1].slot - 1, 100])).rows;
  assert.equal(hidden.length, 1);
});

test("running the same history again changes nothing", { skip }, async (t) => {
  if (!db) return t.skip(NO_DB);
  const store = createPgStore(db);
  await db.query("DELETE FROM pool_progress");
  await syncPool(POOL30, { rpc, store, prices, resolveSender: async () => null, allPools: [POOL30.swapState] });
  assert.equal((await db.query("SELECT count(*) FROM actions")).rows[0].count, "4");
});

test("the analytics queries read the rows back: windows, daily buckets, TVL, lane split and the recent list", { skip }, async (t) => {
  if (!db) return t.skip(NO_DB);
  const { readAnalyticsRows, shapeAnalytics } = await import("../lib/server/analyticsQuery.mjs");
  const now = 1_792_960_000; // a little after the fixtures' transactions
  const pool = { ...POOL30, poolId: 30, pairId: "USDC-SOL", tier: "0.30%", bps: 30, feeTradeNum: 25, feeTradeDen: 10000, tvlUsd: 400, lpSupply: "1" };
  const rows = await readAnalyticsRows((t, p) => db.query(t, p), [pool.swapState], now);
  const a = shapeAnalytics([pool], rows, now);
  const p = a.pools[0];
  assert.equal(p.swapCount, 2);
  assert.deepEqual([p.evmSwaps, p.solSwaps], [1, 1]);
  // Two swaps of 10,000 raw USDC in: 0.02 USD, all inside 24 h, all fees at 0.25% (the LP share of the 0.30% tier).
  assert.ok(Math.abs(p.volumeUsd24h - 0.02) < 1e-9);
  assert.equal(p.volumeUsd30d, p.volumeUsd24h);
  assert.ok(Math.abs(p.feesUsd24h - 0.02 * 0.0025) < 1e-12);
  assert.equal(a.totals.swapCount, 2);
  // Daily buckets: 30 UTC days, today last; the swaps are all on one day.
  assert.equal(a.dailyVolumeUsd.length, 30);
  assert.ok(Math.abs(a.dailyVolumeUsd.reduce((x, y) => x + y, 0) - 0.02) < 1e-9);
  assert.ok(a.dailyVolumeUsd[29] > 0 || a.dailyVolumeUsd[28] > 0);
  // TVL: the last action's reserves, carried forward to today; nothing before the first action.
  assert.equal(a.dailyTvlUsd.length, 30);
  assert.equal(a.dailyTvlUsd[0], null);
  assert.ok(a.dailyTvlUsd[29] > 0);
  assert.deepEqual(a.laneSplit && [a.laneSplit.evmSwaps, a.laneSplit.solSwaps], [1, 1]);
  assert.equal(a.recent.length, 4);
  assert.ok(a.recent.every((r, i, all) => i === 0 || all[i - 1].time >= r.time)); // newest first
  const evm = a.recent.find((r) => r.lane === "evm");
  assert.equal(evm.trader, "0x2446…8764");
  assert.equal(evm.symbolA, "USDC");
  assert.equal(evm.amountA, 0.01);
  assert.equal(evm.symbolB, "SOL");
  assert.equal(a.indexedThrough.slot, 515_100_000);
  assert.equal(a.indexedThrough.lagSeconds, now - 1_792_960_000);
});

test("pool_actions (migration 007): extra pools are written next to actions with their own progress; Civitas's table and indexed_through never see them; analytics reads both", { skip }, async (t) => {
  if (!db) return t.skip(NO_DB);
  const { readAnalyticsRows, shapeAnalytics } = await import("../lib/server/analyticsQuery.mjs");
  // the same columns and primary key as actions
  const colsOf = async (table) => Object.fromEntries((await db.query("SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name = $1", [table])).rows.map((c) => [c.column_name, [c.data_type, c.is_nullable]]));
  assert.deepEqual(await colsOf("pool_actions"), await colsOf("actions"));
  const pk = (await db.query("SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey) WHERE i.indrelid = 'pool_actions'::regclass AND i.indisprimary")).rows;
  assert.deepEqual(pk.map((r) => r.attname).sort(), ["ix_index", "solana_signature"]);
  const store = createPgStore(db);
  const POOL = "XtraPool11111111111111111111111111111111111";
  const row = (sig, time, lane, usd) => ({ solana_signature: sig, ix_index: 0, slot: 515_099_000 + time, block_time: 1_792_959_000 + time, pool: POOL, lane, kind: "swap", trader: "w1", token_a: "mA", amount_a: "1000000", token_b: "mB", amount_b: "5", lp_amount: null, rubicon_tx_hash: lane === "evm" ? "0xabc" : null, status: "success", usd_value: usd, reserve_a_after: "10", reserve_b_after: "20", tvl_usd_after: "900" });
  const actionsBefore = (await db.query("SELECT count(*) FROM actions")).rows[0].count;
  const throughBefore = (await db.query("SELECT slot FROM indexed_through")).rows[0].slot;
  await store.extra.write({ pool: POOL, rows: [row("x1", 1, "solana", "10.000000"), row("x2", 2, "evm", "30.000000")], unresolved: [], lastSignature: "x2", completeThrough: 515_099_100, completeTime: 1_792_959_100, pools: [] });
  await store.extra.write({ pool: POOL, rows: [row("x2", 2, "evm", "30.000000")], unresolved: [], lastSignature: null, completeThrough: 515_099_050, completeTime: 1_792_959_050, pools: [] }); // a row twice changes nothing, progress only moves forward
  assert.equal((await db.query("SELECT count(*) FROM pool_actions")).rows[0].count, "2");
  const progress = await store.extra.getProgress(POOL);
  assert.deepEqual([progress.last_signature, progress.complete_through], ["x2", 515_099_100]);
  assert.equal((await db.query("SELECT count(*) FROM actions")).rows[0].count, actionsBefore);
  assert.equal((await db.query("SELECT slot FROM indexed_through")).rows[0].slot, throughBefore);
  // analytics: the extra pool's rows are read from pool_actions and added to the configured pool's
  const now = 1_792_960_000;
  const base = { ...POOL30, poolId: 30, pairId: "USDC-SOL", tier: "0.30%", bps: 30, feeTradeNum: 25, feeTradeDen: 10000, tvlUsd: 400, lpSupply: "1" };
  const extra = { poolId: -7, pairId: "mA-mB", tier: "0.30%", bps: 30, feeRate: 0.003, symbolA: "A", symbolB: "B", decimalsA: 6, decimalsB: 9, mintA: "mA", mintB: "mB", swapState: POOL, kind: "clmm", tvlUsd: 900, lpSupply: "0" };
  const rows = await readAnalyticsRows((q, p) => db.query(q, p), [base.swapState], now, [POOL]);
  const a = shapeAnalytics([base, extra], rows, now);
  const x = a.pools.find((p) => p.address === POOL);
  assert.deepEqual([x.swapCount, x.evmSwaps, x.solSwaps], [2, 1, 1]);
  assert.ok(Math.abs(x.volumeUsd24h - 40) < 1e-9);
  assert.ok(Math.abs(x.feesUsd24h - 0.12) < 1e-9);
  assert.equal(a.totals.swapCount, a.pools.find((p) => p.address === base.swapState).swapCount + 2); // the configured pool's swaps and the extra pool's two
  assert.ok(a.recent.some((r) => r.signature === "x2" && r.lane === "evm"));
  assert.ok(a.recent.every((r, i, all) => i === 0 || all[i - 1].time >= r.time));
});

test("an unresolved action is in unresolved_actions and indexed_through passes it, but Civitas's SELECT never returns it", { skip }, async (t) => {
  if (!db) return t.skip(NO_DB);
  const store = createPgStore(db);
  const held = fixture("evm-swap"); // the EVM swap as a holder form (hash only), the program's log taken out, an EVM RPC that does not know it
  held.transaction.signatures = [b58encode(new Uint8Array(64).fill(7))];
  held.slot = 515_099_999;
  held.transaction.message.instructions[0].data = b58encode([3, ...new Array(8).fill(0), ...Buffer.from("9a995ac6ab859a6cff70be1c154e7e1074f311b9bf79c3c3852bfc2a18c4f819", "hex"), ...new Array(8).fill(0), 0, ...new Array(8).fill(0)]);
  held.meta.logMessages = held.meta.logMessages.filter((l) => !/Program log: from /.test(l));
  const sig = held.transaction.signatures[0];
  await db.query("DELETE FROM pool_progress");
  const r = await syncPool(POOL30, {
    rpc: { ...rpc, signatures: async () => [{ signature: sig, slot: held.slot, blockTime: held.blockTime, err: null }], transaction: async () => held },
    store, prices, resolveSender: async () => UNKNOWN_HASH, allPools: [POOL30.swapState], now: () => (held.blockTime + 3600) * 1000,
  });
  assert.deepEqual([r.stopped, r.rows], [null, 0]);
  const row = (await db.query("SELECT * FROM unresolved_actions")).rows;
  assert.deepEqual(row.map((x) => [x.solana_signature, x.trader, x.reason, x.lane, x.status]), [[sig, null, "unknown_hash", "evm", "success"]]);
  assert.equal(row[0].usd_value !== null && Number(row[0].first_seen) === held.blockTime + 3600, true);
  assert.equal(Number((await db.query("SELECT slot FROM indexed_through")).rows[0].slot), 515_100_000); // passed it
  // Civitas's exact SELECT: the four resolved actions, never the unresolved one.
  const seen = (await db.query(ACTIONS_QUERY, [0, "", 0, 515_100_000, 100])).rows;
  assert.equal(seen.length, 4);
  assert.ok(seen.every((x) => x.solana_signature !== sig));
  // The same pass again keeps one row.
  await db.query("DELETE FROM pool_progress");
  await syncPool(POOL30, { rpc: { ...rpc, signatures: async () => [{ signature: sig, slot: held.slot, blockTime: held.blockTime, err: null }], transaction: async () => held }, store, prices, resolveSender: async () => UNKNOWN_HASH, allPools: [POOL30.swapState], now: () => (held.blockTime + 7200) * 1000 });
  assert.equal((await db.query("SELECT count(*) FROM unresolved_actions")).rows[0].count, "1");
});

test("one copy per database: a second connection cannot take the lock until the first lets go", { skip }, async (t) => {
  if (!db) return t.skip(NO_DB);
  const a = await db.connect();
  const b = await db.connect();
  try {
    assert.equal(await tryLock(a), true);
    assert.equal(await tryLock(b), false);
    await unlock(a);
    assert.equal(await tryLock(b), true);
    await unlock(b);
  } finally {
    a.release();
    b.release();
  }
});

test("pool_accounts: the second write wins, bytes round-trip exactly, NULL data is kept, and the site reader answers in key order", { skip }, async (t) => {
  if (!db) return t.skip(NO_DB);
  await runMigrations(db, path.join(path.dirname(fileURLToPath(import.meta.url)), "migrations"));
  const store = createPgStore(db);
  const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  await store.writePoolAccounts([{ address: "P1", data: Buffer.from([1]), slot: 10, read_at: 1_000 }, { address: "P2", data: bytes, slot: 10, read_at: 1_000 }, { address: "P3", data: null, slot: 10, read_at: 1_000 }]);
  await store.writePoolAccounts([{ address: "P1", data: Buffer.from([9, 9]), slot: 11, read_at: 4_000 }]);
  const row = (await db.query("SELECT data, slot::float8 AS slot, read_at::float8 AS read_at FROM pool_accounts WHERE address = 'P1'")).rows[0];
  assert.deepEqual([[...row.data], row.slot, row.read_at], [[9, 9], 11, 4000]);
  const read = createDbAccountReader((text, params) => db.query(text, params));
  const got = await read(["P3", "P2", "P1"]);
  assert.equal(got[0].data, null);
  assert.equal(got[0].readAt, 1_000);
  assert.ok(Buffer.from(got[1].data).equals(bytes));
  assert.equal(got[2].readAt, 4_000);
  await assert.rejects(read(["P1", "NOPE"]), SnapshotUnavailableError);
});

test("open pools (migration 005): the three tables, per-cluster and per-chain keys, the indexes, and a refused pool can carry nothing it claimed", { skip }, async (t) => {
  if (!db) return t.skip(NO_DB);
  await runMigrations(db, path.join(path.dirname(fileURLToPath(import.meta.url)), "migrations"));
  const pk = async (table) => (await db.query("SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey) WHERE i.indrelid = $1::regclass AND i.indisprimary", [table])).rows.map((r) => r.attname).sort();
  assert.deepEqual(await pk("open_pools"), ["address", "cluster"]);
  assert.deepEqual(await pk("open_tokens"), ["chain_id", "mint"]);
  assert.deepEqual(await pk("open_listing"), ["address", "chain_id"]);
  const idx = (await db.query("SELECT indexname FROM pg_indexes WHERE tablename IN ('open_pools', 'open_tokens', 'open_listing')")).rows.map((r) => r.indexname);
  for (const n of ["open_pools_program", "open_pools_pair", "open_pools_creator", "open_tokens_symbol", "open_listing_listed", "open_listing_all"]) assert.ok(idx.includes(n), n);

  const store = createPgStore(db);
  const ok = { cluster: "devnet", address: "OP1", program: "PROG", mint_a: "MA", mint_b: "MB", fee_bps: 30, creator: "CR", first_seen_slot: 5, ok: true, routable: true, why: null };
  const refused = { cluster: "devnet", address: "OP2", program: "PROG", mint_a: null, mint_b: null, fee_bps: null, creator: null, first_seen_slot: 5, ok: false, routable: false, why: "stored first vault is not the canonical vault" };
  await store.insertOpenPools([ok, refused, { ...ok, cluster: "mainnet" }]);
  await store.insertOpenPools([{ ...ok, creator: "OTHER", first_seen_slot: 99 }]); // a pool is checked once: the second insert changes nothing
  assert.deepEqual((await store.openPoolAddresses("devnet", "PROG")).sort(), ["OP1", "OP2"]);
  assert.deepEqual(await store.openPoolAddresses("mainnet", "PROG"), ["OP1"]);
  assert.deepEqual(await store.openPoolAddresses("devnet", "OTHERPROG"), []);
  const row = (await db.query("SELECT creator, first_seen_slot::float8 AS slot, ok, routable FROM open_pools WHERE cluster = 'devnet' AND address = 'OP1'")).rows[0];
  assert.deepEqual(row, { creator: "CR", slot: 5, ok: true, routable: true });
  // the table itself refuses an unverified derivation stored as ok, and a refused pool that carries mints
  await assert.rejects(store.insertOpenPools([{ ...ok, address: "OP3", mint_a: null }]));
  await assert.rejects(store.insertOpenPools([{ ...refused, address: "OP4", mint_a: "MA" }]));
  await assert.rejects(store.insertOpenPools([{ ...refused, address: "OP5", routable: true }]));
  assert.equal((await store.openPoolAddresses("devnet", "PROG")).length, 2); // the failed batches rolled back
});

test("open listing (migration 006): tokens and listing through the real store; the operator's hidden flag survives every pass and always wins", { skip }, async (t) => {
  if (!db) return t.skip(NO_DB);
  await runMigrations(db, path.join(path.dirname(fileURLToPath(import.meta.url)), "migrations"));
  const store = createPgStore(db);
  const ok = { cluster: "devnet", program: "LISTPROG", mint_a: "MA", mint_b: "MB", fee_bps: 30, creator: null, first_seen_slot: 5, ok: true, routable: true, why: null };
  const refused = { cluster: "devnet", address: "LP3", program: "LISTPROG", mint_a: null, mint_b: null, fee_bps: null, creator: null, first_seen_slot: 5, ok: false, routable: false, why: "x" };
  await store.insertOpenPools([{ ...ok, address: "LP1" }, { ...ok, address: "LP2", routable: false }, refused, { ...ok, address: "LP4", cluster: "mainnet" }]);
  assert.deepEqual((await store.openPoolsOk("devnet", "LISTPROG")).map((r) => r.address).sort(), ["LP1", "LP2"]); // ok pools only, one cluster
  assert.equal((await store.openPoolsOk("devnet", "LISTPROG")).find((r) => r.address === "LP2").routable, false);

  const tok = { chain_id: "200010", mint: "MA", decimals: 6, token_program: "TOKENPROG", symbol: "USDC", name: "USD Coin", source: "registry", verified: true, lookalike_of: null, checked_at: 1_000 };
  await store.upsertOpenTokens([tok, { ...tok, mint: "MB", symbol: "USDC", source: "chain", verified: false, lookalike_of: "MA" }]);
  await store.upsertOpenTokens([{ ...tok, symbol: "USDC2", checked_at: 2_000 }]); // a re-check replaces the row
  const rows = await store.openTokens("200010");
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.find((r) => r.mint === "MA"), { ...tok, symbol: "USDC2", checked_at: 2_000 });
  assert.equal(rows.find((r) => r.mint === "MB").verified, false);
  assert.deepEqual(await store.openTokens("other"), []);
  await assert.rejects(store.upsertOpenTokens([{ ...tok, mint: "MX", source: null }])); // source is required

  const l = (address, over = {}) => ({ chain_id: "200010", address, tvl_usd: "1500.000000", listed: true, status: "listed", reason: "ok", updated_at: 10, ...over });
  await store.upsertOpenListing([l("LP1"), l("LP2", { tvl_usd: null, listed: false, status: "unlisted", reason: "no USD price for either token" })]);
  const get = async (a) => (await db.query("SELECT tvl_usd::text AS tvl, listed, hidden, status, reason FROM open_listing WHERE chain_id = '200010' AND address = $1", [a])).rows[0];
  assert.deepEqual(await get("LP1"), { tvl: "1500.000000", listed: true, hidden: false, status: "listed", reason: "ok" });
  assert.equal((await get("LP2")).tvl, null);
  // a bare `SET hidden = true` is refused: a partial takedown would leave status 'listed'
  await assert.rejects(db.query("UPDATE open_listing SET hidden = true WHERE chain_id = '200010' AND address = 'LP1'"), /open_listing_hidden_wins/);
  assert.deepEqual(await get("LP1"), { tvl: "1500.000000", listed: true, hidden: false, status: "listed", reason: "ok" });
  // the operator's takedown is one statement; status is right at once, before any pass
  await db.query("UPDATE open_listing SET hidden = true, listed = false, status = 'hidden', reason = 'hidden by the operator' WHERE chain_id = '200010' AND address = 'LP1'");
  assert.deepEqual(await get("LP1"), { tvl: "1500.000000", listed: false, hidden: true, status: "hidden", reason: "hidden by the operator" });
  assert.deepEqual(await store.openListingHidden("200010"), ["LP1"]);
  // the next pass computes "listed" again, and the flag wins
  await store.upsertOpenListing([l("LP1", { updated_at: 20 })]);
  assert.deepEqual(await get("LP1"), { tvl: "1500.000000", listed: false, hidden: true, status: "hidden", reason: "hidden by the operator" });
  // a pool hidden before the indexer has seen it: the bare INSERT is refused, the full one is accepted and stays hidden when the indexer writes its row
  await assert.rejects(db.query("INSERT INTO open_listing (chain_id, address, hidden, updated_at) VALUES ('200010', 'LP8', true, 1)"), /open_listing_hidden_wins/);
  await db.query("INSERT INTO open_listing (chain_id, address, hidden, listed, status, reason, updated_at) VALUES ('200010', 'LP9', true, false, 'hidden', 'hidden by the operator', 1)");
  await store.upsertOpenListing([l("LP9")]);
  assert.deepEqual(await get("LP9"), { tvl: "1500.000000", listed: false, hidden: true, status: "hidden", reason: "hidden by the operator" });
  // the table refuses a status that is not one of the three
  await assert.rejects(store.upsertOpenListing([l("LP5", { status: "maybe" })]));
});

test("open pools served: the site's book reads listed and unlisted pools from the real tables; hidden is never served; the indexer's listed-pool keys follow the same rule", { skip }, async (t) => {
  if (!db) return t.skip(NO_DB);
  await runMigrations(db, path.join(path.dirname(fileURLToPath(import.meta.url)), "migrations"));
  const { createOpenBook } = await import("../lib/server/openBook.mjs");
  const { resolvePoolAddresses, TOKEN_PROGRAM } = await import("../lib/poolPda.mjs");
  const { openListedGroups } = await import("./openListing.mjs");
  const store = createPgStore(db);
  const cluster = "openpools", chainId = "9990", program = PROGRAM;
  const M = ["7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM", "2krxPtrJCAghMFFn8roLm7cUxXHG242k7bgVHZBwPSvK"];
  const addr = (a, b, fee) => resolvePoolAddresses(program, a, b, fee, TOKEN_PROGRAM, TOKEN_PROGRAM);
  const pools = [[M[0], M[1], 30, "listed"], [M[0], M[2], 30, "unlisted"], [M[1], M[2], 30, "hidden"], [M[0], M[1], 100, "listed"]].map(([a, b, fee, status]) => ({ a, b, fee, status, r: addr(a, b, fee) }));
  await store.insertOpenPools(pools.map((p) => ({ cluster, address: p.r.pool, program, mint_a: p.a, mint_b: p.b, fee_bps: p.fee, creator: "CREATOR", first_seen_slot: 1, ok: true, routable: true, why: null })));
  await store.upsertOpenTokens(M.map((mint, i) => ({ chain_id: chainId, mint, decimals: 6, token_program: TOKEN_PROGRAM, symbol: ["REG", "JUP", "FAKE"][i], name: "n", source: "registry", verified: i < 2, lookalike_of: null, checked_at: 1 })));
  await store.upsertOpenListing(pools.map((p, i) => ({ chain_id: chainId, address: p.r.pool, tvl_usd: String(5000 - i), listed: p.status === "listed", status: p.status === "hidden" ? "unlisted" : p.status, reason: "r", updated_at: 1 })));
  await db.query("UPDATE open_listing SET hidden = true, listed = false, status = 'hidden', reason = 'hidden by the operator' WHERE chain_id = $1 AND address = $2", [chainId, pools[2].r.pool]);
  // pool_accounts: the state of each listed pool, as the indexer's loop writes it (version 2, initialized, fees 25/10000 + 5/10000)
  const state = Buffer.alloc(308); state[0] = 2; state[1] = 1;
  [25n, 10000n, 5n, 10000n].forEach((v, i) => state.writeBigUInt64LE(v, 195 + i * 8));
  await store.writePoolAccounts(pools.filter((p) => p.status === "listed").map((p) => ({ address: p.r.pool, data: state, slot: 1, read_at: Date.now() })));

  const cfg = { chainId, solanaCluster: cluster, dex: { dexProgram: program, tiers: [] } };
  const book = createOpenBook({ query: (text, params) => db.query(text, params) });
  await book.refresh(cfg);
  assert.deepEqual(book.listed(cfg).map((x) => [x.bps, x.swapState]), [[30, pools[0].r.pool], [100, pools[3].r.pool]]); // best TVL first
  const first = book.listed(cfg)[0];
  assert.deepEqual([first.feeTradeNum, first.feeOwnerNum, first.symbolA, first.symbolB, first.decimalsA], [25, 5, "REG", "JUP", 6]);
  assert.equal(first.vaultA, pools[0].r.vaultA);
  const page = await book.unlisted(cfg, { limit: 10, offset: 0 });
  assert.deepEqual(page.rows.map((x) => x.swapState), [pools[1].r.pool]); // unlisted only; the hidden pool is in neither
  assert.equal(page.total, 1);
  assert.deepEqual([page.rows[0].tokenB.verified, page.rows[0].listing.status, page.rows[0].creator], [false, "unlisted", "CREATOR"]);
  // another chain has none of them
  const otherCfg = { ...cfg, chainId: "other" };
  await book.refresh(otherCfg);
  assert.deepEqual(book.listed(otherCfg), []);

  // the indexer's keys for the 3-s read: only the listed, not hidden, pools
  const groups = await openListedGroups({ chain: { ...cfg, solanaRpc: "x" }, store });
  assert.deepEqual(groups.map((g) => g[0]).sort(), [pools[0].r.pool, pools[3].r.pool].sort());
  assert.deepEqual(groups.find((g) => g[0] === pools[0].r.pool), [pools[0].r.pool, pools[0].r.vaultA, pools[0].r.vaultB, pools[0].r.lpMint]);
  // the operator hides a listed pool: it leaves both at once
  await db.query("UPDATE open_listing SET hidden = true, listed = false, status = 'hidden', reason = 'hidden by the operator' WHERE chain_id = $1 AND address = $2", [chainId, pools[0].r.pool]);
  assert.deepEqual((await openListedGroups({ chain: { ...cfg, solanaRpc: "x" }, store })).map((g) => g[0]), [pools[3].r.pool]);
  const again = createOpenBook({ query: (text, params) => db.query(text, params) });
  await again.refresh(cfg);
  assert.deepEqual(again.listed(cfg).map((x) => x.swapState), [pools[3].r.pool]);
});
