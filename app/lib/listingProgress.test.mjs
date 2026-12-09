// listingProgress.mjs: why an open pool is unlisted and how far it is from the listing, in one line. Facts only; no hysteresis (a pool below the floor is unlisted).
import test from "node:test";
import assert from "node:assert/strict";
import { listingProgress } from "./listingProgress.mjs";

const tok = (symbol, over = {}) => ({ mint: `M${symbol}`, symbol, verified: true, lookalikeOf: null, configured: false, ...over });
const row = (over = {}) => ({
  listed: false, routable: true, tokenA: tok("FOO"), tokenB: tok("SOL", { configured: true }),
  listing: { status: "unlisted", reason: "priced value below the floor", tvlUsd: 840, floorUsd: 1000 }, ...over,
});

test("a listed pool has no progress line", () => {
  assert.equal(listingProgress(row({ listed: true, listing: { status: "listed", reason: null, tvlUsd: 5000, floorUsd: 1000 } })), null);
});

test("below the floor: the priced value and the floor", () => {
  assert.equal(listingProgress(row()), "$840 priced · $1,000 to list");
  assert.equal(listingProgress(row({ listing: { status: "unlisted", reason: "priced value below the floor", tvlUsd: 999.6, floorUsd: 2500 } })), "$999 priced · $2,500 to list");
  assert.equal(listingProgress(row({ listing: { status: "unlisted", reason: "priced value below the floor", tvlUsd: 3.5, floorUsd: 1000 } })), "$3.50 priced · $1,000 to list");
});

test("a floor the row does not carry is the default $1,000", () => {
  assert.equal(listingProgress(row({ listing: { status: "unlisted", reason: "priced value below the floor", tvlUsd: 840 } })), "$840 priced · $1,000 to list");
});

test("a token that is not verified is named", () => {
  assert.equal(listingProgress(row({ tokenA: tok("FOO", { verified: false }), listing: { status: "unlisted", reason: "a token is not verified", tvlUsd: 4000, floorUsd: 1000 } })), "Token not verified: FOO");
  assert.equal(listingProgress(row({ tokenA: tok("FOO", { verified: false }), tokenB: tok("BAR", { verified: false }), listing: { status: "unlisted", reason: "neither token is verified", tvlUsd: null, floorUsd: 1000 } })), "Tokens not verified: FOO, BAR");
});

test("no price on either token", () => {
  assert.equal(listingProgress(row({ listing: { status: "unlisted", reason: "no USD price for either token", tvlUsd: null, floorUsd: 1000 } })), "No USD price for either token");
});

test("one token without a USD price: the reason, at any priced value (adding value never lists it)", () => {
  for (const tvlUsd of [5000, 840]) assert.equal(listingProgress(row({ listing: { status: "unlisted", reason: "a token has no USD price", tvlUsd, floorUsd: 1000 } })), "A token has no USD price");
});

test("a pool that cannot be traded here (Token-2022), or any other reason, says the listing's reason", () => {
  assert.equal(listingProgress(row({ routable: false, listing: { status: "unlisted", reason: "not routable (a token is not a classic SPL token)", tvlUsd: null, floorUsd: 1000 } })), "Not routable (a token is not a classic SPL token)");
  assert.equal(listingProgress(row({ listing: { status: "unlisted", reason: "price feed unavailable", tvlUsd: null, floorUsd: 1000 } })), "Price feed unavailable");
});

test("a pool that is not indexed yet says it is indexing", () => {
  assert.equal(listingProgress(row({ indexing: true, listing: { status: "unlisted", reason: null, tvlUsd: null } })), "Indexing…");
});

test("no listing facts at all: nothing to say", () => {
  assert.equal(listingProgress(row({ listing: undefined })), null);
});
