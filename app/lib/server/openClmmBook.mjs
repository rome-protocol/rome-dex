// openClmmBook.mjs: the site's view of the CONCENTRATED pools anyone creates, read from the DATABASE only (the indexer is the one reader of the chain: indexer/openClmm.mjs
// finds and checks them, indexer/openListing.mjs with kind "clmm" decides the listing). The tables are the simple pools' (open_pools, open_tokens, open_listing); a concentrated
// pool is the row whose program is the chain's CLMM program, so every query here is bound to that program and never meets a simple pool.
// A row carries the same names a simple open pool's row does (mintA / mintB, symbolA / symbolB, tokenA / tokenB, tier, bps, listing, creator, swapState = the pool address), so the
// screens' tags, listing text and creator match work on it unchanged, plus kind "clmm", the pool's feePips / tickSpacing and its two vaults.
//   - listed: status 'listed' (served by default).  - unlisted: served only on request (?all=1), a page at a time.  - hidden: never served (the SQL leaves them out and every row is checked again here).
// With the open-pools switch off nothing here is asked. No Next.js imports: the query is passed in.
import { clmmVaults, tierForFee } from "../clmmOpen.mjs";
import { configuredMintSymbols, configuredTokenList } from "../priceByMint.mjs";
import { DEFAULT_FLOOR_USD } from "../listingProgress.mjs";
import { BOOK_TTL_MS, normalisePage, openCreator, openPoolKey, openPoolsServing, POOL_COLUMNS, POOL_JOINS, tierLabel, tokenFacts, UNLISTED_PAGE_DEFAULT, CREATOR_POOLS_MAX } from "./openBook.mjs";

export { openPoolsServing };
/** At most this many addresses in one ?pools= lookup (the Positions page asks for the pools a wallet holds positions in). */
export const CLMM_ADDRESSES_MAX = 20;
const CACHED_PAGES = 100;
const CACHED_LOOKUPS = 200;
const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const LISTED_SQL = `SELECT ${POOL_COLUMNS} ${POOL_JOINS}
  WHERE l.chain_id = $1 AND l.status = 'listed' AND l.listed AND NOT l.hidden
  ORDER BY l.tvl_usd DESC NULLS LAST, p.address`;
const UNLISTED_SQL = `SELECT ${POOL_COLUMNS}, count(*) OVER () AS total ${POOL_JOINS}
  WHERE l.chain_id = $1 AND l.status = 'unlisted' AND NOT l.hidden
  ORDER BY l.tvl_usd DESC NULLS LAST, p.address
  LIMIT $4 OFFSET $5`;
const BY_CREATOR_SQL = `SELECT ${POOL_COLUMNS} ${POOL_JOINS}
  WHERE l.chain_id = $1 AND l.status IN ('listed', 'unlisted') AND NOT l.hidden AND p.creator = $4
  ORDER BY l.tvl_usd DESC NULLS LAST, p.address
  LIMIT ${CREATOR_POOLS_MAX}`;
const BY_ADDRESS_SQL = `SELECT ${POOL_COLUMNS} ${POOL_JOINS}
  WHERE l.chain_id = $1 AND l.status IN ('listed', 'unlisted') AND NOT l.hidden AND p.address = ANY($4)`;

/** "listed" or "unlisted" (a row the book serves is never hidden). */
export const clmmRowStatus = (row) => (row.listed ? "listed" : "unlisted");

/** ?pools=<a>,<b>...: the valid addresses, each once; more than CLMM_ADDRESSES_MAX is refused (`tooMany`, none). */
export function clmmAddressList(params) {
  const seen = new Set();
  for (const a of String(params.get("pools") ?? "").split(",")) if (BASE58_ADDRESS.test(a)) seen.add(a);
  return seen.size > CLMM_ADDRESSES_MAX ? { addresses: [], tooMany: true } : { addresses: [...seen], tooMany: false };
}

/**
 * What /api/clmm-pools is asked. `include`: only with the switch on (on, or a team rollout) and one of open=1 (the listed pools), all=1 (a page of the unlisted ones, `limit` and `offset`),
 * pool= / pools= (the pools at those addresses, listed or not) or creator= (every pool one creator made).
 * @returns {{ include: boolean, all?: boolean, limit?: number, offset?: number, addresses?: string[], tooMany?: boolean, creator?: string }}
 */
export function openClmmRequest(mode, params) {
  if (mode === "off") return { include: false };
  const all = params.get("all") === "1";
  const one = openPoolKey(params);
  const list = params.has("pools") ? clmmAddressList(params) : null;
  const creator = params.has("creator") ? openCreator(params) : null;
  if (!(all || params.get("open") === "1" || one || list || creator)) return { include: false };
  const addresses = [...new Set([...(one ? [one] : []), ...(list?.addresses ?? [])])];
  return {
    include: true, all, ...normalisePage({ limit: params.get("limit"), offset: params.get("offset") }),
    ...(addresses.length > 0 ? { addresses } : {}), ...(list?.tooMany ? { tooMany: true } : {}), ...(creator ? { creator } : {}),
  };
}

const chainKey = (cfg) => (cfg?.clmm?.program && cfg.solanaCluster ? { chainId: String(cfg.chainId), cluster: cfg.solanaCluster, program: cfg.clmm.program } : null);

/** @returns {Record<string, any> | null} the row, or null when it must not be served. */
function buildRow(cfg, r, { configured, configuredPools, list, want }) {
  if (r.hidden === true || r.status === "hidden") return null;
  if (configuredPools.has(r.address)) return null; // a configured pool is not an open pool
  const feePips = Number(r.fee_bps) * 100;
  const tier = tierForFee(feePips);
  if (!tier) return null; // the indexer stores only table pools as ok; a row that says otherwise is not served
  const listed = r.status === "listed";
  if (want !== "any" && r.status !== want) return null;
  const tokenA = tokenFacts(r.mint_a, { sym: r.sym_a, name: r.name_a, dec: r.dec_a, tp: r.tp_a, ver: r.ver_a, look: r.look_a }, configured, list);
  const tokenB = tokenFacts(r.mint_b, { sym: r.sym_b, name: r.name_b, dec: r.dec_b, tp: r.tp_b, ver: r.ver_b, look: r.look_b }, configured, list);
  const v = clmmVaults(r.address, r.mint_a, r.mint_b);
  return {
    kind: "clmm", source: "open", pool: r.address, swapState: r.address, program: r.program,
    pairId: `${r.mint_a}-${r.mint_b}`, pairName: `${tokenA.symbol} / ${tokenB.symbol}`,
    mintA: r.mint_a, mintB: r.mint_b, vaultA: v.vault0, vaultB: v.vault1, decimalsA: r.dec_a ?? null, decimalsB: r.dec_b ?? null,
    symbolA: tokenA.symbol, symbolB: tokenB.symbol, tokenA, tokenB,
    feePips, tickSpacing: tier.tickSpacing, bps: feePips / 100, tier: tierLabel(feePips / 100),
    listed, routable: true, creator: r.creator ?? null,
    listing: { status: r.status, reason: r.reason ?? null, tvlUsd: r.tvl_usd == null ? null : Number(r.tvl_usd), floorUsd: typeof cfg.openPoolFloorUsd === "number" ? cfg.openPoolFloorUsd : DEFAULT_FLOOR_USD },
  };
}

/**
 * @param {object} opts
 * @param {(text: string, params: unknown[]) => Promise<{ rows: any[] }>} opts.query
 * @param {() => number} [opts.now]
 * @param {number} [opts.ttlMs]
 * @param {(line: string) => void} [opts.log]
 */
export function createOpenClmmBook({ query, now = Date.now, ttlMs = BOOK_TTL_MS, log = () => {} }) {
  const chains = new Map(); // chain -> { at, rows, inflight, logged }
  const pages = new Map(), pageReads = new Map();
  const lookups = new Map(), lookupReads = new Map();
  const entry = (id) => chains.get(id) ?? chains.set(id, { at: -Infinity, rows: [], inflight: null, logged: false }).get(id);
  const context = (cfg, want) => ({ want, configured: configuredMintSymbols(cfg), list: configuredTokenList(cfg), configuredPools: new Set((cfg.clmm?.pools ?? []).map((p) => p.pool)) });
  const build = (cfg, rows, want) => { const ctx = context(cfg, want); return rows.map((r) => buildRow(cfg, r, ctx)).filter((r) => r !== null); };

  /** One cached, shared read keyed `ck`: callers that arrive together for the same key share one query. */
  async function cached(map, reads, ck, max, run) {
    const hit = map.get(ck);
    if (hit && now() - hit.at < ttlMs) return hit.value;
    const running = reads.get(ck);
    if (running) return running;
    const read = (async () => {
      const value = await run();
      if (map.size >= max) map.delete(map.keys().next().value);
      map.set(ck, { at: now(), value });
      return value;
    })().finally(() => { reads.delete(ck); });
    reads.set(ck, read);
    return read;
  }

  return {
    /** Loads the listed pools of a chain when the last read is older than the ttl; callers that arrive together share one read. Never throws. */
    refresh(cfg) {
      const key = chainKey(cfg);
      if (!key) return Promise.resolve();
      const e = entry(key.chainId);
      if (e.inflight) return e.inflight;
      if (now() - e.at < ttlMs) return Promise.resolve();
      e.inflight = (async () => {
        try {
          const { rows } = await query(LISTED_SQL, [key.chainId, key.cluster, key.program]);
          e.rows = build(cfg, rows, "listed");
          e.at = now();
          e.logged = false;
        } catch (err) {
          if (!e.logged) { e.logged = true; log(`open clmm pools: the database read failed, serving the last list: ${err instanceof Error ? err.message.slice(0, 120) : "error"}`); }
        }
      })().finally(() => { e.inflight = null; });
      return e.inflight;
    },
    /** The listed pools of a chain as last read (empty before the first read). */
    listed(cfg) {
      const key = chainKey(cfg);
      return key ? entry(key.chainId).rows : [];
    },
    /** One page of the unlisted, non-hidden pools: { rows, total }. */
    async unlisted(cfg, { limit = UNLISTED_PAGE_DEFAULT, offset = 0 } = {}) {
      const key = chainKey(cfg);
      if (!key) return { rows: [], total: 0 };
      const { limit: size, offset: skip } = normalisePage({ limit, offset });
      return cached(pages, pageReads, `${key.chainId}|${size}|${skip}`, CACHED_PAGES, async () => {
        const { rows } = await query(UNLISTED_SQL, [key.chainId, key.cluster, key.program, size, skip]);
        return { rows: build(cfg, rows, "unlisted"), total: rows.length > 0 ? Number(rows[0].total) : 0 };
      });
    },
    /** Every pool one creator made, listed or not, hidden never (at most CREATOR_POOLS_MAX). */
    async byCreator(cfg, creator) {
      const key = chainKey(cfg);
      if (!key || typeof creator !== "string" || !creator) return [];
      return cached(lookups, lookupReads, `c|${key.chainId}|${creator}`, CACHED_LOOKUPS, async () => build(cfg, (await query(BY_CREATOR_SQL, [key.chainId, key.cluster, key.program, creator])).rows, "any"));
    },
    /** The pools at these addresses (at most CLMM_ADDRESSES_MAX, the caller bounds it), listed or not, hidden never. */
    async byAddresses(cfg, addresses) {
      const key = chainKey(cfg);
      if (!key || !Array.isArray(addresses) || addresses.length === 0) return [];
      const list = [...new Set(addresses)].slice(0, CLMM_ADDRESSES_MAX).sort();
      return cached(lookups, lookupReads, `a|${key.chainId}|${list.join(",")}`, CACHED_LOOKUPS, async () => build(cfg, (await query(BY_ADDRESS_SQL, [key.chainId, key.cluster, key.program, list])).rows, "any"));
    },
  };
}
