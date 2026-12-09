import { test } from "node:test";
import assert from "node:assert/strict";
import { answerPrice } from "./priceRoute.mjs";

const cfg = { oracle: { feeds: { "SOL/USD": "0xa" } }, dex: { tiers: [{ pairId: "USDC-SOL", mintA: "mA", mintB: "mB", symbols: { A: "USDC", B: "SOL" } }] } };
const entry = (price) => ({ price, decimals: 8, updatedAt: 1, stale: false, source: "t" });
const harness = () => {
  const asked = [];
  const resolve = async (list) => { asked.push([...list]); return Object.fromEntries(list.map((s) => [s, entry(1)])); };
  return { asked, resolve };
};
const ask = (qs, h, maxSymbols = 5) => answerPrice({ params: new URLSearchParams(qs), cfg, resolve: h.resolve, maxSymbols });

test("symbols: configured ones are priced, an unconfigured one is null and never reaches the resolver", async () => {
  const h = harness();
  const r = await ask("symbols=SOL,EVIL,USDC", h);
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.body.prices), ["SOL", "EVIL", "USDC"]);
  assert.equal(r.body.prices.EVIL, null);
  assert.equal(r.body.prices.SOL.price, 1);
  assert.deepEqual(h.asked, [["SOL", "USDC"]]);
});

test("symbols: only unconfigured names means no resolver call at all", async () => {
  const h = harness();
  const r = await ask("symbols=A,B", h);
  assert.deepEqual(r.body, { prices: { A: null, B: null } });
  assert.deepEqual(h.asked, []);
});

test("symbols: more distinct names than the cap is refused with 400 before anything is read", async () => {
  const h = harness();
  const r = await ask("symbols=A,B,C,D,E,F", h);
  assert.equal(r.status, 400);
  assert.match(r.body.error, /at most 5/i);
  assert.deepEqual(h.asked, []);
});

test("symbols: a repeated name counts once", async () => {
  const h = harness();
  const r = await ask("symbols=SOL,SOL,SOL,SOL,SOL,SOL,SOL", h);
  assert.equal(r.status, 200);
  assert.deepEqual(h.asked, [["SOL"]]);
});

test("a single symbol answers as before; the default is SOL; an unconfigured one has the empty shape", async () => {
  const h = harness();
  assert.deepEqual((await ask("symbol=USDC", h)).body, { symbol: "USDC", ...entry(1) });
  assert.equal((await ask("", h)).body.symbol, "SOL");
  const none = await ask("symbol=EVIL", h);
  assert.deepEqual(none.body, { symbol: "EVIL", price: null, decimals: null, updatedAt: null, stale: null, source: null });
  assert.deepEqual(h.asked, [["USDC"], ["SOL"]]);
});
