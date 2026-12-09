// A USD price follows the MINT, never a symbol. A token that calls itself "USDC" is not USDC.
import { test } from "node:test";
import assert from "node:assert/strict";
import { configuredMintSymbols, lookalikeOf, priceEntryForMint, withMintKeys, sidePrice } from "./priceByMint.mjs";

const USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const WSOL = "So11111111111111111111111111111111111111112";
const FAKE = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs"; // calls itself USDC
const CLMM0 = "Bi3veaLpRmVwtkDE7ERWsPkfZEPydZcr3x7dTRDmuUHw";

const chain = {
  dex: { tiers: [{ mintA: USDC, mintB: WSOL, pairId: "USDC-SOL", symbols: { A: "USDC", B: "SOL" } }, { mintA: USDC, mintB: WSOL, pairId: "USDC-SOL" }] },
  clmm: { pools: [{ mint0: CLMM0, symbol0: "tRDA", mint1: WSOL, symbol1: "SOL" }] },
};
const entry = (price) => ({ price, decimals: 8, updatedAt: 1, stale: false, source: "gateway" });
const bySymbol = { USDC: entry(1), SOL: entry(150), tRDA: entry(2) };

test("configuredMintSymbols: mint to symbol for the simple pools' tiers and the concentrated pools; first symbol wins", () => {
  const m = configuredMintSymbols(chain);
  assert.equal(m.get(USDC), "USDC");
  assert.equal(m.get(WSOL), "SOL");
  assert.equal(m.get(CLMM0), "tRDA");
  assert.equal(m.size, 3);
  assert.equal(configuredMintSymbols({}).size, 0);
});

test("priceEntryForMint: a configured mint is priced through the symbol the chains file gives it", () => {
  const ms = configuredMintSymbols(chain);
  assert.equal(priceEntryForMint(bySymbol, ms, USDC).price, 1);
  assert.equal(priceEntryForMint(bySymbol, ms, WSOL).price, 150);
});

test("a look-alike mint whose symbol is USDC gets NO price", () => {
  const ms = configuredMintSymbols(chain);
  assert.equal(priceEntryForMint(bySymbol, ms, FAKE), null);
  assert.equal(priceEntryForMint(bySymbol, ms, null), null);
  assert.equal(priceEntryForMint(bySymbol, ms, ""), null);
  // the same goes for a pool row: its side is priced by mint, whatever symbol the row says
  const byKey = withMintKeys(bySymbol, ms);
  assert.equal(sidePrice({ mintA: FAKE, symbolA: "USDC", mintB: WSOL, symbolB: "SOL" }, "A", byKey), null);
  assert.equal(sidePrice({ mintA: FAKE, symbolA: "USDC", mintB: WSOL, symbolB: "SOL" }, "B", byKey).price, 150);
});

test("an unconfigured mint is unpriced even when a symbol in the price list matches", () => {
  const ms = configuredMintSymbols(chain);
  const byKey = withMintKeys({ ...bySymbol, ETH: entry(2281) }, ms);
  assert.equal(sidePrice({ mintA: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM", symbolA: "ETH", mintB: USDC, symbolB: "USDC" }, "A", byKey), null);
});

test("withMintKeys keeps every symbol key and adds one key per configured mint that has a price", () => {
  const ms = configuredMintSymbols(chain);
  const byKey = withMintKeys(bySymbol, ms);
  assert.equal(byKey.USDC, bySymbol.USDC);
  assert.equal(byKey[USDC], bySymbol.USDC);
  assert.equal(byKey[WSOL], bySymbol.SOL);
  assert.equal(byKey[FAKE], undefined);
});

test("a row with no mint (the pools list with the open-pools switch off) is priced by its configured symbol, as before", () => {
  const ms = configuredMintSymbols(chain);
  const byKey = withMintKeys(bySymbol, ms);
  assert.equal(sidePrice({ symbolA: "USDC", symbolB: "SOL" }, "A", byKey).price, 1);
  assert.equal(sidePrice({ symbolA: "NOPE", symbolB: "SOL" }, "A", byKey), null);
});

test("lookalikeOf: the configured mint whose symbol (folded) this token carries although its mint differs", () => {
  const ms = configuredMintSymbols(chain);
  assert.equal(lookalikeOf("USDC", FAKE, ms), USDC);
  assert.equal(lookalikeOf("usdc", FAKE, ms), USDC);
  assert.equal(lookalikeOf("ＵＳＤＣ", FAKE, ms), USDC); // full-width letters fold to USDC
  assert.equal(lookalikeOf("USDC", USDC, ms), null);
  assert.equal(lookalikeOf("FOO", FAKE, ms), null);
  assert.equal(lookalikeOf(null, FAKE, ms), null);
});
