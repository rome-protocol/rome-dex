// The gateway's staleness rule: the oracle keeper refreshes the Pyth PDA about every 306 s, so a price that old is fresh.
import test from "node:test";
import assert from "node:assert/strict";
import { STALE_AFTER_SECONDS, feedFor, fetchGatewayPrice, isStale } from "./oracleGateway.mjs";

const word = (n) => BigInt(n).toString(16).padStart(64, "0");

/** A feed whose last update was `ageSeconds` ago, read through a stubbed eth_call. */
async function priceAged(ageSeconds) {
  const realFetch = globalThis.fetch;
  const now = Math.floor(Date.now() / 1000);
  globalThis.fetch = async (_url, init) => {
    const { params } = JSON.parse(init.body);
    const data = params[0].data;
    const result = data === "0xfeaf968c"
      ? "0x" + word(1) + word(9_000_000_000) + word(now - ageSeconds) + word(now - ageSeconds) + word(1)
      : "0x" + word(8);
    return { json: async () => ({ result }) };
  };
  try {
    return await fetchGatewayPrice("SOL", "http://rpc.invalid", { "SOL/USD": "0x0000000000000000000000000000000000000001" });
  } finally {
    globalThis.fetch = realFetch;
  }
}

test("staleness window is 900 s", () => { assert.equal(STALE_AFTER_SECONDS, 900); });

test("isStale: 306 s (one keeper cycle) is fresh, 900 s is fresh, 901 s is stale, never updated is stale", () => {
  const now = 1_800_000_000;
  assert.equal(isStale(now - 306, now), false);
  assert.equal(isStale(now - 900, now), false);
  assert.equal(isStale(now - 901, now), true);
  assert.equal(isStale(0, now), true);
});

test("fetchGatewayPrice: a price aged 306 s is fresh, 901 s is stale", async () => {
  assert.equal((await priceAged(306)).stale, false);
  assert.equal((await priceAged(901)).stale, true);
  assert.equal((await priceAged(306)).price, 90);
});

test("feedFor: a symbol or an X/USD pair; a symbol with no known pair uses the chain's \"<SYM>/USD\" feed, so a later gateway feed is config only", () => {
  const feeds = { "SOL/USD": "0xsol", "ROME/USD": "0xrome", USDC: "0xdirect" };
  assert.equal(feedFor("SOL", feeds), "0xsol");
  assert.equal(feedFor("wsol", feeds), "0xsol");
  assert.equal(feedFor("SOL/USD", feeds), "0xsol");
  assert.equal(feedFor("USDC", feeds), "0xdirect");
  assert.equal(feedFor("ROME", feeds), "0xrome");
  assert.equal(feedFor("rome", feeds), "0xrome");
  assert.equal(feedFor("ROME", { "SOL/USD": "0xsol" }), null);
  assert.equal(feedFor("", feeds), null);
});
