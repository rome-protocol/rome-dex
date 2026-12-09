// Drift guard: the oracle feed addresses in chains.yaml must be the registry's current ones (the chain registry, chains/<id>-<name>/oracle.json),
// or a named exception with its reason. The registry side is a pinned snapshot (registryFeeds.snapshot.json).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { load } from "js-yaml";
import { chainsOf, compareFeeds, snapshotEntry } from "./registryFeeds.mjs";

const A = "0x00000000000000000000000000000000000000aa";
const B = "0x00000000000000000000000000000000000000bb";
const C = "0x00000000000000000000000000000000000000cc";
const chain = (chainId, feeds) => ({ chainId, oracle: { feeds } });
const snap = (feeds, status = "live") => ({ status, feeds });

test("snapshotEntry keeps only the plain, non-retired X/USD feeds and the chain status", () => {
  const e = snapshotEntry(
    { status: "live" },
    { feeds: {
      "SOL/USD": { address: A, source: "pyth" },
      "SOL/USD-BOOK": { address: B, source: "book" },
      "SOL/USD-SB": { address: B, source: "switchboard", status: "retired" },
      "JTO/USD": { address: C, source: "pyth", status: "retired" },
    } },
  );
  assert.deepEqual(e, { status: "live", feeds: { "SOL/USD": A } });
});

test("compareFeeds: matching addresses (any case) are no drift", () => {
  const r = compareFeeds([chain("1", { "SOL/USD": A.toUpperCase().replace("0X", "0x") })], { 1: snap({ "SOL/USD": A }) }, {});
  assert.deepEqual(r, { drift: [], unneededExceptions: [], skipped: [] });
});

test("compareFeeds: a superseded address is drift, naming chain, pair and both addresses", () => {
  const r = compareFeeds([chain("1", { "SOL/USD": A })], { 1: snap({ "SOL/USD": B }) }, {});
  assert.deepEqual(r.drift, [{ chainId: "1", pair: "SOL/USD", app: A, registry: B }]);
});

test("compareFeeds: a pair the registry does not list is drift (registry: null)", () => {
  const r = compareFeeds([chain("1", { "SOL/USD": A })], { 1: snap({}) }, {});
  assert.deepEqual(r.drift, [{ chainId: "1", pair: "SOL/USD", app: A, registry: null }]);
});

test("compareFeeds: a chain missing from the snapshot is drift for each of its feeds", () => {
  const r = compareFeeds([chain("9", { "SOL/USD": A })], {}, {});
  assert.deepEqual(r.drift, [{ chainId: "9", pair: "SOL/USD", app: A, registry: null }]);
});

test("compareFeeds: a chain without feeds is never drift", () => {
  assert.deepEqual(compareFeeds([chain("1", {})], { 1: snap({ "SOL/USD": B }) }, {}).drift, []);
});

test("compareFeeds: a retired registry chain is skipped, not compared", () => {
  const r = compareFeeds([chain("1", { "SOL/USD": A })], { 1: snap({ "SOL/USD": B }, "retired") }, {});
  assert.deepEqual(r, { drift: [], unneededExceptions: [], skipped: ["1"] });
});

test("compareFeeds: an exception covers the drift only for the address it names", () => {
  const ex = { 1: { "SOL/USD": { address: A, registryAddress: B, reason: "registry adapter reverts" } } };
  assert.deepEqual(compareFeeds([chain("1", { "SOL/USD": A })], { 1: snap({ "SOL/USD": B }) }, ex).drift, []);
  assert.equal(compareFeeds([chain("1", { "SOL/USD": C })], { 1: snap({ "SOL/USD": B }) }, ex).drift.length, 1);
});

test("compareFeeds: an exception is drift once the registry lists another address than the one it overrides", () => {
  const ex = { 1: { "SOL/USD": { address: A, registryAddress: B, reason: "registry adapter reverts" } } };
  const r = compareFeeds([chain("1", { "SOL/USD": A })], { 1: snap({ "SOL/USD": C }) }, ex);
  assert.deepEqual(r.drift, [{ chainId: "1", pair: "SOL/USD", app: A, registry: C, exceptionFor: B }]);
  assert.deepEqual(r.unneededExceptions, []);
  // an exception with no registryAddress is never a silent pass
  const old = { 1: { "SOL/USD": { address: A, reason: "no registry address recorded" } } };
  assert.equal(compareFeeds([chain("1", { "SOL/USD": A })], { 1: snap({ "SOL/USD": C }) }, old).drift.length, 1);
});

test("compareFeeds: an exception the registry has caught up with is reported, so the list stays short", () => {
  const ex = { 1: { "SOL/USD": { address: A, registryAddress: C, reason: "old" } } };
  const r = compareFeeds([chain("1", { "SOL/USD": B })], { 1: snap({ "SOL/USD": B }) }, ex);
  assert.deepEqual(r.drift, []);
  assert.deepEqual(r.unneededExceptions, [{ chainId: "1", pair: "SOL/USD" }]);
});

test("chainsOf reads chains.yaml (`chains`) and the deployment's group_vars (`rome_dex_chains`), and refuses anything else", () => {
  const list = [chain("1", { "SOL/USD": A })];
  assert.equal(chainsOf({ chains: list }), list);
  const deployVars = load("rome_dex_domain: x\nrome_dex_chains:\n  - chainId: '121214'\n    name: Martius\n    oracle:\n      feeds:\n        SOL/USD: \"" + A + "\"\n");
  const got = chainsOf(deployVars);
  assert.deepEqual(compareFeeds(got, { 121214: snap({ "SOL/USD": B }) }, {}).drift, [{ chainId: "121214", pair: "SOL/USD", app: A, registry: B }]);
  assert.throws(() => chainsOf({ other: [] }), /no chain list/);
  assert.throws(() => chainsOf(null), /no chain list/);
});

test("every exception carries a reason", () => {
  const ex = JSON.parse(readFileSync(fileURLToPath(new URL("./registryFeeds.exceptions.json", import.meta.url)), "utf8"));
  for (const [id, pairs] of Object.entries(ex)) for (const [pair, e] of Object.entries(pairs)) {
    assert.ok(typeof e.reason === "string" && e.reason.length > 20, `${id} ${pair} needs a reason`);
    assert.match(e.address, /^0x[0-9a-fA-F]{40}$/);
    assert.match(e.registryAddress, /^0x[0-9a-fA-F]{40}$/, `${id} ${pair} names the registry address it overrides`);
  }
});

test("chains.yaml feed addresses match the pinned registry snapshot (or a named exception)", () => {
  const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
  const chains = load(read("../chains.yaml")).chains;
  const snapshot = JSON.parse(read("./registryFeeds.snapshot.json")).chains;
  const exceptions = JSON.parse(read("./registryFeeds.exceptions.json"));
  const r = compareFeeds(chains, snapshot, exceptions);
  assert.deepEqual(r.drift, [], "chains.yaml feeds differ from the registry: update chains.yaml (or refresh the pinned snapshot)");
  assert.deepEqual(r.unneededExceptions, [], "an exception in registryFeeds.exceptions.json is no longer needed: remove it");
});
