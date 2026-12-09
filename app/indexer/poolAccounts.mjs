// poolAccounts.mjs: the one reader of the site's pool accounts ("read once and share"). Every few seconds it reads every pool
// account of the served chains (tiers, CLMM pools with their vaults and tick arrays, the farm) through the indexer's rpc (Helius only, indexer/rpc.mjs)
// and writes them to the pool_accounts table; every site copy serves pool data from that table and never from the chain.
import { chainPoolKeyGroups, chunkGroups, MAX_KEYS_PER_READ } from "../lib/server/poolSnapshot.mjs";
import { scrubUrls } from "../lib/server/solanaRpc.mjs";

const LOG_EVERY_MS = 60_000;

/**
 * @param {object} opts
 * @param {readonly object[]} opts.chains the served chain entries
 * @param {(chain: object) => { multipleAccounts(keys: string[]): Promise<{ slot: number, accounts: (Uint8Array | null)[] }> }} opts.rpcFor
 * @param {(rows: { address: string, data: Uint8Array | null, slot: number, read_at: number }[]) => Promise<void>} opts.write all rows in one transaction
 * @param {(chain: object) => Promise<string[][]>} [opts.extraGroups] accounts to read besides the configured ones, asked every pass, one group per pool (the listed open pools,
 *   openListing.mjs openListedGroups); a group is read in one call. Absent (the open-pools switch off): only the configured accounts, as before. A failure is logged
 *   once a minute and the configured accounts are still read.
 * @param {number} [opts.intervalMs]
 * @param {() => number} [opts.now]
 * @param {(line: string) => void} [opts.log]
 */
export function createPoolAccountsLoop({ chains, rpcFor, write, extraGroups, intervalMs = 3000, now = Date.now, log = () => {} }) {
  // Chains on one Solana RPC share one read: the union of their accounts, each once.
  const byRpc = new Map();
  for (const chain of chains) {
    const g = byRpc.get(chain.solanaRpc) ?? byRpc.set(chain.solanaRpc, { rpc: rpcFor(chain), chains: [], groups: [] }).get(chain.solanaRpc);
    g.chains.push(chain);
    g.groups.push(...chainPoolKeyGroups(chain));
  }
  const onSplit = (grp) => log(`pool accounts: ${grp[0]} with its accounts is ${grp.length} keys, more than one read, so they may come from different slots`);
  const groups = [...byRpc.values()].map((g) => ({ rpc: g.rpc, chains: g.chains, base: g.groups, parts: chunkGroups(g.groups, MAX_KEYS_PER_READ, onSplit), failing: false, lastLogged: -Infinity, extraLogged: -Infinity }));

  /** The reads of one pass: the configured accounts plus the extra groups of the moment, packed into reads that never split a group. */
  async function partsOf(g) {
    if (!extraGroups) return g.parts;
    try {
      const extra = [];
      for (const chain of g.chains) extra.push(...(await extraGroups(chain)));
      return extra.length === 0 ? g.parts : chunkGroups([...g.base, ...extra], MAX_KEYS_PER_READ, onSplit);
    } catch (e) {
      const t = now();
      if (t - g.extraLogged >= LOG_EVERY_MS) {
        g.extraLogged = t;
        log(`pool accounts: the open pools' accounts could not be listed, reading the configured ones only: ${scrubUrls(e instanceof Error ? e.message : String(e)).slice(0, 300)}`);
      }
      return g.parts;
    }
  }

  async function readGroup(g) {
    try {
      const parts = await partsOf(g);
      if (parts.length === 0) return; // nothing configured and nothing listed
      const answers = await Promise.all(parts.map((p) => g.rpc.multipleAccounts(p)));
      const readAt = now(); // after the reads landed; the same for the whole group
      const rows = [];
      parts.forEach((p, i) => p.forEach((address, j) => rows.push({ address, data: answers[i].accounts[j], slot: answers[i].slot, read_at: readAt })));
      await write(rows);
      if (g.failing) { g.failing = false; log("pool accounts: reading again"); }
    } catch (e) {
      g.failing = true;
      const t = now();
      if (t - g.lastLogged >= LOG_EVERY_MS) {
        g.lastLogged = t;
        log(`pool accounts: read failed, nothing written: ${scrubUrls(e instanceof Error ? e.message : String(e)).slice(0, 300)}`);
      }
    }
  }

  /** One pass over every group. Never throws. */
  async function pass() {
    for (const g of groups) if (g.parts.length > 0 || extraGroups) await readGroup(g);
  }

  let running = false;
  let wake = null;
  const sleep = (ms) => new Promise((resolve) => {
    const t = setTimeout(done, ms);
    function done() { clearTimeout(t); wake = null; resolve(); }
    wake = done;
  });

  /** Runs one pass at a time until stop(): sleep intervalMs minus the pass time. */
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
