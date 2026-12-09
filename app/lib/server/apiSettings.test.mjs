import { test } from "node:test";
import assert from "node:assert/strict";
import { readPriceSettings, readOwnerReadSettings, PRICE_DEFAULTS, OWNER_READ_DEFAULTS } from "./apiSettings.mjs";

test("price settings: the defaults, and each setting overrides its own value", () => {
  assert.deepEqual(readPriceSettings({}), PRICE_DEFAULTS);
  const s = readPriceSettings({ PRICE_CACHE_TTL_MS: "5000", PRICE_CACHE_MAX_ENTRIES: "40", PRICE_MAX_SYMBOLS: "8" });
  assert.deepEqual(s, { ttlMs: 5000, maxEntries: 40, maxSymbols: 8 });
});

test("owner-read settings: the defaults, and each setting overrides its own value", () => {
  assert.deepEqual(readOwnerReadSettings({}), OWNER_READ_DEFAULTS);
  const s = readOwnerReadSettings({ OWNER_READ_CACHE_TTL_MS: "3000", OWNER_READ_CACHE_MAX_ENTRIES: "9", OWNER_READ_MAX_PER_MINUTE: "5" });
  assert.deepEqual(s, { ttlMs: 3000, maxEntries: 9, perMinute: 5 });
});

test("a setting that is not a positive number is ignored", () => {
  for (const bad of ["0", "-3", "abc", ""]) {
    assert.deepEqual(readPriceSettings({ PRICE_MAX_SYMBOLS: bad, PRICE_CACHE_TTL_MS: bad }), PRICE_DEFAULTS);
    assert.deepEqual(readOwnerReadSettings({ OWNER_READ_MAX_PER_MINUTE: bad }), OWNER_READ_DEFAULTS);
  }
});
