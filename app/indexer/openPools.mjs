// openPools.mjs: finds the pools anyone creates on a dex program and records each one, checked, in the
// open_pools table (migration 005). The one reader of the chain for this ("read once and share"): the site only reads the table.
//   - every 30 s, one getProgramAccounts on the dex program through Helius (indexer/rpc.mjs), addresses only: filters are account size 308
//     and version byte 2, dataSlice length 0, so the answer is a list of addresses
//   - each address not stored yet is read once, in batches of up to 100 keys: first the state accounts, then (only for states that
//     pass a cheap check) the two mints and the destination LP account of each pool, every mint once
//   - the same derivation check lib/findPool.ts runs (poolMatchesDerivation) decides ok: the pool's address must be the PDA of the
//     mints and fee it names, and its vaults (under each mint's own token program), LP mint and authority bump must be the canonical ones.
//     A pool that fails is stored with ok = false and NOTHING it claims (no mints, fee or creator): an unverified derivation is never stored
//   - the creator is the owner of the destination LP account
//   - a group with kind "clmm" does the same for the CLMM program (indexer/openClmm.mjs): same cadence, same back-off, Helius only
// Off by default: with the open-pools switch off the loop makes no call at all. A failing or rate-limited (429) listing backs the
// group off, doubling from the interval up to 5 minutes.
import { parseFeatures } from "../lib/features.mjs";
import { checkPool, inspectState, refuse } from "../lib/openPoolCheck.mjs";
import { resolvePoolAddresses, TOKEN_PROGRAM } from "../lib/poolPda.mjs";
import { scrubUrls } from "../lib/server/solanaRpc.mjs";
import { readNewClmmPools } from "./openClmm.mjs";

export { checkPool };
export const POOL_STATE_LEN = 308; // SwapVersion::LATEST_LEN
export const SWAP_V2_VERSION_BYTE = 2;
const VERSION_FILTER_BYTES = "3"; // base58 of the single byte 2
const MAX_KEYS_PER_READ = 100;
const MAX_NEW_PER_PASS = 100;
const MAX_NEW_CLMM_PER_PASS = 25; // each stored concentrated pool also costs a signature list and a transaction read (its creator)
const MAX_BACKOFF_MS = 300_000;
const LOG_EVERY_MS = 60_000;

/** The getProgramAccounts filters: a pool state is 308 bytes and starts with version byte 2 (lib/swapState.mjs). */
export function poolAccountFilters() {
  return [{ dataSize: POOL_STATE_LEN }, { memcmp: { offset: 0, bytes: VERSION_FILTER_BYTES } }];
}

/** Whether the open-pools switch is on for anyone: "on", or a non-empty wallet list (the team rollout needs the indexer running). */
export function openPoolsEnabled(env = process.env) {
  const s = parseFeatures(env.ROME_DEX_FEATURES).states["open-pools"];
  return s === "on" || (Array.isArray(s) && s.length > 0);
}

/** The addresses of `found` that are not in `known`, each once, in the order found, at most `cap`. */
export function newAddresses(found, known, cap = Infinity) {
  const out = [];
  const seen = new Set();
  for (const a of found) {
    if (known.has(a) || seen.has(a)) continue;
    seen.add(a);
    out.push(a);
    if (out.length >= cap) break;
  }
  return out;
}

/** Reads `keys` in batches of up to 100. `minContextSlot`: an upstream that has not reached it refuses, so the read fails instead of lagging. */
async function readAll(rpc, keys, minContextSlot) {
  const found = new Map();
  let slot = 0;
  for (let i = 0; i < keys.length; i += MAX_KEYS_PER_READ) {
    const part = keys.slice(i, i + MAX_KEYS_PER_READ);
    const r = await (minContextSlot ? rpc.accountsInfo(part, { minContextSlot }) : rpc.accountsInfo(part));
    slot = Math.max(slot, r.slot);
    part.forEach((k, j) => { if (r.accounts[j]) found.set(k, r.accounts[j]); });
  }
  return { found, slot };
}

/**
 * Reads and checks the pools at `addresses` (all new). Two rounds of batched reads whatever the number of pools: the states, then the
 * mints and destination accounts of the states that passed the cheap check (at least at the slot of the first read). An address with no
 * account any more gets no row.
 * @returns {Promise<object[]>} open_pools rows
 */
export async function readNewPools({ rpc, cluster, program, addresses }) {
  if (addresses.length === 0) return [];
  const { found: states, slot } = await readAll(rpc, addresses);
  const row = (address, v) => ({ cluster, address, program, ...v, first_seen_slot: slot });
  const rows = [];
  const plausible = [];
  for (const address of addresses) {
    const state = states.get(address);
    if (!state) continue;
    const s = inspectState(address, program, state);
    if (s.reject) rows.push(row(address, refuse(s.reject)));
    else plausible.push({ address, state, destination: resolvePoolAddresses(program, s.mintA, s.mintB, s.feeBps, TOKEN_PROGRAM, TOKEN_PROGRAM).destination, s });
  }
  if (plausible.length === 0) return rows;
  const keys = [...new Set(plausible.flatMap((p) => [p.s.mintA, p.s.mintB, p.destination]))];
  // The mints are usually made in the same transaction as CreatePool: a node a slot behind the state read would say "no such mint" and the
  // pool would be refused for good (a pool is checked once). So this read must come from a node that has reached the first read's slot;
  // a lagging node fails the pass, which backs off and tries again, and nothing is stored.
  const { found: accounts } = await readAll(rpc, keys, slot);
  for (const p of plausible) {
    rows.push(row(p.address, checkPool({
      address: p.address, program, state: p.state, dest: accounts.get(p.destination) ?? null,
      mintAccountA: accounts.get(p.s.mintA) ?? null, mintAccountB: accounts.get(p.s.mintB) ?? null,
    })));
  }
  return rows;
}

/**
 * One group per (Solana cluster, dex program) of the served chains: chains that share both share one listing. A chain with no dex
 * program is skipped.
 * @param {readonly { solanaCluster: string, solanaRpc: string, dex?: { dexProgram?: string } }[]} chains
 * @param {(chain: object) => object} rpcFor
 */
export function openPoolGroups(chains, rpcFor) {
  const by = new Map();
  for (const chain of chains) {
    const program = chain.dex?.dexProgram;
    if (!program || !chain.solanaCluster) continue;
    const id = `${chain.solanaCluster}|${program}`;
    if (!by.has(id)) by.set(id, { cluster: chain.solanaCluster, program, rpc: rpcFor(chain) });
  }
  return [...by.values()];
}

/**
 * The discovery loop. One group per (cluster, dex program); chains on the same cluster and program share it.
 * @param {object} opts
 * @param {{ cluster: string, program: string, rpc: { poolAddresses(program: string): Promise<{ slot: number, addresses: string[] }>, accountsInfo(keys: string[], opts?: { minContextSlot?: number }): Promise<{ slot: number, accounts: ({ data: Uint8Array, owner: string } | null)[] }> } }[]} opts.groups
 * @param {{ openPoolAddresses(cluster: string, program: string): Promise<string[]>, insertOpenPools(rows: object[]): Promise<void> }} opts.store
 * @param {() => boolean} opts.enabled the open-pools switch; false: nothing is called or read
 */
export function createOpenPoolsLoop({ groups, store, enabled, intervalMs = 30_000, now = Date.now, log = () => {}, maxNewPerPass = MAX_NEW_PER_PASS }) {
  const states = groups.map((g) => ({
    g, known: null, fails: 0, nextAt: 0, lastLogAt: now(),
    stats: { gpa: 0, reads: 0, fresh: 0, ok: 0, refused: 0 },
  }));
  const counted = (st) => ({
    poolAddresses: (p) => { st.stats.gpa++; return st.g.kind === "clmm" ? st.g.rpc.clmmPoolAddresses(p) : st.g.rpc.poolAddresses(p); },
    accountsInfo: (k, o) => { st.stats.reads++; return st.g.rpc.accountsInfo(k, o); },
    // the creator lookup of a concentrated pool (signatures, then one transaction); counted as reads
    signatures: (a, o) => { st.stats.reads++; return st.g.rpc.signatures(a, o); },
    transaction: (s) => { st.stats.reads++; return st.g.rpc.transaction(s); },
  });
  const waitMs = (i) => (states[i].fails === 0 ? intervalMs : Math.min(intervalMs * 2 ** states[i].fails, MAX_BACKOFF_MS));

  async function passGroup(st, i) {
    const { cluster, program } = st.g;
    const rpc = counted(st);
    try {
      st.known ??= new Set(await store.openPoolAddresses(cluster, program));
      const { addresses } = await rpc.poolAddresses(program);
      const clmm = st.g.kind === "clmm";
      const fresh = newAddresses(addresses, st.known, clmm ? Math.min(maxNewPerPass, MAX_NEW_CLMM_PER_PASS) : maxNewPerPass);
      if (fresh.length > 0) {
        const rows = await (clmm ? readNewClmmPools : readNewPools)({ rpc, cluster, program, addresses: fresh });
        if (rows.length > 0) await store.insertOpenPools(rows);
        for (const r of rows) {
          st.known.add(r.address);
          st.stats.fresh++;
          if (r.ok) st.stats.ok++; else st.stats.refused++;
        }
      }
      st.fails = 0;
      st.nextAt = 0;
    } catch (e) {
      st.fails++;
      st.nextAt = now() + waitMs(i);
      log(`open pools ${cluster} ${program.slice(0, 6)}: pass failed, backing off ${waitMs(i) / 1000}s: ${scrubUrls(e instanceof Error ? e.message : String(e)).slice(0, 200)}`);
    }
    const t = now();
    if (t - st.lastLogAt >= LOG_EVERY_MS) {
      const s = st.stats;
      log(`open pools ${cluster} ${program.slice(0, 6)}: ${s.gpa} getProgramAccounts + ${s.reads} getMultipleAccounts calls in ${Math.round((t - st.lastLogAt) / 1000)}s, ${s.fresh} new (${s.ok} ok, ${s.refused} refused), ${st.known?.size ?? 0} stored`);
      st.stats = { gpa: 0, reads: 0, fresh: 0, ok: 0, refused: 0 };
      st.lastLogAt = t;
    }
  }

  /** One pass over every group. Never throws. With the switch off it does nothing at all. */
  async function pass() {
    if (!enabled()) return;
    for (let i = 0; i < states.length; i++) {
      if (now() < states[i].nextAt) continue;
      await passGroup(states[i], i);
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

  return { pass, start, stop, waitMs };
}
