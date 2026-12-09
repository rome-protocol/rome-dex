import test from "node:test";
import assert from "node:assert/strict";
import { CLASSIC_TOKEN_PROGRAM, WRONG_PROGRAM_TEXT, bookEntries, mergeTiers, groupPairs, pickTier, whyNotTradeable, listedState, readGuard } from "./poolBook.mjs";

const USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const SOL = "So11111111111111111111111111111111111111112";
const FOO = "FooMint1111111111111111111111111111111111111";
const BAR = "BarMint1111111111111111111111111111111111111";
const addr = (c) => c.repeat(44).slice(0, 44);

const cfgTier = (tier, bps, over = {}) => ({
  pairId: "USDC-SOL", pairName: "USDC / SOL", poolId: bps, tier, bps, program: addr("P"), swapState: addr(String(bps)),
  authority: addr("A"), mintA: USDC, mintB: SOL, vaultA: addr("a"), vaultB: addr("b"), poolMint: addr("m"),
  decimalsA: 6, decimalsB: 9, symbolA: "USDC", symbolB: "SOL", ...over,
});
const CONFIG = [cfgTier("0.05%", 5), cfgTier("0.30%", 30)];

const tokenFacts = (mint, symbol, over = {}) => ({ mint, symbol, name: null, decimals: 6, tokenProgram: CLASSIC_TOKEN_PROGRAM, verified: true, lookalikeOf: null, configured: false, ...over });
// A row of /api/pools?open=1, an open pool.
const openRow = (over = {}) => ({
  pairId: `${FOO}-${BAR}`, pairName: "FOO / BAR", poolId: -5, tier: "0.30%", bps: 30, program: addr("P"), swapState: addr("S"),
  reserveA: "1", reserveB: "1", lpSupply: "1", feesAccruedA: "0", feesAccruedB: "0", decimalsA: 6, decimalsB: 6, symbolA: "FOO", symbolB: "BAR",
  source: "open", listed: true, routable: true, mintA: FOO, mintB: BAR, vaultA: addr("x"), vaultB: addr("y"), poolMint: addr("l"), authority: addr("u"),
  tokenA: tokenFacts(FOO, "FOO"), tokenB: tokenFacts(BAR, "BAR"), creator: addr("c"), listing: { status: "listed", reason: null, tvlUsd: 5000 },
  ...over,
});
const configRow = { ...cfgTier("0.30%", 30), source: "config", listed: true, routable: true };
const tiersOfRows = (rows) => bookEntries(rows).map((x) => x.tier);

test("bookEntries: only open rows, each with its tier fields, its listing and its token facts", () => {
  const e = bookEntries([configRow, openRow()]);
  assert.equal(e.length, 1);
  assert.equal(e[0].tier.swapState, addr("S"));
  assert.equal(e[0].tier.source, "open");
  assert.equal(e[0].tier.listed, true);
  assert.equal(e[0].tier.tokenA.verified, true);
  assert.equal(e[0].why, null);
});

test("bookEntries: an unlisted pool never joins a configured market (it has no quotes from the site); it is its own market under its mints", () => {
  const e = bookEntries([openRow({ listed: false, pairId: "USDC-SOL", pairName: "USDC / SOL", mintA: USDC, mintB: SOL, tier: "0.10%", bps: 10 })]);
  assert.equal(e[0].tier.pairId, `${USDC}-${SOL}`);
  assert.equal(e[0].tier.pairName, "USDC / SOL");
  const listed = bookEntries([openRow({ pairId: "USDC-SOL", pairName: "USDC / SOL", mintA: USDC, mintB: SOL, tier: "0.10%", bps: 10 })]);
  assert.equal(listed[0].tier.pairId, "USDC-SOL");
});

test("bookEntries: a row without a source (the switch is off) or junk gives nothing", () => {
  const plain = { ...configRow }; delete plain.source;
  assert.deepEqual(bookEntries([plain, null, 7, {}]), []);
  assert.deepEqual(bookEntries(undefined), []);
});

test("a Token-2022 pool is not tradeable, with a terse reason; so is one whose addresses are not known yet", () => {
  assert.match(whyNotTradeable(openRow({ routable: false })), /Token-2022/);
  assert.match(whyNotTradeable(openRow({ tokenB: tokenFacts(BAR, "BAR", { tokenProgram: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" }) })), /Token-2022/);
  assert.match(whyNotTradeable(openRow({ vaultA: null, authority: null })), /not read/i);
  assert.match(whyNotTradeable(openRow({ decimalsA: null })), /not read/i);
  assert.equal(whyNotTradeable(openRow()), null);
});

test("listedState: listed and unlisted (Show all) come out apart", () => {
  assert.equal(listedState(openRow()), "listed");
  assert.equal(listedState(openRow({ listed: false })), "unlisted");
});

test("mergeTiers: the book adds to the configured tiers and never replaces one", () => {
  const merged = mergeTiers(CONFIG, tiersOfRows([openRow()]));
  assert.equal(merged.length, 3);
  assert.deepEqual(merged.slice(0, 2).map((t) => t.swapState), CONFIG.map((t) => t.swapState));
});

test("mergeTiers: an open pool cannot take a configured (pair, tier) slot, and a pool is added once", () => {
  const twin = tiersOfRows([openRow({ pairId: "USDC-SOL", pairName: "USDC / SOL", tier: "0.30%", swapState: addr("T") })]);
  assert.equal(mergeTiers(CONFIG, twin).length, 2);
  const o = tiersOfRows([openRow()]);
  assert.equal(mergeTiers(CONFIG, [...o, ...o]).length, 3);
});

test("groupPairs: pairs in first-seen order; an open tier of a configured pair joins it, in fee order", () => {
  const joined = tiersOfRows([openRow({
    pairId: "USDC-SOL", pairName: "USDC / SOL", tier: "0.10%", bps: 10, mintA: USDC, mintB: SOL, symbolA: "USDC", symbolB: "SOL", swapState: addr("J"),
    tokenA: tokenFacts(USDC, "USDC", { configured: true }), tokenB: tokenFacts(SOL, "SOL", { configured: true }),
  })]);
  const pairs = groupPairs(mergeTiers(CONFIG, joined));
  assert.equal(pairs.length, 1);
  assert.deepEqual(pairs[0].tiers.map((t) => t.tier), ["0.05%", "0.10%", "0.30%"]);
});

test("groupPairs: a configured pair keeps its config order when nothing is open", () => {
  const rev = [cfgTier("1.00%", 100), cfgTier("0.05%", 5)];
  assert.deepEqual(groupPairs(rev)[0].tiers.map((t) => t.tier), ["1.00%", "0.05%"]);
});

test("groupPairs: an open pool of other tokens is its own pair, carrying its token facts and listing", () => {
  const open = tiersOfRows([openRow({ listed: false, tokenA: tokenFacts(FOO, "FOO", { verified: false }) })]);
  const pairs = groupPairs(mergeTiers(CONFIG, open));
  assert.equal(pairs.length, 2);
  const p = pairs[1];
  assert.equal(p.pairId, `${FOO}-${BAR}`);
  assert.equal(p.source, "open");
  assert.equal(p.listed, false);
  assert.equal(p.tokenA.verified, false);
  assert.equal(pairs[0].source, "config");
  assert.equal(pairs[0].listed, true);
});

test("groupPairs: an open pool that twins a configured pair keeps the same name but is told apart by source", () => {
  const twin = tiersOfRows([openRow({ pairId: `${USDC}-${SOL}`, pairName: "USDC / SOL", mintA: USDC, mintB: SOL, symbolA: "USDC", symbolB: "SOL", tier: "0.30%" })]);
  const pairs = groupPairs(mergeTiers(CONFIG, twin));
  assert.equal(pairs.length, 2);
  assert.equal(pairs[0].pairName, pairs[1].pairName);
  assert.deepEqual(pairs.map((p) => p.source), ["config", "open"]);
});

test("pickTier: by pair and tier; no tier means the 0.30% tier, else the first", () => {
  const open = tiersOfRows([openRow()]);
  const all = mergeTiers(CONFIG, open);
  assert.equal(pickTier(all, "USDC-SOL", "0.05%", "USDC-SOL").swapState, CONFIG[0].swapState);
  assert.equal(pickTier(all, "USDC-SOL", null, "USDC-SOL").tier, "0.30%");
  assert.equal(pickTier(all, "USDC-SOL").tier, "0.30%");
  assert.equal(pickTier(all, "USDC-SOL", "0.30%", `${FOO}-${BAR}`).swapState, addr("S"));
  assert.equal(pickTier(open, "USDC-SOL", undefined, `${FOO}-${BAR}`).tier, "0.30%");
});

test("pickTier: a tier or a pair that is not in the book is not answered with another pool", () => {
  const all = mergeTiers(CONFIG, tiersOfRows([openRow()]));
  assert.equal(pickTier(all, "USDC-SOL", "1.00%", "USDC-SOL"), undefined); // today: the 0.30% pool, silently
  assert.equal(pickTier(CONFIG, "USDC-SOL", "0.30%", `${FOO}-${BAR}`), undefined); // an open pool the book has not loaded
  assert.equal(pickTier([], "USDC-SOL"), undefined);
});

test("pickTier: an expected pool (the pinned swapState) answers only that pool; another pool at the same (pair, tier) answers nothing", () => {
  const all = mergeTiers(CONFIG, tiersOfRows([openRow()]));
  const open = pickTier(all, "USDC-SOL", "0.30%", `${FOO}-${BAR}`);
  assert.equal(pickTier(all, "USDC-SOL", "0.30%", `${FOO}-${BAR}`, open.swapState).swapState, open.swapState);
  assert.equal(pickTier(all, "USDC-SOL", "0.30%", `${FOO}-${BAR}`, addr("Z")), undefined); // the reviewed pool left; another pool took its slot
  assert.equal(pickTier(all, "USDC-SOL", "0.05%", "USDC-SOL", CONFIG[0].swapState).swapState, CONFIG[0].swapState); // a configured pool pins the same way
  assert.equal(pickTier(all, "USDC-SOL", "0.05%", "USDC-SOL", addr("Z")), undefined);
  assert.equal(pickTier(all, "USDC-SOL", "0.05%", "USDC-SOL", null).swapState, CONFIG[0].swapState); // no pin: as before
});

test("pickTier: the pin compares the swapState as text, so the builders' decoded pools (a key object with toString) pin too", () => {
  const key = (s) => ({ toString: () => s });
  const decoded = [{ pairId: "P", tier: "0.30%", swapState: key("AAA") }];
  assert.equal(pickTier(decoded, "P", "0.30%", "P", "AAA").tier, "0.30%");
  assert.equal(pickTier(decoded, "P", "0.30%", "P", "BBB"), undefined);
});

test("pickTier: a tier of the open pool is found only in its own pair", () => {
  const all = mergeTiers(CONFIG, tiersOfRows([openRow({ tier: "1.00%", bps: 100 })]));
  assert.equal(pickTier(all, "USDC-SOL", "1.00%", `${FOO}-${BAR}`).bps, 100);
  assert.equal(pickTier(all, "USDC-SOL", "1.00%", "USDC-SOL"), undefined);
});

test("bookEntries: an answer that differs only in TVL or creator gives the same entries (nothing for the store to bump on)", () => {
  const a = bookEntries([openRow({ listing: { status: "listed", reason: null, tvlUsd: 5000 }, creator: addr("c") })]);
  const b = bookEntries([openRow({ listing: { status: "listed", reason: null, tvlUsd: 5311.7 }, creator: addr("d") })]);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.equal("tvlUsd" in a[0].tier, false);
  assert.equal("creator" in a[0].tier, false);
});

test("bookEntries: a row whose program is not the chain's DEX program is not tradeable", () => {
  const dex = addr("P");
  assert.equal(bookEntries([openRow()], dex)[0].why, null);
  assert.equal(bookEntries([openRow({ program: addr("Q") })], dex)[0].why, WRONG_PROGRAM_TEXT);
  assert.equal(whyNotTradeable(openRow({ program: addr("Q") }), dex), WRONG_PROGRAM_TEXT);
  assert.equal(whyNotTradeable(openRow({ program: addr("Q") })), null); // no program given: no comparison
});

test("readGuard: only the latest read started may land", () => {
  const g = readGuard();
  const first = g.begin();
  const second = g.begin();
  assert.equal(g.current(first), false);
  assert.equal(g.current(second), true);
});
