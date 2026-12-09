// The DEX indexer service: node indexer/main.mjs, from the same image as the site.
// It reads the instance's chains file (CHAINS_CONFIG_FILE) and, for every pool of every served chain, follows the pool's
// finalized signatures (one listing per dex program per pass, programFeed.mjs) into the Postgres `actions` table that Civitas and /api/analytics read (see sync.mjs and
// migrations/). It also reads every pool account of the served chains from Helius every 3 s into the `pool_accounts` table,
// which every site copy serves pool data from (poolAccounts.mjs). One copy runs per database: a Postgres advisory lock held
// for the life of the process. A second copy waits.
// With the "open-pools" switch on (ROME_DEX_FEATURES), it also lists the pools anyone created on each dex program every 30 s and stores
// them after a derivation check (openPools.mjs), and every 60 s resolves their tokens (registry, Jupiter verified list: the site's token
// service) and decides which are listed by default (openListing.mjs: both tokens verified and oracle-priced, priced value never the doubled estimate, at or above the chain's floor); with the
// switch off it does nothing of that and makes no extra call. The same two passes run for the concentrated pools of each chain's CLMM program (openClmm.mjs, and openListing.mjs with kind "clmm"). The four accounts of each LISTED pool join the 3-s pool accounts read, so the site
// serves them from the database. The registry is read when REGISTRY_GITHUB_APP_ID + REGISTRY_GITHUB_APP_PRIVATE_KEY
// (or REGISTRY_AUTH_TOKEN) are set, as for the site; without them only Jupiter verifies.
// Settings: ROME_DEX_DATABASE_URL (required), INDEXER_POLL_MS (pause between passes, default 5000), INDEXER_POOL_SNAPSHOT_MS
// (pause between pool account reads, default 3000), and the routed RPC's
// own SOLANA_RPC_* settings (lib/server/solanaRpc.mjs); SOLANA_RPC_PAID (Helius) is required, since its scans (getProgramAccounts) go to the hosted endpoints only; SOLANA_RPC_QUICKNODE is optional. The database URL is never logged.
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { readChains } from "../lib/chains/server.mjs";
import { fetchGatewayPrice } from "../lib/oracleGateway.mjs";
import { scrubUrls } from "../lib/server/solanaRpc.mjs";
import { buildPools, createChainFilter, createSenderLookup, evmRpcsByProgram } from "./pools.mjs";
import { createPriceSource, pricesForExtra } from "./pricing.mjs";
import { createPythReader } from "./pythPrice.mjs";
import { analyticsPoolsOn, extraPoolList, placeExtras } from "./extraPools.mjs";
import { createOpenPoolsLoop, openPoolGroups, openPoolsEnabled } from "./openPools.mjs";
import { createOpenListingLoop, openListedGroups } from "./openListing.mjs";
import { openClmmGroups } from "./openClmm.mjs";
import { tokenApi } from "../lib/server/tokenApi.mjs";
import { registryAuthFromEnv } from "../lib/server/registryAuth.mjs";
import { createPoolAccountsLoop } from "./poolAccounts.mjs";
import { createProgramFeed } from "./programFeed.mjs";
import { createIndexerRpc } from "./rpc.mjs";
import { createPgStore, poolsAddedLate, runMigrations, tryLock, unlock } from "./store.mjs";
import { syncPool } from "./sync.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const sleepers = new Set(); // a stop signal wakes every sleeper, so the process ends at once
const sleep = (ms) => new Promise((resolve) => { const t = setTimeout(done, ms); function done() { clearTimeout(t); sleepers.delete(done); resolve(); } sleepers.add(done); });
const log = (line) => console.log(`${new Date().toISOString()} [indexer] ${line}`);
const say = (e) => scrubUrls(e instanceof Error ? e.message : e).slice(0, 300);

export async function main(env = process.env) {
  const url = env.ROME_DEX_DATABASE_URL;
  if (!url) { console.error("ROME_DEX_DATABASE_URL is not set"); process.exit(1); }
  // The indexer's scans go to the hosted endpoints only, never the in-house node (lib/server/solanaRpc.mjs): without the setting it could not list pools.
  if (!env.SOLANA_RPC_PAID) { console.error("SOLANA_RPC_PAID is not set: the indexer's scans go to the hosted endpoints only, never to the in-house node"); process.exit(1); }
  const pollMs = Number(env.INDEXER_POLL_MS) > 0 ? Number(env.INDEXER_POLL_MS) : 5_000;
  const poolMs = Number(env.INDEXER_POOL_SNAPSHOT_MS) > 0 ? Number(env.INDEXER_POOL_SNAPSHOT_MS) : 3_000;
  let stop = false;
  let poolLoop = null;
  let openLoop = null;
  let listingLoop = null;
  let clmmListingLoop = null;
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { stop = true; poolLoop?.stop(); openLoop?.stop(); listingLoop?.stop(); clmmListingLoop?.stop(); [...sleepers].forEach((wake) => wake()); });

  const db = new pg.Pool({ connectionString: url, max: 4 });
  db.on("error", (e) => log(`database error: ${say(e)}`));

  // One copy per database. The lock belongs to this connection: if it drops, the lock is gone, so exit and let the supervisor restart us.
  const lockClient = await db.connect();
  lockClient.on("error", (e) => { log(`lock connection lost: ${say(e)}`); process.exit(1); });
  while (!stop && !(await tryLock(lockClient))) {
    log("another indexer holds the database lock; waiting");
    await sleep(30_000);
  }
  if (stop) return;

  const applied = await runMigrations(db, path.join(here, "migrations"));
  if (applied.length) log(`applied migrations: ${applied.join(", ")}`);

  const chains = readChains();
  const pools = buildPools(chains);
  const allPools = pools.map((p) => p.swapState);
  const store = createPgStore(db);
  const prices = createPriceSource({
    fetchPrice: fetchGatewayPrice, fetchPyth: createPythReader((ctx) => rpcFor(ctx)), latestReserves: store.latestReserves,
    onPythDown: (symbol, e) => logLimited(`pyth down ${symbol}`, `the ${symbol} Pyth push account could not be read, the adapter prices it: ${say(e)}`),
    onFeedDown: (symbol, e) => logLimited(`feed down ${symbol}`, `the ${symbol} price feed is down, rows are written estimated until it answers: ${say(e)}`),
  });
  const evmRpcs = evmRpcsByProgram(chains);
  const resolveSender = createSenderLookup(evmRpcs);
  const servesChain = createChainFilter(evmRpcs);
  const rpcs = new Map();
  const rpcFor = (p) => rpcs.get(p.solanaRpc) ?? rpcs.set(p.solanaRpc, createIndexerRpc(p.solanaRpc)).get(p.solanaRpc);
  log(`following ${pools.length} pools`);
  const state = await store.startState();
  for (const pool of poolsAddedLate(state.progress, allPools, state.through)) {
    log(`WARNING pool ${pool} has no progress but indexed_through is already at slot ${state.through}: rows below that slot are written, but Civitas has read past them and will not see them (list a pool in the chains file before it is created on chain)`);
  }

  // The site's pool accounts: started before the sync loop, so a backfill never delays them.
  // With the open-pools switch on, the four accounts of every pool the default view lists join this read (the site serves them from the table, so a
  // listed pool costs one more group per 3 s here and nothing on the site); with it off the loop reads exactly what it always read.
  poolLoop = createPoolAccountsLoop({
    chains, rpcFor, write: store.writePoolAccounts, intervalMs: poolMs, log: (line) => log(line),
    extraGroups: openPoolsEnabled(env) ? (chain) => openListedGroups({ chain, store }) : undefined,
  });
  poolLoop.start();

  // Open pools (switch "open-pools", off by default): with it off nothing below runs, so the indexer makes no new call.
  if (openPoolsEnabled(env)) {
    openLoop = createOpenPoolsLoop({ groups: [...openPoolGroups(chains, rpcFor), ...openClmmGroups(chains, rpcFor)], store, enabled: () => openPoolsEnabled(env), log: (line) => log(line) });
    openLoop.start();
    log("open-pools is on: finding pools anyone creates, every 30 s, through Helius only");
    let hasRegistry = false;
    try { hasRegistry = registryAuthFromEnv(env) != null; } catch { /* the token service logs a bad key */ }
    if (!hasRegistry) log("WARNING open-pools: no registry credentials (REGISTRY_GITHUB_APP_ID + REGISTRY_GITHUB_APP_PRIVATE_KEY): only Jupiter's verified list verifies a token, so a registry-only token stays unlisted");
    listingLoop = createOpenListingLoop({ chains, rpcFor, service: tokenApi().service, prices, store, enabled: () => openPoolsEnabled(env), log: (line) => log(line) });
    listingLoop.start();
    // The concentrated pools anyone creates (CLMM program): found by the same loop (groups of kind "clmm") and listed by the same rule, on the two vault balances.
    clmmListingLoop = createOpenListingLoop({ kind: "clmm", chains, rpcFor, service: tokenApi().service, prices, store, enabled: () => openPoolsEnabled(env), log: (line) => log(line) });
    clmmListingLoop.start();
  }

  // A stopped pool or a failing pass is logged once a minute per pool, not every pass.
  const lastLogged = new Map();
  const logLimited = (pool, line) => {
    if (Date.now() - (lastLogged.get(pool) ?? 0) <= 60_000) return;
    lastLogged.set(pool, Date.now());
    log(line);
  };
  // The pools of one dex program on one Solana RPC share one signature listing per pass (programFeed.mjs).
  const groups = new Map();
  for (const pool of pools) {
    const id = `${pool.solanaRpc}|${pool.program}`;
    if (!groups.has(id)) groups.set(id, { program: pool.program, rpc: rpcFor(pool), pools: [] });
    groups.get(id).pools.push(pool);
  }
  // Switch analytics-pools: the concentrated pools and the listed open pools join the groups of their program (migration 007: their rows go to pool_actions, never
  // `actions`). The set is read again every 30 s as pools are listed or unlisted; with the switch off nothing here runs and the indexer makes no extra call.
  const extrasOn = analyticsPoolsOn(env);
  let extrasAt = 0;
  const refreshExtras = async () => {
    if (!extrasOn || Date.now() - extrasAt < 30_000) return;
    extrasAt = Date.now();
    try {
      const extras = await extraPoolList({ chains, store, env });
      placeExtras(groups, extras, (e) => ({ program: e.program, rpc: rpcFor(e), pools: [] }));
    } catch (e) { log(`analytics pools: the pool list could not be read, keeping the last one: ${say(e)}`); }
  };
  if (extrasOn) log("analytics-pools is on: following the concentrated pools and the listed open pools into pool_actions");
  const extraPrices = { forPool: (pool) => pricesForExtra(prices, pool) };
  const feeds = new Map();
  const feedOf = (id, g) => feeds.get(id) ?? feeds.set(id, createProgramFeed({ ...g, log: (line) => logLimited(`feed ${g.program}`, scrubUrls(line)) })).get(id);
  const readPool = async (pool, ctx) => {
    if (stop) return false;
    try {
      const r = await syncPool(pool, {
        rpc: ctx.rpc, signatures: ctx.signatures, resolveSender, servesChain,
        ...(pool.extra ? { store: store.extra, prices: extraPrices, allPools: [] } : { store, prices, allPools }),
        onSkipped: (why) => log(`pool ${pool.swapState}: no row, ${scrubUrls(why)}`),
        onUnresolved: (u) => log(pool.extra
          ? `UNRESOLVED action ${u.solana_signature} ix ${u.ix_index} pool ${pool.swapState}: ${u.reason}; left out of analytics`
          : `UNRESOLVED action ${u.solana_signature} ix ${u.ix_index} pool ${pool.swapState}: ${u.reason}; written to unresolved_actions, no Civitas point`),
      });
      if (r.rows > 0) log(`pool ${pool.swapState}: ${r.rows} new rows from ${r.signatures} transactions`);
      if (r.stopped) logLimited(pool.swapState, `pool ${pool.swapState} is stopped at ${r.stopped.signature}: ${scrubUrls(r.stopped.why)}`);
      return !r.stopped;
    } catch (e) {
      logLimited(pool.swapState, `pool ${pool.swapState}: pass failed, will retry: ${say(e)}`);
      return false;
    }
  };
  while (!stop) {
    await refreshExtras();
    for (const [id, g] of groups) {
      if (stop) break;
      if (g.pools.length === 0) continue; // a concentrated program with no pool listed yet: nothing to read, no call
      await feedOf(id, g).pass(readPool);
    }
    await sleep(pollMs);
  }
  poolLoop.stop();
  openLoop?.stop();
  listingLoop?.stop();
  clmmListingLoop?.stop();
  await unlock(lockClient).catch(() => {});
  lockClient.release();
  await db.end();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => { console.error(`[indexer] fatal: ${say(e)}`); process.exit(1); });
}
