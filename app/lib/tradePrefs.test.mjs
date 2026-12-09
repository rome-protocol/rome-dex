// The remembered Market/Limit/DCA tab and slippage: one versioned key per Rome chain, every access guarded, every value checked on read.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TABS, DEFAULT_TAB, storageKey, defaultPrefs, loadTradePrefs, savedTradePrefs, saveTradePrefs, slipStateFromBps } from "./tradePrefs.mjs";
import { DEFAULT_SLIPPAGE_BPS, MAX_SLIPPAGE_BPS } from "./quoteGuard.mjs";

const memory = (seed = {}) => {
  const m = new Map(Object.entries(seed));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, _m: m };
};
const throwing = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); }, removeItem() { throw new Error("blocked"); } };

test("the key is versioned and per Rome chain", () => {
  assert.equal(storageKey("200010"), "rome-dex:trade:v1:200010");
  assert.notEqual(storageKey("121212"), storageKey("200010"));
});

test("the defaults are today's: Market and 0.5%", () => {
  assert.deepEqual(TABS, ["market", "limit", "dca"]);
  assert.equal(DEFAULT_TAB, "market");
  assert.deepEqual(defaultPrefs(), { tab: "market", slipBps: DEFAULT_SLIPPAGE_BPS });
  assert.equal(DEFAULT_SLIPPAGE_BPS, 50);
});

test("a fresh browser, no storage, or no chain gives the defaults", () => {
  assert.deepEqual(loadTradePrefs(memory(), "1"), defaultPrefs());
  assert.deepEqual(loadTradePrefs(null, "1"), defaultPrefs());
  assert.deepEqual(loadTradePrefs(undefined, "1"), defaultPrefs());
  assert.deepEqual(loadTradePrefs(memory(), ""), defaultPrefs());
  assert.deepEqual(loadTradePrefs(memory(), undefined), defaultPrefs());
});

test("save then load gives the same values, per chain", () => {
  const s = memory();
  assert.equal(saveTradePrefs(s, "1", { tab: "limit", slipBps: 100 }), true);
  assert.deepEqual(loadTradePrefs(s, "1"), { tab: "limit", slipBps: 100 });
  assert.deepEqual(loadTradePrefs(s, "2"), defaultPrefs()); // another chain keeps its own
  assert.deepEqual(JSON.parse(s._m.get("rome-dex:trade:v1:1")), { tab: "limit", slipBps: 100 });
});

test("saving one value keeps the other", () => {
  const s = memory();
  saveTradePrefs(s, "1", { tab: "dca" });
  saveTradePrefs(s, "1", { slipBps: 25 });
  assert.deepEqual(loadTradePrefs(s, "1"), { tab: "dca", slipBps: 25 });
});

test("the tab must be one of the three, the slippage a whole number inside 1 to the allowed maximum; each is checked on its own", () => {
  const at = (v) => loadTradePrefs(memory({ "rome-dex:trade:v1:1": JSON.stringify(v) }), "1");
  assert.deepEqual(at({ tab: "swap", slipBps: 100 }), { tab: "market", slipBps: 100 });
  assert.deepEqual(at({ tab: "limit", slipBps: 0 }), { tab: "limit", slipBps: 50 });
  assert.deepEqual(at({ tab: "limit", slipBps: MAX_SLIPPAGE_BPS + 1 }), { tab: "limit", slipBps: 50 });
  assert.deepEqual(at({ tab: "limit", slipBps: MAX_SLIPPAGE_BPS }), { tab: "limit", slipBps: MAX_SLIPPAGE_BPS });
  assert.deepEqual(at({ tab: "dca", slipBps: 1 }), { tab: "dca", slipBps: 1 });
  assert.deepEqual(at({ tab: "dca", slipBps: 12.5 }), { tab: "dca", slipBps: 50 });
  assert.deepEqual(at({ tab: "dca", slipBps: "100" }), { tab: "dca", slipBps: 50 });
  assert.deepEqual(at({ tab: 3, slipBps: null }), defaultPrefs());
  assert.deepEqual(at({}), defaultPrefs());
});

test("bad text, a non-object, or a throwing storage gives the defaults and never throws", () => {
  for (const raw of ["{nope", "[]", "null", '"limit"', "3", ""]) {
    assert.deepEqual(loadTradePrefs(memory({ "rome-dex:trade:v1:1": raw }), "1"), defaultPrefs());
  }
  assert.deepEqual(loadTradePrefs(throwing, "1"), defaultPrefs());
});

test("saving reports false when it cannot, and never throws", () => {
  assert.equal(saveTradePrefs(throwing, "1", { tab: "limit" }), false);
  assert.equal(saveTradePrefs(null, "1", { tab: "limit" }), false);
  assert.equal(saveTradePrefs(memory(), "", { tab: "limit" }), false);
  // a bad value is not written
  const s = memory();
  saveTradePrefs(s, "1", { tab: "nope", slipBps: 999999 });
  assert.deepEqual(loadTradePrefs(s, "1"), defaultPrefs());
});

test("savedTradePrefs says only what is saved and valid: null for the rest, so a chain with nothing saved changes nothing", () => {
  assert.deepEqual(savedTradePrefs(memory(), "1"), { tab: null, slipBps: null });
  assert.deepEqual(savedTradePrefs(null, "1"), { tab: null, slipBps: null });
  assert.deepEqual(savedTradePrefs(throwing, "1"), { tab: null, slipBps: null });
  const at = (v) => savedTradePrefs(memory({ "rome-dex:trade:v1:1": typeof v === "string" ? v : JSON.stringify(v) }), "1");
  assert.deepEqual(at({ tab: "dca", slipBps: 25 }), { tab: "dca", slipBps: 25 });
  assert.deepEqual(at({ tab: "limit" }), { tab: "limit", slipBps: null });
  assert.deepEqual(at({ tab: "swap", slipBps: 0 }), { tab: null, slipBps: null });
  assert.deepEqual(at("{nope"), { tab: null, slipBps: null });
  const s = memory();
  saveTradePrefs(s, "1", { tab: "limit" }); // a save writes only what it was given
  assert.deepEqual(JSON.parse(s._m.get("rome-dex:trade:v1:1")), { tab: "limit" });
  assert.deepEqual(savedTradePrefs(s, "1"), { tab: "limit", slipBps: null });
  assert.deepEqual(loadTradePrefs(s, "1"), { tab: "limit", slipBps: 50 });
  assert.deepEqual(savedTradePrefs(s, "2"), { tab: null, slipBps: null });
});

test("a stored slippage becomes the settings chip's state: a preset when it is one, else Custom with its text", () => {
  assert.deepEqual(slipStateFromBps(10), { preset: "0.1", custom: "" });
  assert.deepEqual(slipStateFromBps(50), { preset: "0.5", custom: "" });
  assert.deepEqual(slipStateFromBps(100), { preset: "1", custom: "" });
  assert.deepEqual(slipStateFromBps(30), { preset: "custom", custom: "0.3" });
  assert.deepEqual(slipStateFromBps(225), { preset: "custom", custom: "2.25" });
  assert.deepEqual(slipStateFromBps(5000), { preset: "custom", custom: "50" });
});
