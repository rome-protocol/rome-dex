// With the real book, snapshot and database reader, no change of the open list (a delist between book
// refreshes, the indexer's open-groups query failing, a key missing from pool_accounts) may make the configured pools' data look old.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPoolSnapshot, freshView, snapshotGroups, POOL_DATA_MAX_AGE_MS } from "./poolSnapshot.mjs";
import { createDbAccountReader } from "./poolDb.mjs";
import { createOpenBook, BOOK_TTL_MS, OPEN_STATE_MAX_AGE_MS } from "./openBook.mjs";
import { resolvePoolAddresses, TOKEN_PROGRAM } from "../poolPda.mjs";

const PROGRAM = "6uGAEN6UJgJUcDoUNHtGQoGwcSRSx4nEBtsYtfkhyaey";
const MINT_A = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs";
const MINT_B = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const CONF = { swapState: "SC", vaultA: "AC", vaultB: "BC", poolMint: "MC" };
const cfg = { chainId: "1", solanaCluster: "devnet", dex: { dexProgram: PROGRAM, tiers: [CONF] } };

function writeU64(buf, offset, v) { for (let i = 0; i < 8; i++) { buf[offset + i] = Number(v & 0xffn); v >>= 8n; } }
const swapData = () => { const d = new Uint8Array(308); d[0] = 2; d[1] = 1; const v = new DataView(d.buffer); [25n, 10000n, 5n, 10000n].forEach((x, i) => v.setBigUint64(195 + i * 8, x, true)); return d; };
const tokenData = (n) => { const b = new Uint8Array(165); writeU64(b, 64, n); return b; };
const mintData = (n) => { const b = new Uint8Array(82); writeU64(b, 36, n); return b; };

/** A world: the pool_accounts table, the open tables, a clock, and an indexer that writes at will. */
function world() {
  const clock = { t: 1_000_000 };
  const open = resolvePoolAddresses(PROGRAM, MINT_A, MINT_B, 30, TOKEN_PROGRAM, TOKEN_PROGRAM);
  const table = new Map(); // address -> { data, read_at }
  const listed = { on: true }; // the pool is listed in open_listing
  const failListedQuery = { on: false };
  const writeAll = (keys) => keys.forEach(([k, d]) => table.set(k, { data: d, read_at: clock.t }));
  const configuredRows = () => [[CONF.swapState, swapData()], [CONF.vaultA, tokenData(10n)], [CONF.vaultB, tokenData(20n)], [CONF.poolMint, mintData(5n)]];
  const openRows = () => [[open.pool, swapData()], [open.vaultA, tokenData(7n)], [open.vaultB, tokenData(8n)], [open.lpMint, mintData(9n)]];
  const query = async (text, params) => {
    if (/FROM pool_accounts WHERE address = ANY/.test(text)) return { rows: params[0].filter((k) => table.has(k)).map((k) => ({ address: k, ...table.get(k) })) };
    if (/FROM open_listing/.test(text) && !/LIMIT/.test(text)) {
      if (failListedQuery.on) throw new Error("db down");
      const s = table.get(open.pool);
      return { rows: listed.on ? [{
        address: open.pool, program: PROGRAM, mint_a: MINT_A, mint_b: MINT_B, fee_bps: 30, creator: "C", status: "listed", reason: "ok", hidden: false, tvl_usd: 5000,
        sym_a: "AAA", name_a: "A", dec_a: 6, tp_a: TOKEN_PROGRAM, ver_a: true, look_a: null, sym_b: "BBB", name_b: "B", dec_b: 6, tp_b: TOKEN_PROGRAM, ver_b: true, look_b: null,
        state: s?.data ?? null, read_at: s?.read_at ?? null,
      }] : [] };
    }
    return { rows: [] };
  };
  const book = createOpenBook({ query, now: () => clock.t });
  const snap = createPoolSnapshot({
    tiers: async () => { await book.refresh(cfg); return [...cfg.dex.tiers, ...book.listed(cfg)]; },
    groups: (now) => snapshotGroups(cfg.dex.tiers.map((t) => [t.swapState, t.vaultA, t.vaultB, t.poolMint]), now),
    readAccounts: createDbAccountReader(query), now: () => clock.t, log: () => {},
  });
  return { clock, table, book, snap, listed, failListedQuery, open, indexerPass: ({ configured = true, openToo = true } = {}) => { if (configured) writeAll(configuredRows()); if (openToo) writeAll(openRows()); } };
}

/** Runs the loop second by second; every second `check` runs and the configured pool must be readable and the data fresh. */
async function run(w, seconds, step) {
  for (let s = 0; s < seconds; s++) {
    step(s);
    await w.snap.refresh();
    const r = w.snap.read();
    assert.notEqual(r, null, `second ${s}: a snapshot`);
    assert.doesNotThrow(() => freshView(r), `second ${s}: the data is not refused (age ${r.ageMs} ms)`);
    assert.notEqual(r.tiers.get(CONF.swapState), null, `second ${s}: the configured pool is readable`);
    w.clock.t += 1_000;
  }
}

test("the margin: the book drops a pool's state well before the snapshot would call data old", () => {
  assert.ok(OPEN_STATE_MAX_AGE_MS + 1_000 < POOL_DATA_MAX_AGE_MS);
});

test("sanity: a listed open pool is in the snapshot while the indexer reads it", async () => {
  const w = world();
  await run(w, 3, () => w.indexerPass());
  assert.notEqual(w.snap.read().tiers.get(w.open.pool), null);
});

test("a delist between book refreshes: the indexer stops reading the pool, the book still lists it, and nothing answers 503", async () => {
  const w = world();
  assert.ok(BOOK_TTL_MS >= 10_000);
  await run(w, 4, () => w.indexerPass());
  await run(w, 30, () => { w.listed.on = false; w.indexerPass({ openToo: false }); });
});

test("the indexer's open-groups query fails: only the configured accounts are read, the book keeps the pool, nothing answers 503", async () => {
  const w = world();
  await run(w, 4, () => w.indexerPass());
  await run(w, 30, () => w.indexerPass({ openToo: false })); // the book is still told the pool is listed
});

test("an open pool's key missing from pool_accounts does not fail the read for the chain", async () => {
  const w = world();
  await run(w, 3, () => w.indexerPass());
  w.table.delete(w.open.vaultB);
  await run(w, 20, () => w.indexerPass({ openToo: false }));
  assert.ok(!w.snap.read().tiers.get(w.open.pool), "the open pool is not served");
});

test("a configured account missing from pool_accounts still fails the read (the chain is not ready)", async () => {
  const w = world();
  w.indexerPass({ configured: false });
  await w.snap.refresh();
  assert.equal(w.snap.read(), null);
});

test("the book's own database read fails and it keeps its last list for good while the indexer stops reading the pool: the snapshot alone keeps the chain fresh", async () => {
  const w = world();
  await run(w, 4, () => w.indexerPass());
  await run(w, 40, () => { w.failListedQuery.on = true; w.indexerPass({ openToo: false }); });
  assert.ok(!w.snap.read().tiers.get(w.open.pool), "the open pool is not served");
});
