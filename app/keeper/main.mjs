// The DEX order keeper: node keeper/main.mjs [--watch], from the same image as the site.
// It polls every open order of the orders program on KEEPER_CHAIN_ID and, for each one, fills the next tranche when its limit is
// reached or its DCA interval has elapsed, or refunds an expired one. Fillability is decided off-chain with the curve mirror, so
// a transaction is never spent on an order that cannot go through. It earns the order's keeper fee (input token, skimmed by the
// orders program).
// Settings: CHAINS_FILE, KEEPER_CHAIN_ID, SOLANA_RPC (the in-house node, send fallback only), SOLANA_RPC_PAID (Helius, every read), KEEPER_KEY_FILE (a Solana keypair JSON array, 64 numbers), KEEPER_INTERVAL_MS
// (default 15000), KEEPER_MIN_FILL_OUT (required, `mint=raw,...`, one for every mint of the chain's pools: a fill that pays out less of that token is skipped as dust). A missing setting or an unreadable key file ends the process with a plain message; the key is never printed.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scrubUrls } from "../lib/server/solanaRpc.mjs";
import { decodeSwapV2, lpOwnedReserves } from "../lib/swapState.mjs";
import { KeeperConfigError, loadConfig } from "./config.mjs";
import { createDiscovery } from "./discover.mjs";
import { decide } from "./orders.mjs";
import { createRpc } from "./rpc.mjs";
import { ata, fillInstructions, mintOfTokenAccount, NATIVE_MINT, refundInstructions, sendV1 } from "./tx.mjs";

const short = (k) => `${k.slice(0, 4)}..${k.slice(-4)}`;
const say = (e) => scrubUrls(e instanceof Error ? e.message : String(e)).slice(0, 300);
const u64At = (data, o) => Buffer.from(data).readBigUInt64LE(o);
const CLOCK_SYSVAR = "SysvarC1ock11111111111111111111111111111111";
const RETRY_AFTER_MS = 60_000;
const SYSTEM_PROGRAM = "11111111111111111111111111111111";

/** True when a token account (not an empty or system-owned address) exists at the key: the orders program reads the same state. */
async function tokenAccountExists(rpc, address) {
  const v = (await rpc("getAccountInfo", [address, { encoding: "base64", dataSlice: { offset: 0, length: 0 }, commitment: "confirmed" }])).value;
  return !!v && v.owner !== SYSTEM_PROGRAM;
}

/** The chain's own clock (what the orders program compares expiry and intervals with); the host's clock when the read fails. */
async function chainTime(rpc, now) {
  try {
    const v = (await rpc("getAccountInfo", [CLOCK_SYSVAR, { encoding: "base64", commitment: "confirmed" }])).value;
    const data = Buffer.from(v.data[0], "base64");
    if (data.length >= 40) return data.readBigInt64LE(32);
  } catch { /* fall through */ }
  return BigInt(Math.floor(now() / 1000));
}

/**
 * One pass over every open order. Returns the counts; logs one line for the pass and one per transaction.
 * An order whose transaction failed, or whose owner's output or refund account is missing, is left alone for a minute (`failures`
 * carries that across passes), so it is not simulated, read and logged every pass.
 * @param {{ cfg: any, rpc: Function, openOrders: () => Promise<{ key: string, order: any }[]>, send?: typeof sendV1, now?: () => number, log?: (line: string) => void, failures?: Map<string, { at: number, why: string }> }} a
 */
export async function runPass({ cfg, rpc, openOrders, send = sendV1, now = Date.now, log = console.log, failures = new Map() }) {
  const keeper = cfg.key.publicKey.toBase58();
  const orders = await openOrders();
  const t = await chainTime(rpc, now);
  const reserveCache = new Map();
  const reservesOf = async (pool) => {
    if (!reserveCache.has(pool.swapState)) {
      const res = await rpc("getMultipleAccounts", [[pool.vaultA, pool.vaultB, pool.swapState], { encoding: "base64", commitment: "confirmed" }]);
      const [a, b] = res.value.slice(0, 2).map((v) => (v ? u64At(Buffer.from(v.data[0], "base64"), 64) : 0n));
      // the canonical dex prices off the LP-owned reserves (vault minus its protocol-fee counter); the older dex off the raw balances
      const d = res.value[2] ? decodeSwapV2(Buffer.from(res.value[2].data[0], "base64")) : null;
      if (d) {
        const lp = lpOwnedReserves({ vaultA: a, vaultB: b, feesA: d.protocolFeesA, feesB: d.protocolFeesB });
        reserveCache.set(pool.swapState, { a: lp.reserveA, b: lp.reserveB });
      } else reserveCache.set(pool.swapState, { a, b });
    }
    return reserveCache.get(pool.swapState);
  };
  const counts = { filled: 0, refunded: 0, failed: 0 };
  const skipped = new Map(); // reason -> orders
  const skip = (key, why) => skipped.set(why, [...(skipped.get(why) ?? []), short(key)]);
  const skipMissing = (key, why) => { failures.set(key, { at: now(), why }); skip(key, why); };

  for (const { key, order } of orders) {
    const failed = failures.get(key);
    if (failed && now() - failed.at < RETRY_AFTER_MS) { skip(key, `${failed.why}, retry after 60 s`); continue; }
    let step = "read";
    try {
      const pool = cfg.pools.get(order.pool);
      const outMint = pool ? (order.aToB ? pool.mintB : pool.mintA) : undefined;
      const d = decide(order, { now: t, pool, dexProgram: cfg.dexProgram, minFillOut: (outMint && cfg.minFillOut?.get(outMint)) || 0n, reserves: pool && order.expiryTs > t ? await reservesOf(pool) : undefined });
      if (d.action === "skip") { skip(key, d.reason); continue; }
      let ixs;
      if (d.action === "fill") {
        // The owner's output account is the owner's to create (at Place): the keeper never pays its rent, so a fill into a missing one waits.
        // Native SOL has a second way out: no wSOL account means the owner is paid plain SOL.
        const dstExists = await tokenAccountExists(rpc, order.dstAta);
        if (!dstExists && outMint !== NATIVE_MINT) { skipMissing(key, "the owner's output account is missing"); continue; }
        ixs = fillInstructions({ keeper, ordersProgram: cfg.ordersProgram, orderKey: key, order, pool, dstExists });
      } else {
        const escrow = (await rpc("getAccountInfo", [order.inputEscrow, { encoding: "base64", dataSlice: { offset: 0, length: 32 } }])).value;
        if (!escrow) { skipMissing(key, "the order's escrow account is gone"); continue; }
        const escrowMint = mintOfTokenAccount(Buffer.from(escrow.data[0], "base64"));
        // A plain token goes back to the owner's own account; the keeper does not create it (a wSOL escrow pays plain SOL when none exists).
        if (escrowMint !== NATIVE_MINT && !(await tokenAccountExists(rpc, ata(escrowMint, order.owner).toBase58()))) { skipMissing(key, "the owner's refund account is missing"); continue; }
        ixs = refundInstructions({ ordersProgram: cfg.ordersProgram, orderKey: key, order, escrowMint });
      }
      step = "send";
      const signature = await send({ rpc, key: cfg.key, ixs });
      log(`tx ${d.action} ${key} ${signature}`);
      failures.delete(key);
      counts[d.action === "fill" ? "filled" : "refunded"]++;
      if (d.action === "fill") reserveCache.delete(pool.swapState); // the next order on this pool is decided on the reserves after this fill
    } catch (e) {
      counts.failed++;
      if (step === "send") failures.set(key, { at: now(), why: e.signature ? "failed on chain" : "refused by simulation" });
      log(e.signature ? `tx ${key} ${e.signature} failed: ${say(e)}` : `order ${key} not processed: ${say(e)}`);
    }
  }
  const skippedTotal = [...skipped.values()].reduce((n, l) => n + l.length, 0);
  const why = [...skipped].map(([reason, l]) => `${reason}: ${l.join(" ")}`).join("; ");
  log(`pass: ${orders.length} open orders seen, ${counts.filled} filled, ${counts.refunded} refunded, ${counts.failed} failed, ${skippedTotal} skipped${why ? ` (${why})` : ""}`);
  return { seen: orders.length, ...counts, skipped: skippedTotal };
}

export async function main(env = process.env, argv = process.argv) {
  const watch = argv.includes("--watch");
  let cfg;
  try { cfg = loadConfig(env); } catch (e) {
    console.error(`keeper: ${e instanceof KeeperConfigError ? e.message : "cannot start"}`);
    return 1;
  }
  const log = (line) => console.log(`${new Date().toISOString()} [keeper] ${line}`);
  log(`chain ${cfg.chainId}, ${cfg.pools.size} pools, keeper ${cfg.key.publicKey.toBase58()}${watch ? `, every ${cfg.intervalMs} ms` : ", one pass"}`);
  const rpc = createRpc(cfg.solanaRpc);
  const openOrders = createDiscovery(rpc, log, cfg.ordersProgram);
  let stop = false;
  const sleepers = new Set(); // a stop signal wakes the sleep in progress, so the process ends inside the container's stop grace
  const sleep = (ms) => new Promise((resolve) => { const t = setTimeout(done, ms); function done() { clearTimeout(t); sleepers.delete(done); resolve(); } sleepers.add(done); });
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { stop = true; [...sleepers].forEach((wake) => wake()); });
  const failures = new Map();
  do {
    try { await runPass({ cfg, rpc, openOrders, log, failures }); } catch (e) {
      log(`pass failed: ${say(e)}`);
      if (!watch) return 1;
    }
    if (watch && !stop) await sleep(cfg.intervalMs);
  } while (watch && !stop);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().then((code) => process.exit(code));
}
