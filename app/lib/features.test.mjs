import { test } from "node:test";
import assert from "node:assert/strict";
import { FEATURES, canonicalWallet, featureOn, featureServed, hashWallet, isOn, parseFeatures, readServed, serveFeatures } from "./features.mjs";

const EVM = "0x7a3fc91e0000000000000000000000000000c91e";
const EVM2 = "0x1111111111111111111111111111111111111111";
const SOL = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU"; // a public key: mixed case matters
const SOL2 = "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T";
const known = ["alpha", "beta"];
const allOff = { alpha: "off", beta: "off" };

test("the features the app gates are defined, each with a description", () => {
  assert.deepEqual(FEATURES.map((f) => f.name), ["swap", "liquidity", "create-pool", "create-clmm", "clmm", "farm", "orders", "theme", "trade-polish", "open-pools", "analytics-pools"]);
  for (const f of FEATURES) assert.ok(f.description.length > 20);
});

test("unset, empty or blank setting: everything off with one warning", () => {
  for (const raw of [undefined, "", "  "]) {
    const r = parseFeatures(raw, known);
    assert.deepEqual(r.states, allOff);
    assert.equal(r.warnings.length, 1);
  }
});

test("bad JSON or not an object: everything off with one warning, never a throw", () => {
  for (const raw of ["{nope", "[]", "null", '"on"', "3"]) {
    const r = parseFeatures(raw, known);
    assert.deepEqual(r.states, allOff);
    assert.equal(r.warnings.length, 1);
  }
});

test("on and off are read; a feature the setting leaves out is off", () => {
  assert.deepEqual(parseFeatures('{"alpha":"on"}', known).states, { alpha: "on", beta: "off" });
  assert.deepEqual(parseFeatures('{"alpha":"off","beta":"on"}', known).states, { alpha: "off", beta: "on" });
});

test("an unknown feature name is ignored with a warning", () => {
  const r = parseFeatures('{"alpha":"on","gamma":"on"}', known);
  assert.deepEqual(r.states, { alpha: "on", beta: "off" });
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /"gamma"/);
});

test("an EVM list is lower-cased; a Solana list keeps its case; a mixed list holds both", () => {
  assert.deepEqual(parseFeatures(JSON.stringify({ alpha: [EVM.toUpperCase().replace("0X", "0x")] }), known).states.alpha, [EVM]);
  assert.deepEqual(parseFeatures(JSON.stringify({ alpha: [SOL, SOL2] }), known).states.alpha, [SOL, SOL2]);
  assert.deepEqual(parseFeatures(JSON.stringify({ alpha: [EVM, SOL] }), known).states.alpha, [EVM, SOL]);
});

test("a malformed entry turns that feature off and keeps the others", () => {
  for (const bad of ['"yes"', "true", "1", "[1]", '["0x12"]', '["not a wallet"]', `["${EVM}","0xzz"]`, `["${SOL.slice(0, 20)}"]`, `["${SOL}0"]`, '["0OIl' + "1".repeat(30) + '"]', "{}", "null"]) {
    const r = parseFeatures(`{"alpha":${bad},"beta":"on"}`, known);
    assert.deepEqual(r.states, { alpha: "off", beta: "on" }, bad);
    assert.equal(r.warnings.length, 1, bad);
  }
});

test("canonicalWallet: EVM lower-cased, Solana exact, anything else null", () => {
  assert.equal(canonicalWallet(EVM.toUpperCase().replace("0X", "0x")), EVM);
  assert.equal(canonicalWallet(SOL), SOL);
  assert.equal(canonicalWallet(SOL.toLowerCase()), SOL.toLowerCase()); // still a well-formed key, a different one
  for (const bad of ["", "0x12", "abc", undefined, null, 5]) assert.equal(canonicalWallet(bad), null);
});

test("hashWallet is SHA-256 of the canonical wallet", async () => {
  assert.equal(await hashWallet("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"); // not a wallet: hashed as it is
  assert.equal(await hashWallet(EVM.toUpperCase().replace("0X", "0x")), await hashWallet(EVM));
  assert.notEqual(await hashWallet(SOL), await hashWallet(SOL.toLowerCase()));
});

test("the served state names every feature and never holds a raw address or key", async () => {
  const off = await serveFeatures({});
  assert.deepEqual(Object.keys(off), FEATURES.map((f) => f.name));
  assert.ok(Object.values(off).every((v) => v === "off"));
  const served = await serveFeatures({ swap: [EVM, SOL], clmm: "on" });
  assert.deepEqual(served.swap, { wallets: [await hashWallet(EVM), await hashWallet(SOL)] });
  assert.equal(served.clmm, "on");
  const text = JSON.stringify(served);
  assert.ok(!text.includes(EVM) && !text.includes(SOL) && !text.includes("0x"));
});

test("isOn: everyone, nobody, or a listed EVM or Solana wallet only", async () => {
  const served = await serveFeatures({ swap: [EVM.replace("0x7a3f", "0x7A3F"), SOL] });
  const s = served.swap;
  assert.equal(isOn("on"), true);
  assert.equal(isOn("off", await hashWallet(EVM)), false);
  assert.equal(isOn(s, await hashWallet(EVM)), true);
  assert.equal(isOn(s, await hashWallet(EVM.toUpperCase().replace("0X", "0x"))), true);
  assert.equal(isOn(s, await hashWallet(SOL)), true);
  assert.equal(isOn(s, await hashWallet(SOL.toLowerCase())), false); // Solana keys are case-sensitive
  assert.equal(isOn(s, await hashWallet(EVM2)), false);
  assert.equal(isOn(s, await hashWallet(SOL2)), false);
  assert.equal(isOn(s), false); // no wallet yet, or its hash is not ready
  assert.equal(isOn(undefined), false);
});

test("readServed: what the server sends is read; anything missing or malformed is off", () => {
  assert.equal(readServed({ swap: "on" }).swap, "on");
  assert.deepEqual(readServed({ swap: { wallets: ["ab"] } }).swap, { wallets: ["ab"] });
  for (const bad of [undefined, null, "on", [], {}, { swap: "yes" }, { swap: { wallets: "ab" } }, { swap: { wallets: [1] } }]) {
    assert.equal(readServed(bad).swap, "off");
  }
  assert.deepEqual(Object.keys(readServed(undefined)), FEATURES.map((f) => f.name));
});

test("parseFeatures: a 40-hex entry without 0x warns but is still kept as a Solana key", () => {
  const bare = "abcdef1234567891abcdef1234567891abcdef12"; // no 0: passes the Solana pattern
  const r = parseFeatures(JSON.stringify({ swap: [bare] }));
  assert.deepEqual(r.states.swap, [bare]);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /"swap".*40 hex characters without 0x/);
  // A real Solana key and a proper 0x address raise no warning.
  assert.deepEqual(parseFeatures(JSON.stringify({ swap: [SOL, EVM] })).warnings, []);
});

test("featureOn: only a plain \"on\" counts; a wallet list, off, a missing name or a broken setting are off (analytics are the same for every viewer)", () => {
  const env = (o) => ({ ROME_DEX_FEATURES: JSON.stringify(o) });
  assert.equal(featureOn(env({ "analytics-pools": "on" }), "analytics-pools"), true);
  assert.equal(featureOn(env({ "analytics-pools": "off" }), "analytics-pools"), false);
  assert.equal(featureOn(env({ "analytics-pools": [EVM] }), "analytics-pools"), false);
  assert.equal(featureOn(env({ swap: "on" }), "analytics-pools"), false);
  assert.equal(featureOn({ ROME_DEX_FEATURES: "{nope" }, "analytics-pools"), false);
  assert.equal(featureOn({}, "analytics-pools"), false);
});

test("featureServed: on and a wallet list serve, off, unset, an empty list and bad JSON do not", () => {
  const env = (v) => ({ ROME_DEX_FEATURES: v });
  assert.equal(featureServed(env('{"orders":"on"}'), "orders"), true);
  assert.equal(featureServed(env(`{"orders":["${SOL}"]}`), "orders"), true);
  assert.equal(featureServed(env('{"orders":"off"}'), "orders"), false);
  assert.equal(featureServed(env("{}"), "orders"), false);
  assert.equal(featureServed(env('{"orders":[]}'), "orders"), false);
  assert.equal(featureServed(env("{nope"), "orders"), false);
  assert.equal(featureServed({}, "orders"), false);
  assert.equal(featureServed(env('{"orders":"on"}'), "clmm"), false);
});
