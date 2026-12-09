// programFeed.mjs: one signature listing per pass for all the pools of one dex program (instead of one per pool).
//
// A pool's signatures (getSignaturesForAddress on the pool) are exactly the transactions that have the pool among their account keys,
// and such a transaction has the dex program among its keys too. So every pass lists the PROGRAM's signatures newer than the last one
// seen (one call, hosted only: the router never sends a scan or an unlisted method to the in-house node), reads each new transaction once and gives every pool the ones that name it. syncPool then
// parses them as it always does (deps.signatures), so the rows are the ones the per-pool listing gives.
//
// Per-pool listing (syncPool's own path, the old behaviour) stays for these cases only, and a pool goes back to the feed after its
// next clean pass:
//  - a first start or a restart: nothing is anchored yet, and the pool may have history to backfill;
//  - a pool whose last pass stopped or failed: it must read again from its own last signature;
//  - a pass where the program listing or its transactions could not be read: every pool lists its own that pass.
// The feed's cursor only moves when its listing succeeded; a pool that is not at the cursor lists its own and so never misses a
// transaction. A feed serves the pools of one program: the dex program's pools, or the concentrated program's (indexer/extraPools.mjs).

const PAGE = 1000;

const keyOf = (k) => (typeof k === "string" ? k : k?.pubkey);

/** Every account key of a transaction (its own and the ones loaded from lookup tables). */
export function accountKeysOf(tx) {
  const keys = new Set((tx?.transaction?.message?.accountKeys ?? []).map(keyOf));
  for (const k of [...(tx?.meta?.loadedAddresses?.writable ?? []), ...(tx?.meta?.loadedAddresses?.readonly ?? [])]) keys.add(k);
  return keys;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

/** The indexer's RPC for one pass: the slot and every transaction are read once and shared by all the pools of the pass. */
function passRpc(rpc) {
  const once = (fn) => { let p; return (...a) => (p ??= fn(...a)); };
  const txs = new Map();
  return {
    ...rpc,
    finalized: once(() => rpc.finalized()),
    transaction: (signature) => { if (!txs.has(signature)) txs.set(signature, rpc.transaction(signature)); return txs.get(signature); },
  };
}

/**
 * @param {{ rpc: any, program: string, pools: { swapState: string }[], log?: (line: string) => void, concurrency?: number }} a
 * rpc: the indexer's RPC (rpc.mjs) of the chain these pools are on; pools: every pool of `program` on that RPC
 * @returns {{ pass: (run: (pool: object, ctx: { rpc: any, signatures?: object[] }) => Promise<boolean>) => Promise<void> }}
 *   run reads one pool (syncPool with ctx.rpc and ctx.signatures) and says whether the pass was clean (not stopped, no error)
 */
export function createProgramFeed({ rpc, program, pools, log = () => {}, concurrency = 8 }) {
  let cursor; // newest program signature seen; undefined: not anchored yet; null: the program has none
  let cursorSlot = 0; // the slot of that signature
  const joined = new Set(); // pools whose every transaction up to the cursor is written, so the feed can serve them

  async function pass(run) {
    // The pool list may change between passes (the listed open pools): a pool that was away missed the feed's transactions, so it is not joined when it comes back.
    const present = new Set(pools.map((p) => p.swapState));
    for (const key of [...joined]) if (!present.has(key)) joined.delete(key);
    const prpc = passRpc(rpc);
    let delta = null; // the program's signatures newer than the cursor, newest first
    let attributed = null; // pool swapState -> its signatures, newest first; null: could not be worked out, every pool lists its own
    try {
      const { slot } = await prpc.finalized(); // read before the listing: every transaction finalized by then is in it
      if (cursor === undefined) {
        const [newest] = await rpc.signatures(program, { minContextSlot: slot, limit: 1 }); // the anchor: nothing older is the feed's business
        cursor = newest?.signature ?? null;
        cursorSlot = newest?.slot ?? 0;
      } else {
        delta = [];
        let before;
        for (;;) {
          const page = await rpc.signatures(program, { before, until: cursor ?? undefined, minContextSlot: slot });
          delta.push(...page);
          if (page.length < PAGE) break;
          before = page[page.length - 1].signature;
        }
        const txs = await mapLimit(delta, concurrency, (s) => prpc.transaction(s.signature));
        if (txs.every(Boolean)) {
          attributed = new Map(pools.map((p) => [p.swapState, []]));
          txs.forEach((t, i) => { const keys = accountKeysOf(t); for (const p of pools) if (keys.has(p.swapState)) attributed.get(p.swapState).push(delta[i]); });
        } else log(`program ${program}: ${txs.filter((t) => !t).length} transactions could not be read, every pool lists its own this pass`);
        if (delta.length) { cursor = delta[0].signature; cursorSlot = delta[0].slot ?? 0; } // the pools that are not joined list their own from where they are, after this listing
      }
    } catch (e) {
      cursor = undefined; // anchor again next pass
      cursorSlot = 0;
      joined.clear();
      attributed = null;
      log(`program ${program}: the program listing failed, every pool lists its own this pass (${String(e?.message ?? e).slice(0, 120)})`);
    }
    // A pool that lists its own signatures in a pass with a feed cursor joins the feed afterwards, which continues after the cursor. So its
    // listing must reach the cursor's slot: an upstream that is behind it (a lagging fallback) refuses, and the pool stays off the feed.
    const ownRpc = { ...prpc, signatures: (address, opts = {}) => prpc.signatures(address, { ...opts, minContextSlot: Math.max(opts.minContextSlot ?? 0, cursor === undefined ? 0 : cursorSlot) || undefined }) };
    for (const pool of pools) {
      const feed = attributed && joined.has(pool.swapState);
      let clean = false;
      try { clean = await run(pool, feed ? { rpc: prpc, signatures: attributed.get(pool.swapState) } : { rpc: ownRpc }); } catch { clean = false; }
      if (clean && cursor !== undefined) joined.add(pool.swapState); else joined.delete(pool.swapState);
    }
  }
  return { pass };
}
