// /api/token and /api/tokens say whether a token is verified (the Rome registry or Jupiter's verified list) only with the
// open-pools switch on; with it off the bodies are what they always were. baseSymbol is internal and never served.
import { test } from "node:test";
import assert from "node:assert/strict";
import { configuredIdentities, identityBody } from "./tokenApi.mjs";
import { isVerifiedSource } from "../priceByMint.mjs";

const id = { mint: "M", symbol: "USDC (7vfC…voxs)", baseSymbol: "USDC", name: "x", source: "chain", logo: false };

test("identityBody: switch off is today's five fields, whatever the service answered", () => {
  assert.deepEqual(identityBody(id, false), { mint: "M", symbol: "USDC (7vfC…voxs)", name: "x", source: "chain", logo: false });
  assert.deepEqual(Object.keys(identityBody(id, false)), ["mint", "symbol", "name", "source", "logo"]);
});

test("identityBody: switch on adds verified, true only for the registry and Jupiter", () => {
  assert.equal(identityBody(id, true).verified, false);
  assert.equal(identityBody({ ...id, source: "registry" }, true).verified, true);
  assert.equal(identityBody({ ...id, source: "jupiter" }, true).verified, true);
  assert.equal(identityBody({ ...id, source: "none" }, true).verified, false);
  assert.equal("baseSymbol" in identityBody(id, true), false);
});

test("isVerifiedSource lives with the shared pricing rules", () => {
  assert.equal(isVerifiedSource("registry"), true);
  assert.equal(isVerifiedSource("chain"), false);
});

test("configuredIdentities: the configured tokens are verified by the config itself (only said with the switch on)", async () => {
  const service = { identity: async () => ({ ...id, source: "chain", symbol: "X" }) };
  const list = [{ mint: "M", symbol: "USDC" }];
  assert.deepEqual(await configuredIdentities({}, list, service), [{ mint: "M", symbol: "USDC", name: "x", logo: false }]);
  assert.deepEqual(await configuredIdentities({}, list, service, true), [{ mint: "M", symbol: "USDC", name: "x", logo: false, verified: true }]);
  const down = { identity: async () => { throw new Error("x"); } };
  assert.deepEqual(await configuredIdentities({}, list, down, true), [{ mint: "M", symbol: "USDC", name: "", logo: false, verified: true }]);
});

// A pool still "Indexing..." is read on chain by the page, which has only /api/token to name them, so the response says which configured token a look-alike copies,
// by the same rule the indexer stores (lookalikeOf over the token's own symbol).
test("identityBody: switch on names the configured mint a look-alike copies; the configured token and any other token say null; switch off says nothing", () => {
  const configured = new Map([["USDC_MINT", "USDC"], ["SOL_MINT", "SOL"]]);
  assert.equal(identityBody({ ...id, mint: "FAKE" }, true, configured).lookalikeOf, "USDC_MINT");
  assert.equal(identityBody({ ...id, mint: "USDC_MINT" }, true, configured).lookalikeOf, null);
  assert.equal(identityBody({ ...id, mint: "OTHER", baseSymbol: "FOO", symbol: "FOO" }, true, configured).lookalikeOf, null);
  assert.equal(identityBody({ ...id, mint: "FAKE", baseSymbol: undefined, symbol: "usdc" }, true, configured).lookalikeOf, "USDC_MINT");
  assert.equal("lookalikeOf" in identityBody({ ...id, mint: "FAKE" }, false, configured), false);
  assert.equal(identityBody({ ...id, mint: "FAKE" }, true).lookalikeOf, null); // no configured list given: nothing to compare with
});
