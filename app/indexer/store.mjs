// store.mjs: where the indexer keeps its rows. Three parts:
//   applyChunk       the write rules, shared by the Postgres store and the in-memory store the tests use
//   createPgStore    the Postgres store (takes a pg Pool; this file never imports pg)
//   createMemoryStore  the same interface over plain objects, for tests
//   runMigrations    applies the plain SQL files in indexer/migrations once each, in name order
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

// One number for "rome-dex indexer": every copy on a database asks for the same Postgres advisory lock.
const LOCK_KEY = "7265696401";

/** Takes the one-copy-per-database lock on this connection. True when this connection now holds it. It is released when the connection closes. */
export async function tryLock(client) {
  return (await client.query("SELECT pg_try_advisory_lock($1) AS got", [LOCK_KEY])).rows[0].got;
}

export async function unlock(client) {
  await client.query("SELECT pg_advisory_unlock($1)", [LOCK_KEY]);
}

/**
 * The lowest slot any configured pool is complete through, or null while some pool has no progress yet.
 * @param {{ pool: string, complete_through: number, complete_time: number | null }[]} progress
 * @param {string[]} pools every configured pool
 */
export function lowestComplete(progress, pools) {
  const by = new Map(progress.map((p) => [p.pool, p]));
  let low = null;
  for (const pool of pools) {
    const p = by.get(pool);
    if (!p) return null;
    if (low === null || p.complete_through < low.complete_through) low = p;
  }
  return low && { slot: low.complete_through, blockTime: low.complete_time };
}

/**
 * One chunk of one pool, written in one database transaction: its rows, the pool's progress and indexed_through.
 * `ops` is the store's set of primitives inside that transaction.
 * @param {{ insertActions(rows: object[]): Promise<void>, insertUnresolved(rows: object[]): Promise<void>, getProgress(pool: string): Promise<any>, setProgress(p: object): Promise<void>, listProgress(): Promise<any[]>, indexedThrough(): Promise<number>, setIndexedThrough(slot: number, blockTime: number | null): Promise<void> }} ops
 * @param {{ pool: string, rows: object[], unresolved?: object[], lastSignature: string | null, completeThrough: number, completeTime: number | null, pools: string[] }} chunk
 */
export async function applyChunk(ops, chunk) {
  if (chunk.rows.length) await ops.insertActions(chunk.rows);
  if (chunk.unresolved?.length) await ops.insertUnresolved(chunk.unresolved); // an action with no known sender: indexed_through passes it like any other
  const before = await ops.getProgress(chunk.pool);
  // A pool's progress only moves forward.
  const forward = !before || chunk.completeThrough >= before.complete_through;
  await ops.setProgress({
    pool: chunk.pool,
    last_signature: chunk.lastSignature ?? before?.last_signature ?? null,
    complete_through: forward ? chunk.completeThrough : before.complete_through,
    complete_time: forward ? chunk.completeTime : before.complete_time,
  });
  const low = lowestComplete(await ops.listProgress(), chunk.pools);
  // indexed_through never goes down: Civitas has already read up to it.
  if (low && low.slot > (await ops.indexedThrough())) await ops.setIndexedThrough(low.slot, low.blockTime);
}

/**
 * One chunk of one extra pool (a concentrated pool or a listed open pool: migration 007), written in one database transaction: its rows and its progress. No indexed_through
 * (Civitas reads `actions`, never these rows) and no unresolved list: an action whose EVM sender cannot be determined is left out (the caller logs it).
 * @param {{ insertExtraActions(rows: object[]): Promise<void>, getExtraProgress(pool: string): Promise<any>, setExtraProgress(p: object): Promise<void> }} ops
 * @param {{ pool: string, rows: object[], lastSignature: string | null, completeThrough: number, completeTime: number | null }} chunk
 */
export async function applyExtraChunk(ops, chunk) {
  if (chunk.rows.length) await ops.insertExtraActions(chunk.rows);
  const before = await ops.getExtraProgress(chunk.pool);
  const forward = !before || chunk.completeThrough >= before.complete_through;
  await ops.setExtraProgress({
    pool: chunk.pool,
    last_signature: chunk.lastSignature ?? before?.last_signature ?? null,
    complete_through: forward ? chunk.completeThrough : before.complete_through,
    complete_time: forward ? chunk.completeTime : before.complete_time,
  });
}

export const ACTION_COLUMNS = [
  "solana_signature", "ix_index", "slot", "block_time", "pool", "lane", "kind", "trader",
  "token_a", "amount_a", "token_b", "amount_b", "lp_amount", "rubicon_tx_hash", "status",
  "usd_value", "reserve_a_after", "reserve_b_after", "tvl_usd_after", "price_estimated",
];

const COLUMNS = ACTION_COLUMNS;
const UNRESOLVED_COLUMNS = [...COLUMNS, "reason", "first_seen"];

const extraOps = (c) => ({
  async insertExtraActions(rows) {
    for (const r of rows) {
      await c.query(
        `INSERT INTO pool_actions (${COLUMNS.join(", ")}) VALUES (${COLUMNS.map((_, i) => `$${i + 1}`).join(", ")}) ON CONFLICT (solana_signature, ix_index) DO NOTHING`,
        COLUMNS.map((k) => r[k] ?? null),
      );
    }
  },
  async getExtraProgress(pool) {
    return (await c.query("SELECT pool, last_signature, complete_through::float8 AS complete_through, complete_time::float8 AS complete_time FROM pool_actions_progress WHERE pool = $1", [pool])).rows[0] ?? null;
  },
  async setExtraProgress(p) {
    await c.query(
      `INSERT INTO pool_actions_progress (pool, last_signature, complete_through, complete_time) VALUES ($1, $2, $3, $4)
       ON CONFLICT (pool) DO UPDATE SET last_signature = EXCLUDED.last_signature, complete_through = EXCLUDED.complete_through, complete_time = EXCLUDED.complete_time`,
      [p.pool, p.last_signature, p.complete_through, p.complete_time],
    );
  },
});

/** @param {import("pg").Pool} pg */
export function createPgStore(pg) {
  const insert = (c, table, columns, r) => c.query(
    `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(", ")}) ON CONFLICT (solana_signature, ix_index) DO NOTHING`,
    columns.map((k) => r[k] ?? null),
  );
  const opsOf = (c) => ({
    async insertActions(rows) {
      for (const r of rows) await insert(c, "actions", COLUMNS, r);
    },
    async insertUnresolved(rows) {
      for (const r of rows) await insert(c, "unresolved_actions", UNRESOLVED_COLUMNS, r);
    },
    async getProgress(pool) {
      return (await c.query("SELECT pool, last_signature, complete_through::float8 AS complete_through, complete_time::float8 AS complete_time FROM pool_progress WHERE pool = $1", [pool])).rows[0] ?? null;
    },
    async setProgress(p) {
      await c.query(
        `INSERT INTO pool_progress (pool, last_signature, complete_through, complete_time) VALUES ($1, $2, $3, $4)
         ON CONFLICT (pool) DO UPDATE SET last_signature = EXCLUDED.last_signature, complete_through = EXCLUDED.complete_through, complete_time = EXCLUDED.complete_time`,
        [p.pool, p.last_signature, p.complete_through, p.complete_time],
      );
    },
    async listProgress() {
      return (await c.query("SELECT pool, complete_through::float8 AS complete_through, complete_time::float8 AS complete_time FROM pool_progress")).rows;
    },
    async indexedThrough() {
      return Number((await c.query("SELECT slot FROM indexed_through LIMIT 1")).rows[0].slot);
    },
    async setIndexedThrough(slot, blockTime) {
      await c.query("UPDATE indexed_through SET slot = $1, block_time = $2", [slot, blockTime]);
    },
  });
  return {
    /** The site's pool accounts (migration 004), all rows in one transaction: a reader never sees half a pass. */
    async writePoolAccounts(rows) {
      const c = await pg.connect();
      try {
        await c.query("BEGIN");
        for (const r of rows) {
          await c.query(
            `INSERT INTO pool_accounts (address, data, slot, read_at) VALUES ($1, $2, $3, $4)
             ON CONFLICT (address) DO UPDATE SET data = EXCLUDED.data, slot = EXCLUDED.slot, read_at = EXCLUDED.read_at`,
            [r.address, r.data, r.slot, r.read_at],
          );
        }
        await c.query("COMMIT");
      } catch (e) {
        await c.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        c.release();
      }
    },
    /** The reserves a pool had after its latest successful recorded action (the spot price source of a named pool, lib/poolPrice.mjs), or null. */
    async latestReserves(pool) {
      const r = (await pg.query(
        `SELECT reserve_a_after::text AS reserve_a, reserve_b_after::text AS reserve_b FROM actions
         WHERE pool = $1 AND status = 'success' AND reserve_a_after IS NOT NULL AND reserve_b_after IS NOT NULL ORDER BY block_time DESC, slot DESC, ix_index DESC LIMIT 1`,
        [pool],
      )).rows[0];
      return r ? { reserveA: r.reserve_a, reserveB: r.reserve_b } : null;
    },
    /** The addresses of the open pools already stored for one cluster and dex program (migration 005), ok or refused. */
    async openPoolAddresses(cluster, program) {
      return (await pg.query("SELECT address FROM open_pools WHERE cluster = $1 AND program = $2", [cluster, program])).rows.map((r) => r.address);
    },
    /** Stores discovered pools, one transaction. A pool already stored is left as it is: a pool is checked once. */
    async insertOpenPools(rows) {
      const c = await pg.connect();
      try {
        await c.query("BEGIN");
        for (const r of rows) {
          await c.query(
            `INSERT INTO open_pools (cluster, address, program, mint_a, mint_b, fee_bps, creator, first_seen_slot, ok, routable, why)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT (cluster, address) DO NOTHING`,
            [r.cluster, r.address, r.program, r.mint_a, r.mint_b, r.fee_bps, r.creator, r.first_seen_slot, r.ok, r.routable, r.why],
          );
        }
        await c.query("COMMIT");
      } catch (e) {
        await c.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        c.release();
      }
    },
    /** The checked (ok) open pools of one cluster and dex program, as the listing reads them (migration 005). */
    async openPoolsOk(cluster, program) {
      return (await pg.query("SELECT address, mint_a, mint_b, fee_bps, routable FROM open_pools WHERE cluster = $1 AND program = $2 AND ok", [cluster, program])).rows;
    },
    /**
     * The open pools of one chain the site lists by default (status 'listed', not hidden), with the token program of each mint: the pools whose
     * four accounts join the indexer's 3-s read, so the site serves their reserves from pool_accounts.
     */
    async openListedPools(chainId, cluster, program) {
      return (await pg.query(
        `SELECT p.address, p.mint_a, p.mint_b, p.fee_bps, ta.token_program AS tp_a, tb.token_program AS tp_b
         FROM open_listing l
         JOIN open_pools p ON p.address = l.address AND p.cluster = $2 AND p.program = $3 AND p.ok AND p.routable
         JOIN open_tokens ta ON ta.chain_id = l.chain_id AND ta.mint = p.mint_a
         JOIN open_tokens tb ON tb.chain_id = l.chain_id AND tb.mint = p.mint_b
         WHERE l.chain_id = $1 AND l.status = 'listed' AND l.listed AND NOT l.hidden
         ORDER BY p.address`,
        [chainId, cluster, program],
      )).rows;
    },
    /** What is known of the tokens of one chain (migration 005/006); checked_at as a number. */
    async openTokens(chainId) {
      const rows = (await pg.query("SELECT chain_id, mint, decimals, token_program, symbol, name, source, verified, lookalike_of, checked_at FROM open_tokens WHERE chain_id = $1", [chainId])).rows;
      return rows.map((r) => ({ ...r, checked_at: Number(r.checked_at) }));
    },
    /** Stores resolved tokens, one transaction; a token already stored is replaced (a re-check). */
    async upsertOpenTokens(rows) {
      const c = await pg.connect();
      try {
        await c.query("BEGIN");
        for (const r of rows) {
          await c.query(
            `INSERT INTO open_tokens (chain_id, mint, decimals, token_program, symbol, name, source, verified, lookalike_of, checked_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             ON CONFLICT (chain_id, mint) DO UPDATE SET decimals = EXCLUDED.decimals, token_program = EXCLUDED.token_program, symbol = EXCLUDED.symbol,
               name = EXCLUDED.name, source = EXCLUDED.source, verified = EXCLUDED.verified, lookalike_of = EXCLUDED.lookalike_of, checked_at = EXCLUDED.checked_at`,
            [r.chain_id, r.mint, r.decimals, r.token_program, r.symbol, r.name, r.source, r.verified, r.lookalike_of, r.checked_at],
          );
        }
        await c.query("COMMIT");
      } catch (e) {
        await c.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        c.release();
      }
    },
    /** The pools of one chain the operator has hidden (open_listing.hidden). */
    async openListingHidden(chainId) {
      return (await pg.query("SELECT address FROM open_listing WHERE chain_id = $1 AND hidden", [chainId])).rows.map((r) => r.address);
    },
    /**
     * Writes the listing of one chain, one transaction. The indexer never writes `hidden`: a hidden pool stays hidden (status and reason
     * follow the flag, listed is false) even if the row says listed, so the operator's flag wins whatever the pass computed.
     */
    async upsertOpenListing(rows) {
      const c = await pg.connect();
      try {
        await c.query("BEGIN");
        for (const r of rows) {
          await c.query(
            `INSERT INTO open_listing (chain_id, address, tvl_usd, listed, hidden, status, reason, updated_at)
             VALUES ($1, $2, $3, $4, FALSE, $5, $6, $7)
             ON CONFLICT (chain_id, address) DO UPDATE SET tvl_usd = EXCLUDED.tvl_usd, updated_at = EXCLUDED.updated_at,
               listed = EXCLUDED.listed AND NOT open_listing.hidden,
               status = CASE WHEN open_listing.hidden THEN 'hidden' ELSE EXCLUDED.status END,
               reason = CASE WHEN open_listing.hidden THEN 'hidden by the operator' ELSE EXCLUDED.reason END`,
            [r.chain_id, r.address, r.tvl_usd, r.listed, r.status, r.reason, r.updated_at],
          );
        }
        await c.query("COMMIT");
      } catch (e) {
        await c.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        c.release();
      }
    },
    /**
     * The listed open pools of one chain, for the pools of one dex or concentrated program, with what the indexer needs to follow them (migration 007's pool set):
     * mints, fee, token programs and decimals. The listing rule is openListedPools' (status 'listed', not hidden).
     */
    async openListedForIndex(chainId, cluster, program) {
      return (await pg.query(
        `SELECT p.address, p.mint_a, p.mint_b, p.fee_bps, ta.token_program AS tp_a, tb.token_program AS tp_b, ta.decimals AS dec_a, tb.decimals AS dec_b
         FROM open_listing l
         JOIN open_pools p ON p.address = l.address AND p.cluster = $2 AND p.program = $3 AND p.ok AND p.routable
         JOIN open_tokens ta ON ta.chain_id = l.chain_id AND ta.mint = p.mint_a
         JOIN open_tokens tb ON tb.chain_id = l.chain_id AND tb.mint = p.mint_b
         WHERE l.chain_id = $1 AND l.status = 'listed' AND l.listed AND NOT l.hidden
         ORDER BY p.address`,
        [chainId, cluster, program],
      )).rows.map((r) => ({ ...r, dec_a: r.dec_a == null ? null : Number(r.dec_a), dec_b: r.dec_b == null ? null : Number(r.dec_b), fee_bps: Number(r.fee_bps) }));
    },
    /** The store the extra pools are read into (migration 007): syncPool's own interface (getProgress, write) over pool_actions and pool_actions_progress. */
    extra: {
      async getProgress(pool) {
        return extraOps(pg).getExtraProgress(pool);
      },
      async write(chunk) {
        const c = await pg.connect();
        try {
          await c.query("BEGIN");
          await applyExtraChunk(extraOps(c), chunk);
          await c.query("COMMIT");
        } catch (e) {
          await c.query("ROLLBACK").catch(() => {});
          throw e;
        } finally {
          c.release();
        }
      },
    },
    async getProgress(pool) {
      return opsOf(pg).getProgress(pool);
    },
    /** Every pool's progress and indexed_through, read once at start. */
    async startState() {
      const ops = opsOf(pg);
      return { progress: await ops.listProgress(), through: await ops.indexedThrough() };
    },
    async write(chunk) {
      const c = await pg.connect();
      try {
        await c.query("BEGIN");
        await applyChunk(opsOf(c), chunk);
        await c.query("COMMIT");
      } catch (e) {
        await c.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        c.release();
      }
    },
  };
}

/**
 * Configured pools that have no progress row although indexed_through has already moved: whatever the indexer finds for
 * them below that slot is written, but Civitas has read past it and never sees it. Only a pool listed before it exists on
 * chain avoids this.
 * @param {{ pool: string }[]} progress
 * @param {string[]} configured
 * @param {number} through indexed_through.slot
 */
export function poolsAddedLate(progress, configured, through) {
  if (!(through > 0)) return [];
  const known = new Set(progress.map((p) => p.pool));
  return configured.filter((p) => !known.has(p));
}

/** The same interface in memory. `actions` is keyed by "signature:ix_index" like the primary key. */
export function createMemoryStore() {
  const s = { actions: new Map(), unresolved: new Map(), progress: new Map(), openPools: new Map(), openTokens: new Map(), openListing: new Map(), extraActions: new Map(), extraProgress: new Map(), through: { slot: 0, block_time: null }, writes: 0 };
  const ops = {
    async insertActions(rows) { for (const r of rows) { const k = `${r.solana_signature}:${r.ix_index}`; if (!s.actions.has(k)) s.actions.set(k, { ...r }); } },
    async insertUnresolved(rows) { for (const r of rows) { const k = `${r.solana_signature}:${r.ix_index}`; if (!s.unresolved.has(k)) s.unresolved.set(k, { ...r }); } },
    async getProgress(pool) { return s.progress.get(pool) ?? null; },
    async setProgress(p) { s.progress.set(p.pool, { ...p }); },
    async listProgress() { return [...s.progress.values()]; },
    async indexedThrough() { return s.through.slot; },
    async setIndexedThrough(slot, blockTime) { s.through = { slot, block_time: blockTime }; },
  };
  const extraMem = {
    async insertExtraActions(rows) { for (const r of rows) { const k = `${r.solana_signature}:${r.ix_index}`; if (!s.extraActions.has(k)) s.extraActions.set(k, { ...r }); } },
    async getExtraProgress(pool) { return s.extraProgress.get(pool) ?? null; },
    async setExtraProgress(p) { s.extraProgress.set(p.pool, { ...p }); },
  };
  return {
    state: s,
    getProgress: ops.getProgress,
    extra: {
      getProgress: extraMem.getExtraProgress,
      async write(chunk) { s.writes++; await applyExtraChunk(extraMem, chunk); },
    },
    async openListedForIndex(chainId, cluster, program) {
      const out = [];
      for (const l of s.openListing.values()) {
        if (l.chain_id !== chainId || l.status !== "listed" || !l.listed || l.hidden) continue;
        const p = s.openPools.get(`${cluster}|${l.address}`);
        const ta = p && s.openTokens.get(`${chainId}|${p.mint_a}`), tb = p && s.openTokens.get(`${chainId}|${p.mint_b}`);
        if (!p || p.program !== program || !p.ok || !p.routable || !ta || !tb) continue;
        out.push({ address: p.address, mint_a: p.mint_a, mint_b: p.mint_b, fee_bps: p.fee_bps, tp_a: ta.token_program, tp_b: tb.token_program, dec_a: ta.decimals, dec_b: tb.decimals });
      }
      return out.sort((x, y) => (x.address < y.address ? -1 : 1));
    },
    async latestReserves(pool) {
      const rows = [...s.actions.values()].filter((r) => r.pool === pool && r.status === "success" && r.reserve_a_after != null && r.reserve_b_after != null);
      const r = rows.sort((x, y) => y.block_time - x.block_time || y.slot - x.slot || y.ix_index - x.ix_index)[0];
      return r ? { reserveA: String(r.reserve_a_after), reserveB: String(r.reserve_b_after) } : null;
    },
    async openPoolAddresses(cluster, program) { return [...s.openPools.values()].filter((r) => r.cluster === cluster && r.program === program).map((r) => r.address); },
    async insertOpenPools(rows) { for (const r of rows) { const k = `${r.cluster}|${r.address}`; if (!s.openPools.has(k)) s.openPools.set(k, { ...r }); } },
    async openPoolsOk(cluster, program) { return [...s.openPools.values()].filter((r) => r.cluster === cluster && r.program === program && r.ok).map((r) => ({ address: r.address, mint_a: r.mint_a, mint_b: r.mint_b, fee_bps: r.fee_bps, routable: r.routable })); },
    async openListedPools(chainId, cluster, program) {
      const out = [];
      for (const l of s.openListing.values()) {
        if (l.chain_id !== chainId || l.status !== "listed" || !l.listed || l.hidden) continue;
        const p = s.openPools.get(`${cluster}|${l.address}`);
        const ta = p && s.openTokens.get(`${chainId}|${p.mint_a}`), tb = p && s.openTokens.get(`${chainId}|${p.mint_b}`);
        if (!p || p.program !== program || !p.ok || !p.routable || !ta || !tb) continue;
        out.push({ address: p.address, mint_a: p.mint_a, mint_b: p.mint_b, fee_bps: p.fee_bps, tp_a: ta.token_program, tp_b: tb.token_program });
      }
      return out.sort((x, y) => (x.address < y.address ? -1 : 1));
    },
    async openTokens(chainId) { return [...s.openTokens.values()].filter((r) => r.chain_id === chainId).map((r) => ({ ...r })); },
    async upsertOpenTokens(rows) { for (const r of rows) s.openTokens.set(`${r.chain_id}|${r.mint}`, { ...r }); },
    async openListingHidden(chainId) { return [...s.openListing.values()].filter((r) => r.chain_id === chainId && r.hidden).map((r) => r.address); },
    async upsertOpenListing(rows) {
      for (const r of rows) {
        const k = `${r.chain_id}|${r.address}`;
        const hidden = s.openListing.get(k)?.hidden === true; // like the SQL: the flag is never written here and always wins
        s.openListing.set(k, { ...r, hidden, listed: r.listed && !hidden, status: hidden ? "hidden" : r.status, reason: hidden ? "hidden by the operator" : r.reason });
      }
    },
    async write(chunk) { s.writes++; await applyChunk(ops, chunk); },
  };
}

/** Applies every .sql file in `dir` that has not been applied yet. Each file runs in its own transaction. */
export async function runMigrations(pg, dir) {
  await pg.query("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())");
  const done = new Set((await pg.query("SELECT name FROM schema_migrations")).rows.map((r) => r.name));
  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  const applied = [];
  for (const f of files) {
    if (done.has(f)) continue;
    const c = await pg.connect();
    try {
      await c.query("BEGIN");
      await c.query(await readFile(path.join(dir, f), "utf8"));
      await c.query("INSERT INTO schema_migrations (name) VALUES ($1)", [f]);
      await c.query("COMMIT");
      applied.push(f);
    } catch (e) {
      await c.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  }
  return applied;
}
