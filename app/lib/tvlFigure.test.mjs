// tvlFigure.mjs: how a TVL reads on every screen. Priced value only: a pool with one unpriced token shows its priced value with "partial" and names the unpriced token.
import test from "node:test";
import assert from "node:assert/strict";
import { tvlFigure, listingTvlInfo, tvlQuantities, partialHeadline } from "./tvlFigure.mjs";

const money = (n) => `$${Number(n).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;

test("no figure is a dash and carries no marker", () => {
  assert.deepEqual(tvlFigure(null, money), { text: "—", partial: false, note: null, label: "—" });
});

test("a fully priced pool is its value, no marker", () => {
  assert.deepEqual(tvlFigure({ usd: 840, partial: false, unpriced: null }, money), { text: "$840", partial: false, note: null, label: "$840" });
});

test("a partial pool: the priced value, the 'partial' marker and the unpriced token's name", () => {
  const f = tvlFigure({ usd: 840, partial: true, unpriced: "mSOL" }, money);
  assert.equal(f.text, "$840");
  assert.equal(f.partial, true);
  assert.equal(f.note, "partial · mSOL unpriced");
  assert.equal(f.label, "$840 · mSOL unpriced");
});

test("a partial pool whose unpriced token is not known still says partial", () => {
  const f = tvlFigure({ usd: 840, partial: true, unpriced: null }, money);
  assert.equal(f.note, "partial");
  assert.equal(f.label, "$840 · partial");
});

test("listingTvlInfo: an unlisted row's priced value, with the unpriced side named from the oracle prices the screen holds", () => {
  const row = { symbolA: "FOO", symbolB: "SOL", mintA: "MA", mintB: "MB", listing: { tvlUsd: 840 } };
  const side = (p) => (r, s) => p[s === "A" ? r.mintA : r.mintB] ?? null;
  assert.deepEqual(listingTvlInfo(row, side({ MB: 93 })), { usd: 840, partial: true, unpriced: "FOO" });
  assert.deepEqual(listingTvlInfo(row, side({ MA: 1 })), { usd: 840, partial: true, unpriced: "SOL" });
  assert.deepEqual(listingTvlInfo(row, side({ MA: 1, MB: 93 })), { usd: 840, partial: false, unpriced: null });
  assert.equal(listingTvlInfo({ ...row, listing: { tvlUsd: null } }, side({ MB: 93 })), null);
  assert.equal(listingTvlInfo({ ...row, listing: undefined }, side({})), null);
  // no price on either side held yet (prices still loading): the value is shown as it is, never marked from a guess
  assert.deepEqual(listingTvlInfo(row, side({})), { usd: 840, partial: false, unpriced: null });
});

test("tvlQuantities: the tooltip names the token quantities", () => {
  const t = tvlQuantities({ reserveA: "26290000000", reserveB: "8236000000", decimalsA: 9, decimalsB: 6, symbolA: "SOL", symbolB: "mSOL" });
  assert.equal(t, "26.29 SOL + 8,236 mSOL");
  assert.equal(tvlQuantities({ reserveA: null, reserveB: null, decimalsA: 9, decimalsB: 6, symbolA: "SOL", symbolB: "mSOL" }), null);
});

test("partialHeadline: a total is partial when any counted pool is partial", () => {
  assert.equal(partialHeadline([{ partial: false }, { partial: true }]), true);
  assert.equal(partialHeadline([{ partial: false }, {}]), false);
  assert.equal(partialHeadline([]), false);
});
