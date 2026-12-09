// discover.mjs: the open orders of the orders program, read so that the keeper puts a small, steady load on the RPC.
// At start, ONCE: the program's newest signature (the anchor), then getProgramAccounts (open, order-sized accounts only; the
// router sends it to the hosted endpoints only, never to our node). If that cannot be answered, the keeper walks the program's
// whole signature history once instead (v1 transactions allowed, inner instructions included: an EVM-lane order reaches the
// program through the Rome EVM program) and keeps the order accounts they touch.
// Every later pass: one getSignaturesForAddress for the signatures newer than the last one seen (Helius), one
// getTransaction per new signature, and one getMultipleAccounts for the known order accounts. No getProgramAccounts again.
import { ORDER_LEN, parseOrder, STATUS_OPEN } from "./orders.mjs";

const GPA_TIMEOUT_MS = 20_000;
const SIGNATURE_PAGE = 1000;

/** The first account of every instruction (outer or inner) addressed to the orders program: its order account. */
export function orderKeysOfTransaction(tx, ordersProgram) {
  const keys = new Set();
  const take = (ix) => { if (ix?.programId === ordersProgram && typeof ix.accounts?.[0] === "string") keys.add(ix.accounts[0]); };
  for (const ix of tx?.transaction?.message?.instructions ?? []) take(ix);
  for (const inner of tx?.meta?.innerInstructions ?? []) for (const ix of inner.instructions ?? []) take(ix);
  return keys;
}

/**
 * @param {(method: string, params?: unknown[], timeoutMs?: number) => Promise<any>} rpc
 * @param {(line: string) => void} log
 * @param {string} ordersProgram the chain's orders program (chains.yaml)
 */
export function createDiscovery(rpc, log, ordersProgram) {
  const known = new Map(); // order account -> slot of the newest signature (or of the start read) that named it
  const retry = new Map(); // signature -> its slot, for transactions that could not be read yet: read again every pass until it works
  let newest = null; // newest signature walked, so the next pass reads only what is new
  let started = false;

  /** At start: the anchor signature, then every open order by getProgramAccounts. Returns the open accounts, or null when the nodes cannot answer it. */
  async function start() {
    try {
      const [anchor] = await rpc("getSignaturesForAddress", [ordersProgram, { commitment: "confirmed", limit: 1 }]);
      // The anchor is taken before the scan: an order created in between is in both, never in neither.
      // The scan is read at the anchor's commitment (confirmed): at the default (finalized, ~32 slots behind) an order confirmed just before the
      // start is in neither the scan nor the later until-anchor passes. And the scan must not be from before the anchor's slot (a fallback node can lag):
      // read again once, then give up on it and walk the signatures.
      const scan = () => rpc("getProgramAccounts", [ordersProgram, { encoding: "base64", commitment: "confirmed", withContext: true, ...(typeof anchor?.slot === "number" ? { minContextSlot: anchor.slot } : {}), filters: [{ dataSize: ORDER_LEN }, { memcmp: { offset: 0, bytes: "2" } }, { memcmp: { offset: 2, bytes: "1" } }] }], GPA_TIMEOUT_MS);
      const behind = (r) => typeof anchor?.slot === "number" && !Array.isArray(r) && (typeof r.context?.slot !== "number" || r.context.slot < anchor.slot);
      let res = await scan();
      if (behind(res)) res = await scan();
      if (behind(res)) throw new Error("the scan is from before the newest signature");
      const list = Array.isArray(res) ? res : res.value;
      const slot = Array.isArray(res) ? 0 : res.context?.slot ?? 0;
      newest = anchor?.signature ?? null;
      return list.map((r) => { known.set(r.pubkey, slot); return { key: r.pubkey, data: Buffer.from(r.account.data[0], "base64") }; });
    } catch (e) {
      newest = null; // the whole history is walked below
      log(`getProgramAccounts is not available here (${String(e.message).slice(0, 80)}); reading the program's signatures instead`);
      return null;
    }
  }

  async function newSignatures() {
    const fresh = [];
    let before;
    for (;;) {
      const page = await rpc("getSignaturesForAddress", [ordersProgram, { commitment: "confirmed", limit: SIGNATURE_PAGE, ...(before ? { before } : {}), ...(newest ? { until: newest } : {}) }]);
      fresh.push(...page);
      if (page.length < SIGNATURE_PAGE) break;
      before = page[page.length - 1].signature;
    }
    if (fresh.length) newest = fresh[0].signature;
    const sigs = new Map(retry);
    for (const s of fresh) if (!s.err) sigs.set(s.signature, s.slot ?? Infinity);
    let unread = 0;
    for (const [signature, sigSlot] of sigs) {
      const tx = await rpc("getTransaction", [signature, { commitment: "confirmed", encoding: "jsonParsed", maxSupportedTransactionVersion: 1 }]).catch(() => null);
      if (!tx) { retry.set(signature, sigSlot); unread++; continue; }
      retry.delete(signature);
      const slot = tx.slot ?? sigSlot; // a signature and its transaction share one slot
      for (const k of orderKeysOfTransaction(tx, ordersProgram)) known.set(k, Math.max(known.get(k) ?? 0, slot));
    }
    if (unread) log(`${unread} transactions of the orders program could not be read, will read them again next pass`);
  }

  async function readKnown() {
    const keys = [...known.keys()];
    const out = [];
    for (let i = 0; i < keys.length; i += 100) {
      const chunk = keys.slice(i, i + 100);
      const res = await rpc("getMultipleAccounts", [chunk, { encoding: "base64", commitment: "confirmed" }]);
      const readSlot = res.context?.slot;
      res.value.forEach((a, j) => {
        // Missing: if the read is at or after the slot of the signature that named it, the account was closed since (it never comes back): forget it.
        // A read from before that slot (a node that lags) may just not have seen it yet: ask again. A read with no slot is never trusted to forget.
        if (!a) { if (typeof readSlot === "number" && readSlot >= known.get(chunk[j])) known.delete(chunk[j]); return; }
        const data = Buffer.from(a.data[0], "base64");
        if (a.owner === ordersProgram && data.length === ORDER_LEN) out.push({ key: chunk[j], data });
      });
    }
    return out;
  }

  /** Every order account of the program that is open now: [{ key, order }]. */
  return async function openOrders() {
    let found;
    if (!started) {
      started = true;
      found = await start();
    }
    if (!found) {
      await newSignatures();
      found = await readKnown();
    }
    const orders = found.map(({ key, data }) => ({ key, order: parseOrder(data) }));
    // An order that is no longer open (filled, cancelled, expired and kept) is not read again; a new transaction that names it brings it back.
    for (const { key, order } of orders) if (!order.isInitialized || order.status !== STATUS_OPEN) known.delete(key);
    return orders.filter((o) => o.order.isInitialized && o.order.status === STATUS_OPEN);
  };
}
