import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PYTH_PUSH_ORACLE_PROGRAM, PYTH_FEED_IDS, pythFeedAccount, decodePriceUpdateV2,
  pythPriceFromAccount, PYTH_STALE_AFTER_SECONDS, choosePrice, fetchPythPrices,
} from "./pyth.mjs";

// Fixture = REAL PriceUpdateV2 accounts captured from the Rome devnet Solana
// RPC (pyth push oracle, shard 0), not hand-packed bytes: the layout, the
// verification-level byte and the feed ids are whatever the producer wrote.
const DIR = path.dirname(fileURLToPath(import.meta.url));
const FX = JSON.parse(fs.readFileSync(path.join(DIR, "fixtures", "pyth-price-updates.devnet.json"), "utf8"));

test("pythFeedAccount: derives the shard-0 price-update PDA the push oracle wrote (matches the captured addresses)", () => {
  for (const [pair, a] of Object.entries(FX.accounts)) {
    assert.equal(pythFeedAccount(PYTH_FEED_IDS[pair], 0).toBase58(), a.address, pair);
  }
  assert.equal(PYTH_PUSH_ORACLE_PROGRAM.toBase58(), "pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT");
});

test("pythFeedAccount: a shard that is not an integer 0..65535 is refused, never derived as shard 0", () => {
  const id = PYTH_FEED_IDS["SOL/USD"];
  for (const bad of [undefined, null, "1", 1.5, NaN, -1, 65536]) assert.throws(() => pythFeedAccount(id, bad), /shard/, String(bad));
  assert.doesNotThrow(() => pythFeedAccount(id, 65535));
});

// Measured on the Rome devnet cluster: shard 1 is the live push-oracle shard there (SOL/USD 6bWEn5B8..., ETH/USD 4Ruku1Se..., USDC/USD 91LF2K1y...).
test("pythFeedAccount: the shard is part of the PDA seed (devnet shard 1 addresses, not the shard-0 ones)", () => {
  const at = (pair, shard) => pythFeedAccount(PYTH_FEED_IDS[pair], shard).toBase58();
  assert.equal(at("SOL/USD", 1), "6bWEn5B8eJCRAek5acd3R7d4Sx3e7JWvt84srqqfYgt");
  assert.equal(at("ETH/USD", 1), "4Ruku1Seg5iaUQT9pQmbfR9RB1r4iYWmiZhrh9A2idwo");
  assert.equal(at("USDC/USD", 1), "91LF2K1yGkwpePM43yctMX1BGwf6atSFgjcPnNYG8czx");
  for (const pair of Object.keys(PYTH_FEED_IDS)) assert.notEqual(at(pair, 0), at(pair, 1), pair);
});

test("pythPriceFromAccount: the result's address is the account on the shard it was read from", () => {
  const bytes = Buffer.from(FX.accounts["SOL/USD"].data, "base64");
  assert.equal(pythPriceFromAccount(bytes, PYTH_FEED_IDS["SOL/USD"], 1, 0).address, pythFeedAccount(PYTH_FEED_IDS["SOL/USD"], 1).toBase58());
});

test("fetchPythPrices: asks for the accounts of the configured shard", async () => {
  const asked = [];
  const fetchFn = async (_url, init) => { asked.push(...JSON.parse(init.body).params[0]); return { json: async () => ({ result: { value: [] } }) }; };
  await fetchPythPrices(["SOL/USD", "ETH/USD"], "http://rpc.invalid", 1, 0, fetchFn);
  assert.deepEqual(asked, [pythFeedAccount(PYTH_FEED_IDS["SOL/USD"], 1).toBase58(), pythFeedAccount(PYTH_FEED_IDS["ETH/USD"], 1).toBase58()]);
});

test("decodePriceUpdateV2: reads feed id, price, exponent, conf and publish_time off the real bytes", () => {
  const sol = decodePriceUpdateV2(Buffer.from(FX.accounts["SOL/USD"].data, "base64"));
  assert.equal(sol.feedId, PYTH_FEED_IDS["SOL/USD"]);
  assert.ok(sol.price > 1 && sol.price < 100_000, `SOL/USD ${sol.price}`);
  assert.equal(sol.exponent, -8);
  assert.ok(sol.conf > 0 && sol.conf < sol.price);
  assert.ok(sol.publishTime > 1_700_000_000);
  const usdc = decodePriceUpdateV2(Buffer.from(FX.accounts["USDC/USD"].data, "base64"));
  assert.ok(Math.abs(usdc.price - 1) < 0.02, `USDC/USD ${usdc.price}`);
  const eth = decodePriceUpdateV2(Buffer.from(FX.accounts["ETH/USD"].data, "base64"));
  assert.ok(eth.price > sol.price, "ETH priced above SOL");
});

test("decodePriceUpdateV2: refuses bytes that are not a PriceUpdateV2 (wrong length / foreign discriminator)", () => {
  assert.equal(decodePriceUpdateV2(new Uint8Array(10)), null);
  const bad = Buffer.from(FX.accounts["SOL/USD"].data, "base64"); bad[0] ^= 0xff;
  assert.equal(decodePriceUpdateV2(bad), null);
});

test("pythPriceFromAccount: a feed-id mismatch (account swapped under the address) is refused, not priced", () => {
  const ethBytes = Buffer.from(FX.accounts["ETH/USD"].data, "base64");
  assert.equal(pythPriceFromAccount(ethBytes, PYTH_FEED_IDS["SOL/USD"], 0, 0), null);
  const ok = pythPriceFromAccount(ethBytes, PYTH_FEED_IDS["ETH/USD"], 0, 0);
  assert.equal(ok.source, "pyth");
  assert.equal(ok.decimals, 8);
});

test("pythPriceFromAccount: stale = publish_time older than PYTH_STALE_AFTER_SECONDS at the given clock", () => {
  const bytes = Buffer.from(FX.accounts["SOL/USD"].data, "base64");
  const { publishTime } = decodePriceUpdateV2(bytes);
  assert.equal(pythPriceFromAccount(bytes, PYTH_FEED_IDS["SOL/USD"], 0, publishTime + 10).stale, false);
  assert.equal(pythPriceFromAccount(bytes, PYTH_FEED_IDS["SOL/USD"], 0, publishTime + PYTH_STALE_AFTER_SECONDS + 1).stale, true);
});

// Source selection: Pyth (read from the same Solana RPC the DEX already uses)
// is primary; the EVM Oracle Gateway is the fallback. A fresh Pyth price wins;
// a stale Pyth price loses to a fresh gateway price; with nothing fresh, the
// freshest available is shown flagged stale; with nothing at all, null.
const P = (over) => ({ price: 100, decimals: 8, updatedAt: 1000, stale: false, source: "pyth", ...over });
const G = (over) => ({ price: 99, decimals: 8, updatedAt: 900, stale: false, source: "gateway", ...over });
test("choosePrice: fresh Pyth beats a fresh gateway price", () => { assert.equal(choosePrice(P(), G()).source, "pyth"); });
test("choosePrice: stale Pyth loses to a fresh gateway price", () => { assert.equal(choosePrice(P({ stale: true }), G()).source, "gateway"); });
test("choosePrice: both stale -> the more recently updated one, still flagged stale", () => {
  const c = choosePrice(P({ stale: true, updatedAt: 500 }), G({ stale: true, updatedAt: 900 }));
  assert.equal(c.source, "gateway"); assert.equal(c.stale, true);
});
test("choosePrice: only one side present -> that side; none -> null", () => {
  assert.equal(choosePrice(null, G()).source, "gateway");
  assert.equal(choosePrice(P(), null).source, "pyth");
  assert.equal(choosePrice(null, null), null);
});
