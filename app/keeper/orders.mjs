// orders.mjs: the keeper's pure decisions: read an order account, mirror the curve, decide fill / refund / skip.
// Nothing here talks to the network, so a transaction is only built for an order that can go through.
import { PublicKey } from "@solana/web3.js";

export const ORDER_LEN = 230;
export const STATUS_OPEN = 0;

// ---- the curve mirror: byte-faithful to program/src/curve/{constant_product,fees}.rs (ported from sdk/quote.mjs, exact-in only); the caller passes the reserves the dex prices off (LP-owned: vault minus the protocol-fee counter, see main.mjs) ----
const ceilDiv = (a, b) => (a + b - 1n) / b;
const calcFee = (amount, num, den) => {
  if (num === 0n || amount === 0n) return 0n;
  const fee = (amount * num) / den;
  return fee === 0n ? 1n : fee;
};

/** What the pool pays out for `amountIn` of the input token. */
export function quoteOut({ amountIn, reserveIn, reserveOut, fees }) {
  const inLessFees = amountIn - calcFee(amountIn, fees.tradeNum, fees.tradeDen) - calcFee(amountIn, fees.ownerNum, fees.ownerDen);
  const invariant = reserveIn * reserveOut;
  const newSrc = reserveIn + inLessFees;
  if (inLessFees <= 0n || invariant < newSrc) return 0n; // the program refuses: fees above the input, or k below the new source (dust guard)
  return reserveOut - ceilDiv(invariant, newSrc);
}

// ---- the order account (mirror of orders/src/state.rs pack layout) ----
/** @param {Uint8Array} data an order account's data, ORDER_LEN bytes */
export function parseOrder(data) {
  const buf = Buffer.from(data);
  if (buf.length !== ORDER_LEN) throw new Error(`an order account is ${ORDER_LEN} bytes, got ${buf.length}`);
  const pk = (o) => new PublicKey(buf.subarray(o, o + 32)).toBase58();
  return {
    isInitialized: buf[0] === 1,
    status: buf[2], // 0 open, 1 filled, 2 cancelled, 3 expired
    owner: pk(3),
    pool: pk(35),
    inputEscrow: pk(67),
    dstAta: pk(131),
    aToB: buf[171] === 1,
    remainingIn: buf.readBigUInt64LE(180),
    trancheIn: buf.readBigUInt64LE(188),
    minOutPerTranche: buf.readBigUInt64LE(196),
    intervalSecs: buf.readBigUInt64LE(204),
    lastExecTs: buf.readBigInt64LE(212),
    expiryTs: buf.readBigInt64LE(220),
    keeperFeeBps: buf.readUInt16LE(228),
  };
}

/** The floor for this tranche: the full floor for a full tranche, a proportional (rounded up) one for the last, smaller one. */
export const effectiveMinOut = (o, tranche) => (tranche >= o.trancheIn ? o.minOutPerTranche : ceilDiv(o.minOutPerTranche * tranche, o.trancheIn));

/** The tranche the next fill takes. */
export const nextTranche = (o) => (o.remainingIn < o.trancheIn ? o.remainingIn : o.trancheIn);

/**
 * The orders program takes the keeper fee out of the tranche (input side) and swaps the rest, with the floor as the swap's own minimum.
 * So a fill goes through when the quote of (tranche - fee) reaches the floor.
 * @param {ReturnType<typeof parseOrder>} o
 * @param {{ fees: any, reserveIn: bigint, reserveOut: bigint }} p
 */
export function quoteTranche(o, { fees, reserveIn, reserveOut }) {
  const tranche = nextTranche(o);
  const fee = (tranche * BigInt(o.keeperFeeBps)) / 10_000n;
  return { tranche, fee, amountOut: quoteOut({ amountIn: tranche - fee, reserveIn, reserveOut, fees }), floor: effectiveMinOut(o, tranche) };
}

/**
 * What to do with an order now.
 * @param {ReturnType<typeof parseOrder>} o
 * A fill whose expected output is below `minFillOut` (the keeper's own minimum for that output token, 0 = none) is skipped as dust.
 * @param {{ now: bigint, pool?: any, reserves?: { a: bigint, b: bigint }, dexProgram: string, minFillOut?: bigint }} ctx
 * @returns {{ action: "refund" | "fill" | "skip", reason?: string, tranche?: bigint }}
 */
export function decide(o, { now, pool, reserves, dexProgram, minFillOut = 0n }) {
  if (!o.isInitialized || o.status !== STATUS_OPEN) return { action: "skip", reason: "not open" };
  if (now >= o.expiryTs) return { action: "refund" }; // an expired order is cranked: the funds go back to the owner, no pool needed
  if (!pool) return { action: "skip", reason: "pool is not in the chains file" };
  if (now < o.lastExecTs + BigInt(o.intervalSecs)) return { action: "skip", reason: "interval has not elapsed" };
  if (pool.program !== dexProgram) return { action: "skip", reason: `the deployed orders program swaps only through dex ${dexProgram.slice(0, 8)}, this pool is on ${String(pool.program).slice(0, 8)}` };
  const [reserveIn, reserveOut] = o.aToB ? [reserves.a, reserves.b] : [reserves.b, reserves.a];
  const q = quoteTranche(o, { fees: pool.fees, reserveIn, reserveOut });
  if (q.amountOut === 0n || q.amountOut < q.floor) return { action: "skip", reason: "limit not reached" };
  if (q.amountOut < minFillOut) return { action: "skip", reason: "fill below the keeper's minimum" };
  return { action: "fill", tranche: q.tranche };
}
