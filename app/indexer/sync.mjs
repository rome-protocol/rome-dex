// sync.mjs: reading one pool forward. syncPool pages the pool's new finalized signatures oldest first,
// parses each transaction, prices the rows and writes every chunk of them, with the pool's progress and indexed_through,
// in one database transaction. Everything outside (RPC, store, prices, the EVM sender lookup) is passed in, so a test
// runs it with fakes.
//
// Where a pool is "complete through": after the last chunk of a pass, the finalized slot read before the signatures were
// listed (every transaction finalized by then is in the list). After a chunk with more to come, the slot before that
// chunk's last transaction (the next chunk may hold more of the same slot).
//
// One rule for chains this instance does not serve: every EVM-lane row whose chain id (the transaction's own, or the one a holder
// form names) is not a served chain of its Rome EVM program is left out, whatever the form, and logged. Chains share Rome EVM
// programs, and anyone can register a chain and call the DEX from it; Civitas counts this instance's chains only.
//
// The sender of a holder form comes from, in order: the one the program logged (old builds), then the chain's EVM RPC (by hash).
// "Skip it, log it, alert": an action whose EVM sender cannot be determined never stops the pool.
//  - a transport error or timeout from the EVM RPC is transient: the pool waits and asks again next pass;
//  - "unknown hash" may only mean the chain's EVM indexer has not caught up: it is asked again for UNKNOWN_GRACE_S after the
//    action's block time, then the action is written to unresolved_actions (no trader, a reason) and the pool moves on;
//  - a signature that cannot be recovered, or an instruction that cannot be read at all, has no sender by its structure: unresolved at once
//    (reasons unrecoverable_signature, unreadable_instruction).
// unresolved_actions is not what Civitas reads and an unresolved action earns no point; indexed_through passes it like any action.
//
// A successful transaction that cannot be turned into correct rows otherwise (a missing
// transaction, a sender lookup that failed or is inside its grace period) stops the pool at that transaction: nothing after
// it is written. The next pass tries it again. A failed transaction never stops a pool (parseDexTx: it moved nothing and anyone
// can land one).
import { parseDexTx } from "../lib/indexer-core.mjs";
import { NOT_SERVED, UNKNOWN_HASH } from "./pools.mjs";
import { priceRow } from "./pricing.mjs";

export const PAGE = 1000;
export const UNKNOWN_GRACE_S = 10 * 60; // how long after its block time an unknown hash is asked again

/** Every signature newer than `until`, newest first. */
async function newSignatures(rpc, address, until, options) {
  const all = [];
  let before;
  for (;;) {
    const page = await rpc.signatures(address, { before, until, ...options });
    all.push(...page);
    if (page.length < PAGE) return all;
    before = page[page.length - 1].signature;
  }
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

/**
 * deps.signatures: the pool's new finalized signatures, newest first, already listed and attributed to this pool by the caller (programFeed.mjs).
 * Without it the pool lists its own (getSignaturesForAddress on the pool): a first start, a backfill, a pool that stopped.
 * @param {object} pool a pool entry from main.mjs: swapState, vaults, mints, symbols, decimals, program, romeEvm, orders, evmRpc, feeds
 * @param {{ signatures?: { signature: string, slot: number, blockTime: number | null, err: unknown }[], rpc: any, store: any, prices: { forPool(pool: object): Promise<{ A: number | null, B: number | null }> }, resolveSender: (evmProgram: string, hash: string, chainId: number | null) => Promise<string | symbol | null>, allPools: string[], chunkSize?: number, concurrency?: number, onSkipped?: (why: string) => void, onUnresolved?: (row: object) => void, now?: () => number, servesChain?: (evmProgram: string, chainId: number | null) => boolean }} deps
 * @returns {Promise<{ signatures: number, rows: number, stopped: { signature: string, why: string } | null }>}
 */
export async function syncPool(pool, deps) {
  const { rpc, store, prices, resolveSender, allPools, chunkSize = 100, concurrency = 8, onSkipped, onUnresolved, servesChain = () => true, now = Date.now } = deps;
  const chain = { program: pool.program, romeEvm: pool.romeEvm, orders: pool.orders };
  const finalized = await rpc.finalized(); // read before the signatures are listed
  const progress = await store.getProgress(pool.swapState);

  let listed;
  if (deps.signatures) {
    listed = [...deps.signatures];
  } else {
    // Every page must come from an upstream that has reached the finalized slot read above: a lagging one refuses, the pass
    // throws and is retried, and nothing is marked complete over a listing that stops short. Helius is the only upstream for a read
    // and it holds the whole history, so a first start and a long-idle pool list the same way as any pass.
    listed = await newSignatures(rpc, pool.swapState, progress?.last_signature ?? undefined, { minContextSlot: finalized.slot });
  }
  const sigs = listed.reverse();

  const write = (rows, lastSignature, completeThrough, completeTime, unresolved = []) =>
    store.write({ pool: pool.swapState, rows, unresolved, lastSignature, completeThrough, completeTime, pools: allPools });

  if (sigs.length === 0) {
    await write([], null, finalized.slot, finalized.time);
    return { signatures: 0, rows: 0, stopped: null };
  }

  let rowCount = 0;
  for (let start = 0; start < sigs.length; start += chunkSize) {
    const chunk = sigs.slice(start, start + chunkSize);
    const txs = await mapLimit(chunk, concurrency, (s) => rpc.transaction(s.signature));
    const price = await prices.forPool(pool); // throws when a feed cannot be read: the pass ends, nothing of this chunk is written

    const rows = [];
    const unresolved = [];
    let done = -1;
    let stopped = null;
    for (let k = 0; k < chunk.length; k++) {
      const sig = chunk[k].signature;
      const t = txs[k];
      if (!t) { stopped = { signature: sig, why: "no upstream has this transaction" }; break; }
      if (t.blockTime == null) t.blockTime = chunk[k].blockTime;
      const parsed = parseDexTx(t, pool, chain, pool.spec); // pool.spec: the concentrated program's layout (extra pools); none: the dex program's
      let why = parsed.problems[0] ?? null;
      for (const note of parsed.skipped) onSkipped?.(note); // instructions left without a row on purpose
      const mine = [];
      const mineUnresolved = [];
      for (const row of parsed.actions) {
        if (row.block_time == null) { why = `${sig}: the transaction has no block time`; break; }
        if (row.lane === "evm" && !servesChain(row.evm_program, row.evm_chain_id)) { onSkipped?.(`${sig}: the EVM transaction ${row.rubicon_tx_hash} ran on chain ${row.evm_chain_id}, which this instance does not serve`); continue; }
        let reason = row.unresolved_reason ?? (row.noSender ? "unrecoverable_signature" : null);
        if (row.needsSender) {
          let found = await resolveSender(row.evm_program, row.rubicon_tx_hash, row.evm_chain_id).catch(() => null);
          if (found === NOT_SERVED) { onSkipped?.(`${sig}: the EVM transaction ${row.rubicon_tx_hash} ran on chain ${row.evm_chain_id}, which this instance does not serve`); continue; }
          // The hash of a wallet-authorized body names no sender, so another wallet's identical body shares it: take the answer only when it is the wallet
          // that signed this one (the Ed25519 verifier says who). Any other answer counts as an unknown hash.
          if (typeof found === "string" && row.expect_sender && found.toLowerCase() !== row.expect_sender.toLowerCase()) found = UNKNOWN_HASH;
          if (typeof found === "string") row.trader = found;
          else if (found === UNKNOWN_HASH && now() / 1000 - row.block_time >= UNKNOWN_GRACE_S) reason = "unknown_hash";
          else { why = `${sig}: cannot find the EVM sender of ${row.rubicon_tx_hash} yet, asking again next pass`; break; } // an RPC that did not answer, or an unknown hash inside its grace period
        }
        const { needsSender, noSender, expect_sender, unresolved_reason, evm_program, evm_chain_id, ...column } = row;
        const priced = priceRow(column, pool, price);
        if (reason) mineUnresolved.push({ ...priced, trader: null, reason, first_seen: Math.floor(now() / 1000) });
        else mine.push(priced);
      }
      if (why) { stopped = { signature: sig, why }; break; }
      rows.push(...mine);
      unresolved.push(...mineUnresolved);
      done = k;
    }

    if (done >= 0) {
      const last = chunk[done];
      const finalChunk = !stopped && start + chunkSize >= sigs.length;
      await write(rows, last.signature, finalChunk ? finalized.slot : last.slot - 1, finalChunk ? finalized.time : last.blockTime ?? null, unresolved);
      rowCount += rows.length;
      for (const u of unresolved) onUnresolved?.(u);
    }
    if (stopped) return { signatures: sigs.length, rows: rowCount, stopped };
  }
  return { signatures: sigs.length, rows: rowCount, stopped: null };
}
