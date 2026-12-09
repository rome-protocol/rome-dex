// openListing.mjs: decides which open pools the default view lists. Reads the open_pools table that
// indexer/openPools.mjs fills and writes open_tokens and open_listing (migrations 005, 006). The site only reads those tables.
//   - tokens: each mint of an ok open pool is resolved once per chain with the SAME token service the site uses (registry, then Jupiter's
//     verified list, then the mint's own metadata: lib/server/tokenService.mjs). verified = source is "registry" or "jupiter". Decimals
//     and the token program come from the mint account, read through the indexer's Helius-only rpc. Re-checked daily.
//   - TVL: the pool's reserves (vault balance minus the accrued protocol fees, as lib/swapState.mjs reservesFromVaults does) priced by MINT:
//     only a mint the chains file configures has a USD price (pricing.mjs byMint), never a symbol a token calls itself. lib/poolTvl.mjs
//     is the one TVL rule: the PRICED VALUE (a side without a price counts nothing, one priced side is never doubled, none gives no TVL). tvl_usd is that
//     priced value (the screens add "partial" when a side is unpriced), and the listing floor is tested on the same figure.
//   - listing, per chain: listed only when the pool is routable AND both tokens are verified AND both tokens are oracle-priced AND its priced value >= the chain's floor
//     (openPoolFloorUsd in chains.yaml, default $1,000). Everything else is unlisted. The operator's `hidden` flag always wins.
//     Pools the chains file already configures are not open pools here and get no row; a refused pool (ok = false) gets none either.
//   - open_listing.status is the one field the site reads: only 'listed' pools count toward Civitas points and headline TVL and volume.
//     The operator's takedown sets every column in one statement (hidden, listed, status, reason: see migration 006), and the table's
//     CHECK refuses a partial one, so status is right the moment the operator acts, not only after the next pass.
// Off by default: with the open-pools switch off the loop reads nothing, asks nothing and writes nothing.
import { decodeMint, capSymbol, capName } from "../lib/tokenMeta.mjs";
import { decodeSwapV2, lpOwnedReserves } from "../lib/swapState.mjs";
import { poolTvl, pricedValueUsd } from "../lib/poolTvl.mjs";
import { resolvePoolAddresses } from "../lib/poolPda.mjs";
import { clmmVaults } from "../lib/clmmOpen.mjs";
import { scrubUrls } from "../lib/server/solanaRpc.mjs";
import { configuredMintSymbols, isVerifiedSource, lookalikeOf } from "../lib/priceByMint.mjs";
import { poolSetRules } from "../lib/poolPrice.mjs";

export const DEFAULT_FLOOR_USD = 1000;
const MAX_KEYS_PER_READ = 100;
const POOLS_PER_READ = Math.floor(MAX_KEYS_PER_READ / 3); // state + two vaults each, kept together in one read
const CLMM_POOLS_PER_READ = MAX_KEYS_PER_READ / 2; // concentrated: the two vaults only (the pool state is not needed for the value)
const TOKEN_RECHECK_MS = 24 * 3600_000; // a verified token is asked again after a day
// A token that came back unverified is asked again sooner: a Jupiter or registry that did not answer reads as "not listed there", and
// the token service keeps that answer 10 minutes, so an hour lets a brief outage heal without making every junk token a daily call.
const UNVERIFIED_RECHECK_MS = 3600_000;
const UNVERIFIED_MISSES = 3; // hourly checks of an unverified token before it moves to the daily one
const BACKOFF_SOURCES = new Set(["none", "chain"]);
const MAX_TOKENS_PER_PASS = 50;
const IDENTITY_CONCURRENCY = 5; // identities asked at a time within a pass, so 50 lookups are not awaited one after the other
const MAX_BACKOFF_MS = 300_000;
const TOKEN_ACCOUNT_AMOUNT_OFFSET = 64;

/** Whether a token service source counts as verified: the Rome registry or Jupiter's verified list. */
export { isVerifiedSource };

/** The TVL floor in USD for a chain: its own openPoolFloorUsd, else $1,000. */
export const floorFor = (chain) => (typeof chain.openPoolFloorUsd === "number" ? chain.openPoolFloorUsd : DEFAULT_FLOOR_USD);

export { configuredMintSymbols, lookalikeOf };

const groupAddresses = new Map(); // address|token programs -> the pool's addresses: they never change, and the derivation costs CPU
/**
 * The accounts of the open pools this chain LISTS, one group per pool: [state, vault A, vault B, LP mint]. They join the indexer's 3-s read
 * (poolAccounts.mjs `extraGroups`), so the site serves their reserves from pool_accounts and reads nothing itself. Unlisted and hidden pools are not here:
 * their vaults are read only once a minute for TVL (this file's loop). Asks the database only; the chain is read by the pool accounts loop.
 * @param {{ chain: object, store: { openListedPools(chainId: string, cluster: string, program: string): Promise<{ address: string, mint_a: string, mint_b: string, fee_bps: number, tp_a: string, tp_b: string }[]> } }} o
 * @returns {Promise<string[][]>}
 */
export async function openListedGroups({ chain, store }) {
  if (!chain.dex?.dexProgram || !chain.solanaCluster) return [];
  const rows = await store.openListedPools(String(chain.chainId), chain.solanaCluster, chain.dex.dexProgram);
  return rows.map((r) => {
    const key = `${r.address}|${r.tp_a}|${r.tp_b}`;
    let a = groupAddresses.get(key);
    if (!a) {
      a = resolvePoolAddresses(chain.dex.dexProgram, r.mint_a, r.mint_b, Number(r.fee_bps), r.tp_a, r.tp_b);
      if (groupAddresses.size >= 5000) groupAddresses.delete(groupAddresses.keys().next().value);
      groupAddresses.set(key, a);
    }
    return [r.address, a.vaultA, a.vaultB, a.lpMint];
  });
}

async function readAll(rpc, keys) {
  const found = new Map();
  for (let i = 0; i < keys.length; i += MAX_KEYS_PER_READ) {
    const part = keys.slice(i, i + MAX_KEYS_PER_READ);
    const r = await rpc.accountsInfo(part);
    part.forEach((k, j) => { if (r.accounts[j]) found.set(k, r.accounts[j]); });
  }
  return found;
}

/**
 * Resolves tokens into open_tokens rows. A mint whose account is missing or is not a mint, or that the service cannot read right now
 * (it answers "unavailable"), gets no row and is tried again on a later pass. A mint the service says is not a token is stored with
 * source "none".
 * @param {{ chain: object, mints: string[], service: { identity(chain: object, mint: string): Promise<{ symbol: string, baseSymbol?: string, name: string, source: string }> }, rpc: { accountsInfo(keys: string[]): Promise<{ accounts: ({ data: Uint8Array, owner: string } | null)[] }> }, now: number }} o
 */
export async function resolveTokens({ chain, mints, service, rpc, now }) {
  if (mints.length === 0) return [];
  const accounts = await readAll(rpc, mints);
  const configured = configuredMintSymbols(chain);
  const one = async (mint) => {
    const acc = accounts.get(mint);
    const dec = acc ? decodeMint(acc.data) : null;
    if (!acc || !dec) return null;
    let id;
    try {
      id = await service.identity(chain, mint);
    } catch (e) {
      if (e?.code !== "not-a-token") return null; // unavailable (or anything else): tried again later
      id = { symbol: null, name: null, source: "none" };
    }
    // The token's OWN symbol is stored (the service's display symbol carries the look-alike suffix, which would hide the look-alike); the site applies the suffix when it shows it.
    const own = capSymbol(id.baseSymbol ?? id.symbol); // a Token-2022 metadata string can be kilobytes: stored at most 32 / 64 characters, as Jupiter's are
    return {
      chain_id: String(chain.chainId), mint, decimals: dec.decimals, token_program: acc.owner,
      symbol: own || null, name: capName(id.name) || null, source: id.source, verified: isVerifiedSource(id.source),
      lookalike_of: lookalikeOf(own, mint, configured), checked_at: now,
    };
  };
  // A few identities at a time (each may be a Jupiter lookup), not one after the other; the rows keep the order of the mints.
  const rows = [];
  for (let i = 0; i < mints.length; i += IDENTITY_CONCURRENCY) {
    for (const r of await Promise.all(mints.slice(i, i + IDENTITY_CONCURRENCY).map(one))) if (r) rows.push(r);
  }
  return rows;
}

/**
 * The listing of one open pool. Hidden wins over everything; then each reason a pool is not listed, in the order a reader would fix it.
 * `verifiedA` / `verifiedB`: true, false, or null when the token has not been read yet. `pricedUsd`: the value an oracle price backs (lib/poolTvl.mjs pricedValueUsd, never the doubled
 * estimate), a number or null. `partial`: one side has no USD price, so the pool is not listed whatever the priced side holds. `noTvl` says why `pricedUsd` is null: "reserves" (the pool's accounts were not read), "feed" (a price it needs is stale or unreadable), else no side has a USD price.
 * @returns {{ status: "listed" | "unlisted" | "hidden", listed: boolean, reason: string }}
 */
export function decideListing({ routable, verifiedA, verifiedB, pricedUsd, floorUsd, hidden, noTvl = null, partial = false }) {
  const no = (reason) => ({ status: "unlisted", listed: false, reason });
  if (hidden) return { status: "hidden", listed: false, reason: "hidden by the operator" };
  if (!routable) return no("not routable (a token is not a classic SPL token)");
  if (verifiedA == null || verifiedB == null) return no("a token is not read yet");
  if (!verifiedA || !verifiedB) return no(!verifiedA && !verifiedB ? "neither token is verified" : "a token is not verified");
  if (pricedUsd == null) {
    if (noTvl === "reserves") return no("reserves not read");
    if (noTvl === "feed") return no("price feed unavailable");
    return no("no USD price for either token");
  }
  if (partial) return no("a token has no USD price");
  if (pricedUsd < floorUsd) return no("priced value below the floor");
  return { status: "listed", listed: true, reason: "both tokens verified, priced value at or above the floor" };
}

const amountOf = (acc) => (acc && acc.data.length >= TOKEN_ACCOUNT_AMOUNT_OFFSET + 8
  ? Buffer.from(acc.data.buffer, acc.data.byteOffset, acc.data.byteLength).readBigUInt64LE(TOKEN_ACCOUNT_AMOUNT_OFFSET) : null);

/**
 * The listing loop. Each pass, per chain: resolve the tokens not yet known (or older than a day), read each pool's state and two vaults,
 * price the sides by mint, decide, and write open_tokens and open_listing.
 * @param {object} opts
 * @param {readonly object[]} opts.chains the served chain entries
 * @param {(chain: object) => { accountsInfo(keys: string[]): Promise<{ slot: number, accounts: ({ data: Uint8Array, owner: string } | null)[] }> }} opts.rpcFor Helius only (indexer/rpc.mjs)
 * @param {{ identity(chain: object, mint: string): Promise<object> }} opts.service the token service
 * @param {{ byMint(mint: string, ctx: object): Promise<number | null> }} opts.prices
 * @param {object} opts.store openPoolsOk, openTokens, upsertOpenTokens, openListingHidden, upsertOpenListing
 * @param {"simple" | "clmm"} [opts.kind] which pools this loop lists: the simple pools (default) or the concentrated ones
 * @param {() => boolean} opts.enabled the open-pools switch; false: nothing is read, asked or written
 */
export function createOpenListingLoop({ chains, rpcFor, service, prices, store, enabled, intervalMs = 60_000, now = Date.now, log = () => {}, tokenRecheckMs = TOKEN_RECHECK_MS, unverifiedRecheckMs = UNVERIFIED_RECHECK_MS, maxTokensPerPass = MAX_TOKENS_PER_PASS }) {
  // opts.kind "clmm": the same listing for the concentrated pools of the chain's CLMM program (stored by indexer/openClmm.mjs); the value is the two vault balances.
  // (Read from the options object itself: "simple" when it is not given.)
  const clmm = arguments[0].kind === "clmm";
  const programOf = (c) => (clmm ? c.clmm?.program : c.dex?.dexProgram);
  const states = chains.filter((c) => programOf(c) && c.solanaCluster).map((chain) => ({ chain, fails: 0, nextAt: 0, vaults: new Map(), misses: new Map() }));
  const waitMs = (st) => Math.min(intervalMs * 2 ** st.fails, MAX_BACKOFF_MS);

  // A token the registry and Jupiter do not name (source "none" or "chain") is asked again hourly, but only UNVERIFIED_MISSES times: after that, once a day, so a pile of
  // junk tokens is not a steady stream of Jupiter lookups. The count lives in memory: a restart gives each such token a few hourly checks again.
  const noteMiss = (st, row) => {
    if (row.verified || !BACKOFF_SOURCES.has(row.source)) st.misses.delete(row.mint);
    else st.misses.set(row.mint, (st.misses.get(row.mint) ?? 0) + 1);
  };
  const recheckAfterMs = (st, known) => (known.verified ? tokenRecheckMs : (st.misses.get(known.mint) ?? 0) >= UNVERIFIED_MISSES && BACKOFF_SOURCES.has(known.source) ? tokenRecheckMs : unverifiedRecheckMs);

  /** The two vault addresses of a pool, derived from its mints and their token programs; kept, since the derivation costs CPU. */
  function vaultsOf(st, p, tpA, tpB) {
    const key = `${p.address}|${tpA}|${tpB}`;
    let v = st.vaults.get(key);
    if (!v) {
      const r = resolvePoolAddresses(st.chain.dex.dexProgram, p.mint_a, p.mint_b, p.fee_bps, tpA, tpB);
      v = { vaultA: r.vaultA, vaultB: r.vaultB };
      st.vaults.set(key, v);
    }
    return v;
  }

  async function passChain(st) {
    const { chain } = st;
    const chainId = String(chain.chainId);
    const configured = new Set(clmm ? (chain.clmm.pools ?? []).map((p) => p.pool) : (chain.dex.tiers ?? []).map((t) => t.swapState));
    const open = (await store.openPoolsOk(chain.solanaCluster, programOf(chain))).filter((p) => !configured.has(p.address));
    if (open.length === 0) return;
    const rpc = rpcFor(chain);
    const t = now();

    // 1. tokens
    const tokens = new Map((await store.openTokens(chainId)).map((r) => [r.mint, r]));
    // Mints never read come first, then re-checks (oldest first), so the per-pass cap cannot starve a new token behind old ones.
    const unknown = new Set();
    const stale = new Map();
    for (const p of open) for (const m of [p.mint_a, p.mint_b]) {
      const known = tokens.get(m);
      if (!known) unknown.add(m);
      else if (t - known.checked_at > recheckAfterMs(st, known)) stale.set(m, known.checked_at);
    }
    const due = [...unknown, ...[...stale].sort((x, y) => x[1] - y[1]).map(([m]) => m)].slice(0, maxTokensPerPass);
    if (due.length > 0) {
      const fresh = await resolveTokens({ chain, mints: due, service, rpc, now: t });
      if (fresh.length > 0) await store.upsertOpenTokens(fresh);
      for (const r of fresh) { tokens.set(r.mint, r); noteMiss(st, r); }
    }

    // 2. reserves: state and both vaults of every pool whose tokens are known, a pool's three accounts in one read
    const readable = open.filter((p) => tokens.has(p.mint_a) && tokens.has(p.mint_b));
    const reserves = new Map();
    if (clmm) {
      for (let i = 0; i < readable.length; i += CLMM_POOLS_PER_READ) {
        const part = readable.slice(i, i + CLMM_POOLS_PER_READ).map((p) => ({ p, ...clmmVaults(p.address, p.mint_a, p.mint_b) }));
        const found = await readAll(rpc, part.flatMap(({ vault0, vault1 }) => [vault0, vault1]));
        for (const { p, vault0, vault1 } of part) {
          const a = amountOf(found.get(vault0));
          const b = amountOf(found.get(vault1));
          if (a != null && b != null) reserves.set(p.address, { reserveA: a, reserveB: b });
        }
      }
    }
    for (let i = 0; i < (clmm ? 0 : readable.length); i += POOLS_PER_READ) {
      const part = readable.slice(i, i + POOLS_PER_READ).map((p) => ({ p, ...vaultsOf(st, p, tokens.get(p.mint_a).token_program, tokens.get(p.mint_b).token_program) }));
      const found = await readAll(rpc, part.flatMap(({ p, vaultA, vaultB }) => [p.address, vaultA, vaultB]));
      for (const { p, vaultA, vaultB } of part) {
        const state = found.get(p.address);
        const decoded = state ? decodeSwapV2(state.data) : null;
        const a = amountOf(found.get(vaultA));
        const b = amountOf(found.get(vaultB));
        if (decoded && a != null && b != null) reserves.set(p.address, lpOwnedReserves({ vaultA: a, vaultB: b, feesA: decoded.protocolFeesA, feesB: decoded.protocolFeesB }));
      }
    }

    // 3. prices by mint. A feed that is stale or unreadable is no price (null), never an old one: the pools that need that mint lose their
    //    TVL and are unlisted, and the pass still writes, so one dead feed cannot freeze every other pool's status.
    const symbols = configuredMintSymbols(chain);
    const poolSet = poolSetRules(chain);
    const price = new Map();
    const feedDown = new Map();
    for (const p of readable) for (const m of [p.mint_a, p.mint_b]) {
      if (price.has(m) || !reserves.has(p.address)) continue;
      try {
        price.set(m, await prices.byMint(m, { symbols, evmRpc: chain.evmRpc, feeds: chain.oracle?.feeds ?? {}, solanaRpc: chain.solanaRpc, pythShard: chain.oracle?.pythShard, poolSet }));
      } catch (e) {
        price.set(m, null);
        feedDown.set(m, scrubUrls(e instanceof Error ? e.message : String(e)).slice(0, 120));
      }
    }
    if (feedDown.size > 0) log(`open listing ${chainId}: no price for ${[...feedDown].map(([m, why]) => `${m} (${why})`).join(", ")}; the pools that need it are unlisted this pass`);

    // 4. decide and write
    const hidden = new Set(await store.openListingHidden(chainId));
    const floorUsd = floorFor(chain);
    const rows = open.map((p) => {
      const a = tokens.get(p.mint_a);
      const b = tokens.get(p.mint_b);
      const r = reserves.get(p.address);
      const down = feedDown.has(p.mint_a) || feedDown.has(p.mint_b);
      const sides = a && b && r && !down ? [{ reserveA: r.reserveA, reserveB: r.reserveB, decimalsA: a.decimals, decimalsB: b.decimals }, price.get(p.mint_a) ?? null, price.get(p.mint_b) ?? null] : null;
      const tvl = sides ? poolTvl(...sides) : null;
      const tvlUsd = tvl ? tvl.usd : null; // the priced value: shown, and the figure the floor is tested on below
      const pricedUsd = sides ? pricedValueUsd(...sides) : null;
      const noTvl = !r ? "reserves" : down ? "feed" : null;
      const d = decideListing({ routable: p.routable, verifiedA: a ? a.verified : null, verifiedB: b ? b.verified : null, pricedUsd, floorUsd, hidden: hidden.has(p.address), noTvl, partial: tvl?.partial === true });
      return { chain_id: chainId, address: p.address, tvl_usd: tvlUsd == null ? null : tvlUsd.toFixed(6), listed: d.listed, status: d.status, reason: d.reason, updated_at: t };
    });
    await store.upsertOpenListing(rows);
    return rows;
  }

  /** One pass over every chain. Never throws. With the switch off it does nothing at all. */
  async function pass() {
    if (!enabled()) return;
    for (const st of states) {
      if (now() < st.nextAt) continue;
      try {
        await passChain(st);
        st.fails = 0;
        st.nextAt = 0;
      } catch (e) {
        st.fails++;
        st.nextAt = now() + waitMs(st);
        log(`open listing ${st.chain.chainId}: pass failed, backing off ${waitMs(st) / 1000}s: ${scrubUrls(e instanceof Error ? e.message : String(e)).slice(0, 200)}`);
      }
    }
  }

  let running = false;
  let wake = null;
  const sleep = (ms) => new Promise((resolve) => {
    const t = setTimeout(done, ms);
    function done() { clearTimeout(t); wake = null; resolve(); }
    wake = done;
  });
  function start() {
    if (running) return;
    running = true;
    void (async () => {
      while (running) {
        const began = now();
        await pass();
        if (!running) break;
        await sleep(Math.max(0, intervalMs - (now() - began)));
      }
    })();
  }
  function stop() {
    running = false;
    wake?.();
  }

  return { pass, start, stop };
}
