// openBook.mjs: the site's view of the pools anyone creates, read from the DATABASE only. The indexer is the one reader of
// the chain (indexer/openPools.mjs, openListing.mjs); this file reads what it wrote (open_pools, open_tokens, open_listing, pool_accounts) and
// shapes it like the configured tiers, so the pools list, the tiers route and the pool snapshot can treat a listed open pool as one more tier.
//   - listed:   status 'listed' (both tokens verified and oracle-priced, priced value at or above the chain's floor). Served by default. Their state is in pool_accounts
//               (the indexer's 3-s loop reads their four accounts), so the snapshot has their reserves and this file takes their fees from that state.
//   - unlisted: status 'unlisted'. Served only on request (?all=1), a page at a time, with the verification data of each token and the reason.
//               No reserves: the indexer reads their vaults for TVL only; a trade reads the pool live.
//   - hidden:   never served. The SQL leaves them out and every row is checked again here, so a row that slips through is still dropped.
// With the open-pools switch off nothing here is asked (loadOpenTiers), so the database is not read at all. No Next.js imports: the query is passed in.
import { decodeSwapV2 } from "../swapState.mjs";
import { resolvePoolAddresses, lpMintOf, TOKEN_PROGRAM } from "../poolPda.mjs";
import { parseFeatures } from "../features.mjs";
import { displaySymbol, capSymbol, capName } from "../tokenMeta.mjs";
import { configuredMintSymbols, configuredTokenList, lookalikeOf } from "../priceByMint.mjs";
import { DEFAULT_FLOOR_USD } from "../listingProgress.mjs";

export const BOOK_TTL_MS = 10_000;
export const UNLISTED_PAGE_DEFAULT = 50;
export const UNLISTED_PAGE_MAX = 200;
// "Show all" pages are asked for by offset; past this the answer is the last page that can be asked for. The page is also normalised to what the app asks for
// (normalisePage), so the cache holds about 400 distinct pages per chain at most and a caller cannot make endless distinct (uncached) queries.
export const UNLISTED_OFFSET_MAX = 10_000;
// A listed pool's stored state older than this is not served. Well under the snapshot's POOL_DATA_MAX_AGE_MS (10 s) and above the indexer's 3-s pass, so a pool the
// indexer stopped reading leaves the book before its rows are old enough to matter; the snapshot also leaves such a pool out by itself (poolSnapshot.mjs).
export const OPEN_STATE_MAX_AGE_MS = 6_000;
/** Per client and minute, the open-pools reads of /api/pools. The pages poll every 15-20 s, so this is generous for a person and a wall for a script. */
export const OPEN_POOLS_LIMIT = { max: 120, windowMs: 60_000 };
const CACHED_PAGES = 100;
const CACHED_LOOKUPS = 200;
const CACHED_ADDRESSES = 5_000;

export const POOL_COLUMNS = `p.address, p.program, p.mint_a, p.mint_b, p.fee_bps, p.creator, p.routable, l.status, l.reason, l.hidden, l.tvl_usd::float8 AS tvl_usd,
  ta.symbol AS sym_a, ta.name AS name_a, ta.decimals AS dec_a, ta.token_program AS tp_a, ta.verified AS ver_a, ta.lookalike_of AS look_a,
  tb.symbol AS sym_b, tb.name AS name_b, tb.decimals AS dec_b, tb.token_program AS tp_b, tb.verified AS ver_b, tb.lookalike_of AS look_b`;
export const POOL_JOINS = `FROM open_listing l
  JOIN open_pools p ON p.address = l.address AND p.cluster = $2 AND p.program = $3 AND p.ok
  LEFT JOIN open_tokens ta ON ta.chain_id = l.chain_id AND ta.mint = p.mint_a
  LEFT JOIN open_tokens tb ON tb.chain_id = l.chain_id AND tb.mint = p.mint_b`;

// The listed pools, best TVL first, with the state the indexer last read (for the fees).
const LISTED_SQL = `SELECT ${POOL_COLUMNS}, s.data AS state, s.read_at::float8 AS read_at ${POOL_JOINS}
  LEFT JOIN pool_accounts s ON s.address = p.address
  WHERE l.chain_id = $1 AND l.status = 'listed' AND l.listed AND NOT l.hidden
  ORDER BY l.tvl_usd DESC NULLS LAST, p.address`;
// One page of the unlisted pools (the rest of "Show all"), best TVL first, pools with no priced side last.
const UNLISTED_SQL = `SELECT ${POOL_COLUMNS}, count(*) OVER () AS total ${POOL_JOINS}
  WHERE l.chain_id = $1 AND l.status = 'unlisted' AND NOT l.hidden
  ORDER BY l.tvl_usd DESC NULLS LAST, p.address
  LIMIT $4 OFFSET $5`;
// Every open pool one creator made, listed or not (the My pools view): bounded, best TVL first.
export const CREATOR_POOLS_MAX = 200;
const BY_CREATOR_SQL = `SELECT ${POOL_COLUMNS} ${POOL_JOINS}
  WHERE l.chain_id = $1 AND l.status IN ('listed', 'unlisted') AND NOT l.hidden AND p.creator = $4
  ORDER BY l.tvl_usd DESC NULLS LAST, p.address
  LIMIT ${CREATOR_POOLS_MAX}`;
// One unlisted pool by its address: the pool page's lookup, one indexed read (p.address is the table's key) instead of a scan of the pages.
const UNLISTED_ONE_SQL = `SELECT ${POOL_COLUMNS}, 1 AS total ${POOL_JOINS}
  WHERE l.chain_id = $1 AND l.status = 'unlisted' AND NOT l.hidden AND p.address = $4
  LIMIT 1`;

/** How the open-pools switch is set for the server: "on", "team" (a list of wallets: the app knows the wallet), or "off". */
export function openPoolsServing(env = process.env) {
  const s = parseFeatures(env.ROME_DEX_FEATURES).states["open-pools"];
  if (s === "on") return "on";
  return Array.isArray(s) && s.length > 0 ? "team" : "off";
}

/**
 * The page the database is asked for: `limit` is 50 or 200 (the two sizes the app asks for: lib/openPoolsTable.mjs, lib/useOpenBook.ts), anything else is 50,
 * and `offset` is rounded down to a multiple of it and capped. So the distinct (limit, offset) keys stay few, and every one of them is cached and shared in flight.
 */
export function normalisePage({ limit, offset } = {}) {
  const size = Number(limit) === UNLISTED_PAGE_MAX ? UNLISTED_PAGE_MAX : UNLISTED_PAGE_DEFAULT;
  const n = Number(offset);
  const skip = Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), UNLISTED_OFFSET_MAX) : 0;
  return { limit: size, offset: skip - (skip % size) };
}

/**
 * What a request asks for. `include`: listed open pools join the answer, only when the request says open=1 (or all=1), with the switch on and with a team
 * rollout alike: a client that does not know open pools (and so cannot route a trade through one) never gets one in its tiers. The app sends open=1 whenever
 * the switch is on for it. `all`: the unlisted, non-hidden ones too, `limit` and `offset` page them.
 * With the switch off every flag is ignored and the answer is what it was before open pools existed. `lp` (only when ?lp= is there): the Positions page's lookup of a wallet's LP by mint.
 * `creator` (only when ?creator= holds an address): every open pool that creator made.
 * @returns {{ include: boolean, all: boolean, limit: number, offset: number, lp?: { mints: string[], tooMany: boolean }, creator?: string }}
 */
export function openRequest(mode, params) {
  const none ={ include: false, all: false, limit: 0, offset: 0 };
  if (mode === "off") return none;
  const all = params.get("all") === "1";
  const include = all || params.get("open") === "1" || params.has("lp") || params.has("creator");
  if (!include) return none;
  const lp = params.has("lp") ? openLpMints(params) : null;
  const creator = params.has("creator") ? openCreator(params) : null;
  return { include: true, all, ...normalisePage({ limit: params.get("limit"), offset: params.get("offset") }), ...(lp ? { lp } : {}), ...(creator ? { creator } : {}) };
}

/** ?creator=<address>: one base58 address (32 to 44 characters), or null: the open pools that creator made. */
export function openCreator(params) {
  const v = params.get("creator");
  return v != null && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v) ? v : null;
}

/** ?pool=<address>: one base58 address (32 to 44 characters), or null. Anything else is no lookup, so the query takes only addresses. */
export function openPoolKey(params) {
  const v = params.get("pool");
  return v != null && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v) ? v : null;
}

/** The listed open tiers of a chain for a request under `mode`; the book is not asked (and the database not read) with the switch off. */
export async function loadOpenTiers(book, cfg, mode) {
  if (mode === "off") return [];
  await book.refresh(cfg);
  return book.listed(cfg);
}

const fnv1a = (s) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h; };
/** A negative id per pool: a configured pool's id is its fee in bps, and the analytics rows are looked up by it, so an open pool must never share one. */
export const openPoolId = (address) => -1 - (fnv1a(address) % 1_000_000_000);
export const tierLabel = (bps) => `${(bps / 100).toFixed(2)}%`;

const chainKey = (cfg) => (cfg?.dex?.dexProgram && cfg.solanaCluster ? { chainId: String(cfg.chainId), cluster: cfg.solanaCluster, program: cfg.dex.dexProgram } : null);

/** What one token of a pool is, for the pool's row. A configured mint is its configured symbol; any other token is named by displaySymbol against the configured list. */
export function tokenFacts(mint, raw, configured, list) {
  const t = { ...raw, sym: capSymbol(raw.sym), name: capName(raw.name) }; // what a token calls itself is capped (32 / 64 characters), whatever the stored row holds
  const cs = configured.get(mint);
  if (cs) return { mint, symbol: cs, name: t.name ?? null, decimals: t.dec ?? null, tokenProgram: TOKEN_PROGRAM, verified: true, lookalikeOf: null, configured: true };
  const symbol = displaySymbol({ symbol: t.sym, name: t.name, mint }, list);
  return { mint, symbol, name: t.name ?? null, decimals: t.dec ?? null, tokenProgram: t.tp ?? null, verified: t.ver === true, lookalikeOf: t.look ?? lookalikeOf(t.sym, mint, configured), configured: false };
}

// Every open pool that is not hidden: the addresses only, to derive each one's LP mint (the lookup of a wallet's LP, byLp). Kept per chain for the ttl.
const ADDRESSES_SQL = `SELECT p.address ${POOL_JOINS.split("LEFT JOIN")[0]}
  WHERE l.chain_id = $1 AND l.status IN ('listed', 'unlisted') AND NOT l.hidden`;
// The rows of the pools a lookup matched, listed or not (an unlisted row has no stored state: the app reads the pool itself).
const ROWS_BY_ADDRESS_SQL = `SELECT ${POOL_COLUMNS} ${POOL_JOINS}
  WHERE l.chain_id = $1 AND l.status IN ('listed', 'unlisted') AND NOT l.hidden AND p.address = ANY($4)`;

/** The Positions page's lookup of a wallet's LP: at most this many mints per request. */
export const LP_LOOKUP_MAX = 20;
const BASE58_MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** ?lp=<mint>,<mint>...: the valid base58 mints, each once. More than LP_LOOKUP_MAX distinct mints is refused (`tooMany`, no mints). */
export function openLpMints(params) {
  const seen = new Set();
  for (const m of String(params.get("lp") ?? "").split(",")) if (BASE58_MINT.test(m)) seen.add(m);
  return seen.size > LP_LOOKUP_MAX ? { mints: [], tooMany: true } : { mints: [...seen], tooMany: false };
}

/** @returns {Record<string, any> | null} the row, or null when it must not be served. `needState`: a listed row needs its stored state (fees) and its decimals. `any`: a row of either status (a lookup by LP mint), shaped as an unlisted one (no state) but saying whether it is listed. */
function buildRow(cfg, r, { listed, derive, configured, list, configuredSwapStates, now, any = false }) {
  if (r.hidden === true || r.status === "hidden") return null; // hidden is never served, whatever the query returned
  if (!any && (listed ? r.status !== "listed" : r.status !== "unlisted")) return null;
  if (configuredSwapStates.has(r.address)) return null; // a configured pool is not an open pool
  let fees = null;
  if (listed) {
    let decoded = null;
    try { decoded = r.state ? decodeSwapV2(r.state) : null; } catch { decoded = null; }
    if (!decoded || !decoded.isInitialized || r.dec_a == null || r.dec_b == null) return null;
    // A state the indexer read long ago (a pool listed again after a pause, or one it no longer reads) is waited for, never served.
    if (r.read_at != null && now - Number(r.read_at) > OPEN_STATE_MAX_AGE_MS) return null;
    fees = { feeTradeNum: Number(decoded.fees.tradeNum), feeTradeDen: Number(decoded.fees.tradeDen), feeOwnerNum: Number(decoded.fees.ownerNum), feeOwnerDen: Number(decoded.fees.ownerDen) };
  }
  // A listed pool is classic SPL on both sides; an unlisted one only when its tokens have been read (their token program is known).
  const tpA = r.tp_a ?? (listed ? TOKEN_PROGRAM : null);
  const tpB = r.tp_b ?? (listed ? TOKEN_PROGRAM : null);
  const tokenA = tokenFacts(r.mint_a, { sym: r.sym_a, name: r.name_a, dec: r.dec_a, tp: tpA, ver: r.ver_a, look: r.look_a }, configured, list);
  const tokenB = tokenFacts(r.mint_b, { sym: r.sym_b, name: r.name_b, dec: r.dec_b, tp: tpB, ver: r.ver_b, look: r.look_b }, configured, list);
  const bps = Number(r.fee_bps);
  // The vaults, LP mint and authority are the canonical addresses of the mints (the indexer checked the stored state against them).
  const addr = tpA && tpB ? derive(cfg, r, tpA, tpB) : null;
  // A pool on a configured pair, mints in the configured order, takes that pair's id so its fee tier joins the pair, but only for a fee the pair does not have
  // yet: an open pool never takes a configured pool's (pair, tier) slot. With sorted mints and canonical addresses the pool at a configured (pair, fee) IS the
  // configured one, so an open pool of the same fee is another pool (a legacy-address twin); it stays on its own mint-keyed pair and cannot be picked for the
  // configured tier. Clients key open pools by swapState, never by tier label.
  const label = tierLabel(bps);
  const onPair = (cfg.dex.tiers ?? []).filter((t) => t.mintA === r.mint_a && t.mintB === r.mint_b);
  const slotTaken = onPair.some((t) => Number(t.bps) === bps || t.tier === label);
  const same = slotTaken ? undefined : onPair[0];
  const cfgA = configured.get(r.mint_a), cfgB = configured.get(r.mint_b);
  const pairId = same ? same.pairId ?? `${cfgA}-${cfgB}` : `${r.mint_a}-${r.mint_b}`;
  const pairName = same ? same.pairName ?? `${cfgA} / ${cfgB}` : `${tokenA.symbol} / ${tokenB.symbol}`;
  return {
    pairId, pairName, poolId: openPoolId(r.address), tier: label, bps,
    program: r.program, swapState: r.address, authority: addr?.authority ?? null,
    mintA: r.mint_a, mintB: r.mint_b, vaultA: addr?.vaultA ?? null, vaultB: addr?.vaultB ?? null, poolMint: addr?.lpMint ?? null,
    feeTradeNum: fees?.feeTradeNum ?? null, feeTradeDen: fees?.feeTradeDen ?? null, feeOwnerNum: fees?.feeOwnerNum ?? null, feeOwnerDen: fees?.feeOwnerDen ?? null,
    decimalsA: r.dec_a ?? null, decimalsB: r.dec_b ?? null,
    symbols: { A: tokenA.symbol, B: tokenB.symbol }, symbolA: tokenA.symbol, symbolB: tokenB.symbol,
    source: "open", listed: any ? r.status === "listed" : listed, routable: r.routable !== false, creator: r.creator ?? null, tokenA, tokenB,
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
export function createOpenBook({ query, now = Date.now, ttlMs = BOOK_TTL_MS, log = () => {} }) {
  /** @type {Map<string, { at: number, rows: any[], sig: string, inflight: Promise<void> | null, logged: boolean }>} */
  const chains = new Map();
  /** @type {Map<string, { at: number, answer: { rows: any[], total: number } }>} */
  const pages = new Map();
  /** @type {Map<string, Promise<{ rows: any[], total: number }>>} */
  const pageReads = new Map();
  /** @type {Map<string, { at: number, rows: any[] }>} */
  const lookups = new Map();
  /** @type {Map<string, Promise<any[]>>} */
  const lookupReads = new Map();
  /** @type {Map<string, { at: number, rows: any[] }>} */
  const creators = new Map();
  /** @type {Map<string, Promise<any[]>>} */
  const creatorReads = new Map();
  const derived = new Map();

  const derive = (cfg, r, tpA, tpB) => {
    const key = `${r.address}|${tpA}|${tpB}`;
    let v = derived.get(key);
    if (!v) {
      try { v = resolvePoolAddresses(r.program, r.mint_a, r.mint_b, Number(r.fee_bps), tpA, tpB); } catch { return null; }
      if (derived.size >= CACHED_ADDRESSES) derived.delete(derived.keys().next().value);
      derived.set(key, v);
    }
    return v;
  };
  const context = (cfg, listed) => ({
    listed, derive, now: now(), configured: configuredMintSymbols(cfg), list: configuredTokenList(cfg),
    configuredSwapStates: new Set((cfg.dex.tiers ?? []).map((t) => t.swapState)),
  });

  /** @type {Map<string, { at: number, byMint: Map<string, string> }>} chain -> LP mint -> pool address, kept for the ttl */
  const lpIndexes = new Map();
  /** @type {Map<string, Promise<Map<string, string>>>} */
  const lpIndexReads = new Map();
  const lpDerived = new Map(); // pool address -> LP mint: a pool's LP mint never changes, and the derivation costs CPU
  const lpIndex = async (cfg, key) => {
    const hit = lpIndexes.get(key.chainId);
    if (hit && now() - hit.at < ttlMs) return hit.byMint;
    const running = lpIndexReads.get(key.chainId);
    if (running) return running;
    const read = (async () => {
      const { rows } = await query(ADDRESSES_SQL, [key.chainId, key.cluster, key.program]);
      const byMint = new Map();
      for (const r of rows) {
        let m = lpDerived.get(r.address);
        if (!m) {
          try { m = lpMintOf(key.program, r.address); } catch { continue; }
          if (lpDerived.size >= CACHED_ADDRESSES * 4) lpDerived.delete(lpDerived.keys().next().value);
          lpDerived.set(r.address, m);
        }
        byMint.set(m, r.address);
      }
      lpIndexes.set(key.chainId, { at: now(), byMint });
      return byMint;
    })().finally(() => { lpIndexReads.delete(key.chainId); });
    lpIndexReads.set(key.chainId, read);
    return read;
  };

  const entry = (id) => chains.get(id) ?? chains.set(id, { at: -Infinity, rows: [], sig: "[]", inflight: null, logged: false }).get(id);

  async function load(cfg, key, e) {
    try {
      const { rows } = await query(LISTED_SQL, [key.chainId, key.cluster, key.program]);
      const ctx = context(cfg, true);
      const built = rows.map((r) => buildRow(cfg, r, ctx)).filter((r) => r !== null);
      const sig = JSON.stringify(built);
      if (sig !== e.sig) { e.rows = built; e.sig = sig; }
      e.at = now();
      e.logged = false;
    } catch (err) {
      // The last good list stays; the next call tries again. Logged once, never the connection details.
      if (!e.logged) { e.logged = true; log(`open pools: the database read failed, serving the last list: ${err instanceof Error ? err.message.slice(0, 120) : "error"}`); }
    }
  }

  return {
    /** Loads the listed pools of a chain when the last read is older than the ttl; callers that arrive together share one read. Never throws. */
    refresh(cfg) {
      const key = chainKey(cfg);
      if (!key) return Promise.resolve();
      const e = entry(key.chainId);
      if (e.inflight) return e.inflight;
      if (now() - e.at < ttlMs) return Promise.resolve();
      e.inflight = load(cfg, key, e).finally(() => { e.inflight = null; });
      return e.inflight;
    },
    /** The listed pools of a chain as last read (empty before the first read): the tiers the site adds to the configured ones. */
    listed(cfg) {
      const key = chainKey(cfg);
      return key ? entry(key.chainId).rows : [];
    },
    /** One page of the unlisted, non-hidden pools: { rows, total }. Kept for the ttl per page. */
    async unlisted(cfg, { limit = UNLISTED_PAGE_DEFAULT, offset = 0 } = {}) {
      const key = chainKey(cfg);
      if (!key) return { rows: [], total: 0 };
      const { limit: size, offset: skip } = normalisePage({ limit, offset });
      const pk = `${key.chainId}|${size}|${skip}`;
      const hit = pages.get(pk);
      if (hit && now() - hit.at < ttlMs) return hit.answer;
      // Callers that arrive together for the same page share one read (a burst after the answer expires is one query, not one per request).
      const running = pageReads.get(pk);
      if (running) return running;
      const read = (async () => {
        const { rows } = await query(UNLISTED_SQL, [key.chainId, key.cluster, key.program, size, skip]);
        const ctx = context(cfg, false);
        const answer = { rows: rows.map((r) => buildRow(cfg, r, ctx)).filter((r) => r !== null), total: rows.length > 0 ? Number(rows[0].total) : 0 };
        if (pages.size >= CACHED_PAGES) pages.delete(pages.keys().next().value);
        pages.set(pk, { at: now(), answer });
        return answer;
      })().finally(() => { pageReads.delete(pk); });
      pageReads.set(pk, read);
      return read;
    },
    /**
     * The open pools whose LP mint is one of `mints` (at most LP_LOOKUP_MAX, the caller bounds it), listed or not, hidden never: the Positions page's lookup of a wallet's
     * LP. The LP mint of every pool is derived from its address (kept for the ttl), so the rows are asked for only for the pools that matched; each row carries the mint
     * it matched on as its poolMint and no numbers (the app reads the pool itself).
     */
    async byLp(cfg, mints) {
      const key = chainKey(cfg);
      if (!key || !Array.isArray(mints) || mints.length === 0) return [];
      const index = await lpIndex(cfg, key);
      const matched = new Map(); // address -> the LP mint asked for
      for (const m of mints.slice(0, LP_LOOKUP_MAX)) { const a = index.get(m); if (a) matched.set(a, m); }
      if (matched.size === 0) return [];
      const { rows } = await query(ROWS_BY_ADDRESS_SQL, [key.chainId, key.cluster, key.program, [...matched.keys()]]);
      const ctx = { ...context(cfg, false), any: true };
      return rows.map((r) => buildRow(cfg, r, ctx)).filter((r) => r !== null).map((r) => ({ ...r, poolMint: matched.get(r.swapState) ?? r.poolMint }));
    },
    /** Every open pool one creator made, listed or not, hidden never (at most CREATOR_POOLS_MAX, best TVL first): the My pools view. Kept for the ttl per creator; callers that arrive together share one read. */
    async byCreator(cfg, creator) {
      const key = chainKey(cfg);
      if (!key || typeof creator !== "string" || !creator) return [];
      const ck = `${key.chainId}|${creator}`;
      const hit = creators.get(ck);
      if (hit && now() - hit.at < ttlMs) return hit.rows;
      const running = creatorReads.get(ck);
      if (running) return running;
      const read = (async () => {
        const { rows } = await query(BY_CREATOR_SQL, [key.chainId, key.cluster, key.program, creator]);
        const ctx = { ...context(cfg, false), any: true };
        const built = rows.map((r) => buildRow(cfg, r, ctx)).filter((r) => r !== null);
        if (creators.size >= CACHED_LOOKUPS) creators.delete(creators.keys().next().value);
        creators.set(ck, { at: now(), rows: built });
        return built;
      })().finally(() => { creatorReads.delete(ck); });
      creatorReads.set(ck, read);
      return read;
    },
    /** The unlisted, non-hidden pool at an address, as [row] or []: one query, kept for the ttl per address. */
    async unlistedOne(cfg, address) {
      const key = chainKey(cfg);
      if (!key || typeof address !== "string") return [];
      const lk = `${key.chainId}|${address}`;
      const hit = lookups.get(lk);
      if (hit && now() - hit.at < ttlMs) return hit.rows;
      // Callers that arrive together for the same address share one read, like a page.
      const running = lookupReads.get(lk);
      if (running) return running;
      const read = (async () => {
        const { rows } = await query(UNLISTED_ONE_SQL, [key.chainId, key.cluster, key.program, address]);
        const ctx = context(cfg, false);
        const built = rows.map((r) => buildRow(cfg, r, ctx)).filter((r) => r !== null);
        if (lookups.size >= CACHED_LOOKUPS) lookups.delete(lookups.keys().next().value);
        lookups.set(lk, { at: now(), rows: built });
        return built;
      })().finally(() => { lookupReads.delete(lk); });
      lookupReads.set(lk, read);
      return read;
    },
  };
}
