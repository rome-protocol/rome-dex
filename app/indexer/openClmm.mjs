// openClmm.mjs (open pools, concentrated lane): finds the CLMM pools anyone creates and stores each one, checked, in open_pools. Same loop as the simple pass
// (indexer/openPools.mjs createOpenPoolsLoop, group kind "clmm"): same cadence, back-off and Helius-only reads.
//   - one getProgramAccounts on the CLMM program (378 bytes, initialized byte 1), addresses only
//   - each new address is read once, in batches of up to 100, and checked from its state alone (lib/clmmOpen.mjs): the PDA of its mints and fee, its vaults, and (fee, spacing)
//     in the program's tier table. A pool that fails is stored ok = false with the reason and nothing it claims. The kind of a row is its program (the CLMM program), so no migration:
//     fee_bps holds fee_pips / 100 (every tier is a whole number of bps).
//   - the pool state has no creator, so the creator is the payer of the InitPool instruction FOR THIS POOL in the oldest successful transactions of the pool address (the oldest 8,
//     oldest first: from an EVM wallet the vault setup comes before InitPool). A pool whose creation is not final yet gets no row and is read again next pass; a pool with too many
//     transactions to page back, or none of its oldest 8 holding its InitPool, is stored with a creator of null.
import { checkClmmPool, initPoolPayer } from "../lib/clmmOpen.mjs";

const MAX_KEYS_PER_READ = 100;
const SIGNATURES_PER_PAGE = 1000;
const MAX_SIGNATURE_PAGES = 3;
const OLDEST_READ = 8; // the oldest successful transactions read for the InitPool (vault setup comes first from an EVM wallet)

/**
 * One group per (Solana cluster, CLMM program) of the served chains that have a concentrated program: chains sharing both share one listing.
 * @param {readonly { solanaCluster: string, clmm?: { program?: string } }[]} chains
 * @param {(chain: object) => object} rpcFor
 */
export function openClmmGroups(chains, rpcFor) {
  const by = new Map();
  for (const chain of chains) {
    const program = chain.clmm?.program;
    if (!program || !chain.solanaCluster) continue;
    const id = `${chain.solanaCluster}|${program}`;
    if (!by.has(id)) by.set(id, { kind: "clmm", cluster: chain.solanaCluster, program, rpc: rpcFor(chain) });
  }
  return [...by.values()];
}

/**
 * The creator of the pool at `address`: the payer of the InitPool of THIS pool, found among its oldest successful transactions. From an EVM wallet the vault setup transactions
 * (which name the pool address) come first and InitPool runs as a CPI after them, so the oldest K are read oldest first and the first one holding this pool's InitPool wins.
 * @returns {Promise<{ state: "found", creator: string | null } | { state: "pending" }>} pending: the oldest transaction is not available yet, or fewer than K final transactions
 * exist and none holds the InitPool (it may not be final yet): try again later. Null only after K reads with no match.
 */
export async function creatorOf(rpc, program, address) {
  let oldest = [];
  let before;
  let exhausted = false;
  for (let page = 0; page < MAX_SIGNATURE_PAGES; page++) {
    const sigs = await rpc.signatures(address, { limit: SIGNATURES_PER_PAGE, ...(before ? { before } : {}) });
    if (!Array.isArray(sigs) || sigs.length === 0) { exhausted = true; break; }
    oldest = [...oldest, ...sigs.filter((s) => !s.err).map((s) => s.signature)].slice(-OLDEST_READ); // pages run newest -> older: an older page goes after what is kept, and the last K are the K oldest overall (newest-first order)
    before = sigs[sigs.length - 1].signature;
    if (sigs.length < SIGNATURES_PER_PAGE) { exhausted = true; break; }
  }
  if (!exhausted) return { state: "found", creator: null }; // too many transactions to reach the first ones
  if (oldest.length === 0) return { state: "pending" };
  for (const signature of [...oldest].reverse()) {
    const tx = await rpc.transaction(signature);
    if (!tx) return { state: "pending" };
    const payer = initPoolPayer(tx, program, address);
    if (payer) return { state: "found", creator: payer };
  }
  return oldest.length < OLDEST_READ ? { state: "pending" } : { state: "found", creator: null };
}

/**
 * Reads and checks the pools at `addresses` (all new): their states in batched reads, then the creator of each ok pool. An address with no account any more gets no row;
 * neither does a pool whose creation is not final yet. @returns {Promise<object[]>} open_pools rows
 */
export async function readNewClmmPools({ rpc, cluster, program, addresses }) {
  if (addresses.length === 0) return [];
  const states = new Map();
  let slot = 0;
  for (let i = 0; i < addresses.length; i += MAX_KEYS_PER_READ) {
    const part = addresses.slice(i, i + MAX_KEYS_PER_READ);
    const r = await rpc.accountsInfo(part);
    slot = Math.max(slot, r.slot);
    part.forEach((k, j) => { if (r.accounts[j]) states.set(k, r.accounts[j]); });
  }
  const rows = [];
  for (const address of addresses) {
    const state = states.get(address);
    if (!state) continue;
    const checked = checkClmmPool({ address, program, state });
    if (checked.ok) {
      const c = await creatorOf(rpc, program, address);
      if (c.state === "pending") continue;
      checked.creator = c.creator;
    }
    rows.push({ cluster, address, program, ...checked, first_seen_slot: slot });
  }
  return rows;
}
