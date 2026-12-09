// Pyth price feeds read on the SOLANA side — the same RPC the DEX already
// uses for pools. Pure, runtime-agnostic (server route + node tests); no
// Pyth SDK, no web3 Connection: one JSON-RPC getMultipleAccounts and a fixed
// account layout.
//
// Why Solana-side Pyth and not only the EVM Oracle Gateway (lib/oracle.ts):
// the gateway path is Pyth → Hermes → Hadrian adapter → gateway → eth_call,
// and its raw adapters have been dead (Hermes 401). The
// push oracle posts the same Pyth prices straight into accounts on the
// Solana cluster (verified live on Rome devnet: SOL, USDC, ETH
// updating every few minutes). Pyth is primary; the gateway is the fallback
// (choosePrice below) — a chain whose cluster has no push oracle simply
// falls back, and one with neither shows no USD (swaps are unaffected).
//
// Account: pyth-solana-receiver `PriceUpdateV2` written by the push oracle
// program at PDA [shard_id u16 LE, feed_id 32]. The shard that is live differs per Solana cluster, so it is the chain's setting
// (chains.yaml oracle.pythShard, default 0; devnet 1), never a constant here.
//   0   anchor discriminator (8) — 22f123639d7ef4cd, pinned from the real accounts
//   8   write_authority (32)
//   40  verification_level: 1 byte tag (0 = Partial{num_signatures u8 follows}, 1 = Full)
//   +0  feed_id (32) · price i64 · conf u64 · exponent i32 · publish_time i64 ·
//       prev_publish_time i64 · ema_price i64 · ema_conf u64 · posted_slot u64
// Layout verified against captured devnet accounts (fixtures/pyth-price-updates.devnet.json).

import { PublicKey } from "@solana/web3.js";

export const PYTH_PUSH_ORACLE_PROGRAM = new PublicKey("pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT");
export const PYTH_RECEIVER_PROGRAM = new PublicKey("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");

// Pyth feed ids are the same on every cluster (they identify the product,
// not an account). Keyed like the gateway feeds ("X/USD") so the symbol →
// pair mapping in lib/oracle.ts serves both sources.
export const PYTH_FEED_IDS = {
  "SOL/USD": "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
  "USDC/USD": "eaa020c61cc479712813461ce153894a96a6c00b21ed0cfc2798d1f9a9e9c94a",
  "ETH/USD": "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
};

// Sponsored push feeds update on a deviation/heartbeat schedule (observed
// every few minutes on devnet; the sponsored heartbeat is up to an hour), so
// the display-staleness window is the heartbeat, not the gateway's 15 min (STALE_AFTER_SECONDS).
export const PYTH_STALE_AFTER_SECONDS = 3600;

// Anchor discriminator of PriceUpdateV2 as written by the receiver — the
// first 8 bytes of every captured account. Anything else is not a price.
const PRICE_UPDATE_V2_DISCRIMINATOR = Buffer.from("22f123639d7ef4cd", "hex");

export function pythFeedAccount(feedIdHex, shard) {
  if (!Number.isInteger(shard) || shard < 0 || shard > 0xffff) throw new Error(`pyth shard must be an integer from 0 to 65535, got ${shard}`);
  const shardLe = Buffer.alloc(2); shardLe.writeUInt16LE(shard);
  const [pda] = PublicKey.findProgramAddressSync([shardLe, Buffer.from(feedIdHex, "hex")], PYTH_PUSH_ORACLE_PROGRAM);
  return pda;
}

const readI64 = (b, o) => b.readBigInt64LE(o);
const readU64 = (b, o) => b.readBigUInt64LE(o);

/// Decode a PriceUpdateV2 account. Returns null for anything that is not one
/// (wrong discriminator or too short) — never a garbage price.
export function decodePriceUpdateV2(bytes) {
  const b = Buffer.from(bytes);
  if (b.length < 8 + 32 + 1 + 92) return null;
  if (!b.subarray(0, 8).equals(PRICE_UPDATE_V2_DISCRIMINATOR)) return null;
  const level = b[40];
  const base = 8 + 32 + (level === 0 ? 2 : 1);
  if (b.length < base + 92) return null;
  const exponent = b.readInt32LE(base + 48);
  const rawPrice = readI64(b, base + 32);
  const rawConf = readU64(b, base + 40);
  return {
    feedId: b.subarray(base, base + 32).toString("hex"),
    rawPrice, rawConf, exponent,
    price: Number(rawPrice) * 10 ** exponent,
    conf: Number(rawConf) * 10 ** exponent,
    publishTime: Number(readI64(b, base + 52)),
    prevPublishTime: Number(readI64(b, base + 60)),
    postedSlot: Number(readU64(b, base + 84)),
    verificationLevel: level === 0 ? "partial" : "full",
  };
}

/// Turn one account's bytes into the app's PriceResult shape — or null when
/// the bytes are not a price update FOR THIS FEED (an account swapped under
/// the address must not be priced as the expected pair).
export function pythPriceFromAccount(bytes, expectedFeedIdHex, shard, nowSec = Math.floor(Date.now() / 1000)) {
  const d = decodePriceUpdateV2(bytes);
  if (!d || d.feedId !== expectedFeedIdHex.toLowerCase()) return null;
  return {
    price: d.price,
    decimals: -d.exponent,
    updatedAt: d.publishTime,
    stale: d.publishTime > 0 ? nowSec - d.publishTime > PYTH_STALE_AFTER_SECONDS : true,
    answer: d.rawPrice.toString(),
    address: pythFeedAccount(expectedFeedIdHex, shard).toBase58(),
    source: "pyth",
    conf: d.conf,
  };
}

/// Source selection: fresh Pyth first; a fresh gateway beats a stale Pyth;
/// with nothing fresh, the most recently updated (flagged stale); else null.
export function choosePrice(pyth, gateway) {
  if (pyth && !pyth.stale) return pyth;
  if (gateway && !gateway.stale) return gateway;
  if (pyth && gateway) return (pyth.updatedAt ?? 0) >= (gateway.updatedAt ?? 0) ? pyth : gateway;
  return pyth ?? gateway ?? null;
}

/// Read Pyth prices for the given "X/USD" pairs, from the accounts of the chain's `shard`, over plain JSON-RPC. One
/// request; an absent account (cluster without the push oracle) → null for
/// that pair; a transport error → every pair null (the caller falls back).
/// `fetchFn` is how the request is sent: the server passes the routed fetch (lib/server/solanaRpc.mjs: point reads go to
/// the in-house node first, then hosted); the default is a plain fetch to `solanaRpc`, which in the browser is the site's own /rpc relay.
export async function fetchPythPrices(pairs, solanaRpc, shard, nowSec = Math.floor(Date.now() / 1000), fetchFn = (...a) => fetch(...a)) {
  const wanted = pairs.filter((p) => PYTH_FEED_IDS[p]);
  const out = Object.fromEntries(pairs.map((p) => [p, null]));
  if (wanted.length === 0) return out;
  try {
    const addrs = wanted.map((p) => pythFeedAccount(PYTH_FEED_IDS[p], shard).toBase58());
    const res = await fetchFn(solanaRpc, {
      method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getMultipleAccounts", params: [addrs, { encoding: "base64", commitment: "confirmed" }] }),
    });
    const j = await res.json();
    const values = j?.result?.value ?? [];
    wanted.forEach((p, i) => {
      const v = values[i];
      if (!v || v.owner !== PYTH_RECEIVER_PROGRAM.toBase58() || !v.data?.[0]) return;
      out[p] = pythPriceFromAccount(Buffer.from(v.data[0], "base64"), PYTH_FEED_IDS[p], shard, nowSec);
    });
  } catch {
    // transport failure: leave every pair null — the gateway path decides
  }
  return out;
}
