import test from "node:test";
import assert from "node:assert/strict";
import { openPoolView, findOpenRow, myPoolOf, tradeWhy, NO_HISTORY_TEXT, needsReview, wantsLiveRead, shownOpenRow, lookupState } from "./openPoolPage.mjs";
import * as openPoolPage from "./openPoolPage.mjs";
import { TOKEN_2022_TEXT, NOT_READ_TEXT } from "./poolBook.mjs";

const CLASSIC = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const T22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const SOL = "So11111111111111111111111111111111111111112";
const FOO = "FooMint1111111111111111111111111111111111111";
const CREATOR = "Cre8or1111111111111111111111111111111111111";
const tok = (mint, symbol, over = {}) => ({ mint, symbol, name: null, decimals: 6, tokenProgram: CLASSIC, verified: false, lookalikeOf: null, configured: false, ...over });
const row = (over = {}) => ({
  pairId: `${FOO}-${SOL}`, pairName: "FOO / SOL", poolId: -3, tier: "0.30%", bps: 30, program: "Prog", swapState: "Pool111", mintA: FOO, mintB: SOL,
  vaultA: "VA", vaultB: "VB", poolMint: "LP", authority: "AU", decimalsA: 6, decimalsB: 9, symbolA: "FOO", symbolB: "SOL",
  source: "open", listed: false, routable: true, reserveA: null, reserveB: null, creator: CREATOR,
  tokenA: tok(FOO, "FOO"), tokenB: tok(SOL, "SOL", { verified: true, configured: true, decimals: 9 }),
  listing: { status: "unlisted", reason: "token not verified", tvlUsd: null }, ...over,
});

test("findOpenRow: an open pool is found by its swapState; a configured one is not an open pool", () => {
  const rows = [{ source: "config", swapState: "Pool111", poolId: 1 }, row()];
  assert.equal(findOpenRow(rows, "Pool111").source, "open");
  assert.equal(findOpenRow(rows, "nope"), undefined);
  assert.equal(findOpenRow(null, "Pool111"), undefined);
});

test("openPoolView: header facts, tags, short creator, fee tier, no TVL without a price", () => {
  const v = openPoolView(row(), null);
  assert.equal(v.title, "FOO / SOL");
  assert.equal(v.listed, false);
  assert.equal(v.tagA, "Unverified");
  assert.equal(v.tagB, null);
  assert.equal(v.creatorShort, "Cre8…1111");
  assert.equal(v.creator, CREATOR);
  assert.equal(v.fee, "0.30%");
  assert.equal(v.tvlUsd, null);
  assert.equal(v.reason, "token not verified");
  assert.equal(v.history, NO_HISTORY_TEXT);
});

test("openPoolView: a look-alike is tagged Look-alike; a verified pair has no tags", () => {
  const look = openPoolView(row({ tokenA: tok(FOO, "USDC (Foo1…1111)", { lookalikeOf: "Real" }) }), null);
  assert.equal(look.tagA, "Look-alike");
  const clean = openPoolView(row({ tokenA: tok(FOO, "FOO", { verified: true }), listed: true, listing: { status: "listed", reason: null, tvlUsd: 125000 } }), null);
  assert.equal(clean.tagA, null);
  assert.equal(clean.listed, true);
  assert.equal(clean.tvlUsd, 125000);
});

test("openPoolView: reserves come from the row when it has them, else from the live read, else nothing", () => {
  assert.deepEqual(openPoolView(row({ reserveA: "5", reserveB: "7", listed: true }), null).reserves, { a: "5", b: "7" });
  assert.deepEqual(openPoolView(row(), { reserveA: 11n, reserveB: 13n }).reserves, { a: "11", b: "13" });
  assert.equal(openPoolView(row(), null).reserves, null);
});

test("tradeWhy: classic pools with their accounts trade; Token-2022 and unread pools do not", () => {
  assert.equal(tradeWhy(row(), "Prog"), null);
  assert.equal(tradeWhy(row({ routable: false, tokenA: tok(FOO, "FOO", { tokenProgram: T22 }) }), "Prog"), TOKEN_2022_TEXT);
  assert.equal(tradeWhy(row({ vaultA: null, vaultB: null }), "Prog"), NOT_READ_TEXT);
});

test("myPoolOf: the row becomes the inline panel's pool, in the pool's own mint order, keyed by the swapState", () => {
  const m = myPoolOf(row());
  assert.equal(m.kind, "simple");
  assert.equal(m.pool, "Pool111");
  assert.equal(m.mintA, FOO);
  assert.equal(m.mintB, SOL);
  assert.equal(m.feeBps, 30);
  assert.equal(m.tier, "0.30%");
  assert.equal(m.decimalsB, 9);
  assert.equal(m.program, "Prog");
});

test("needsReview: an unlisted pool, or any pool with a tagged token (a listed look-alike), asks for Swap anyway; a clean listed pool does not", () => {
  assert.equal(needsReview(row()), true);
  const clean = row({ listed: true, tokenA: tok(FOO, "FOO", { verified: true }) });
  assert.equal(needsReview(clean), false);
  assert.equal(needsReview({ ...clean, tokenA: tok(FOO, "USDC (Foo1…1111)", { verified: true, lookalikeOf: "Real" }) }), true);
  assert.equal(needsReview({ ...clean, tokenA: tok(FOO, "FOO", { verified: false }) }), true);
});

test("the open pool page has no 'estimate' semantics: TVL is the priced value, and the row's figure is it", () => {
  assert.equal(openPoolPage.tvlEstimated, undefined);
  assert.equal(openPoolView(row({ listing: { status: "unlisted", reason: "x", tvlUsd: 840 } }), null).tvlUsd, 840);
});

test("wantsLiveRead: reserves are read from the chain only for a pool with no reserves in the list that can be traded; a Token-2022 pool is not read (it would show 0)", () => {
  assert.equal(wantsLiveRead(row(), "Prog"), true);
  assert.equal(wantsLiveRead(row({ reserveA: "5", reserveB: "7" }), "Prog"), false);
  assert.equal(wantsLiveRead(row({ routable: false, tokenA: tok(FOO, "FOO", { tokenProgram: T22 }) }), "Prog"), false);
  assert.equal(wantsLiveRead(row({ vaultA: null, vaultB: null }), "Prog"), false);
});

test("lookupState: a failed read is not a missing pool; 'missing' only after a successful empty answer; a held row stays on a failed read", () => {
  const held = row();
  // the read failed (done stays false): the held row stays on screen, no row says it could not be read, never "missing"
  assert.equal(shownOpenRow({ found: undefined, held, key: "Pool111", done: false }), held);
  assert.equal(lookupState({ shown: held, done: false, error: true }), "row");
  assert.equal(lookupState({ shown: undefined, done: false, error: true }), "failed");
  assert.equal(lookupState({ shown: undefined, done: false, error: false }), "loading");
  assert.equal(lookupState({ shown: undefined, done: true, error: false, onChain: "none" }), "missing"); // a successful answer without the pool AND an empty on-chain read
  assert.equal(lookupState({ shown: held, done: true, error: false }), "row");
  assert.equal(lookupState({ shown: undefined, done: true, error: true }), "failed"); // a newer failed read after an old answer is still a failure, not a verdict
});

test("shownOpenRow: while a new search runs the last row found stays; it is replaced by the row the search finds, or dropped when the search ends without it", () => {
  const held = row();
  assert.equal(shownOpenRow({ found: undefined, held, key: "Pool111", done: false }), held);
  assert.equal(shownOpenRow({ found: undefined, held, key: "Pool111", done: true }), undefined);
  const fresh = row({ listed: false });
  assert.equal(shownOpenRow({ found: fresh, held, key: "Pool111", done: false }), fresh);
  assert.equal(shownOpenRow({ found: undefined, held, key: "Other", done: false }), undefined); // another pool's page
  assert.equal(shownOpenRow({ found: undefined, held: undefined, key: "Pool111", done: false }), undefined);
});

// A pool added to "Pools you created" (Find a pool) is traded with the same review as every other open pool.
const NOLOOK = { row: undefined, done: false, error: false };
const rev = (a, b, unlisted) => ({ tokenA: a, tokenB: b, unlisted });
const SAFE = rev(null, null, true);

test("entryReview: a configured pool in the list keeps the plain path (no review, no row)", () => {
  const rows = [{ source: "config", swapState: "Pool111", poolId: 1 }];
  assert.deepEqual(openPoolPage.entryReview({ rows, lookup: NOLOOK, key: "Pool111" }), { state: "ready", row: null, review: undefined });
});

test("entryReview: a listed open pool of verified tokens needs no review; an unlisted one, or a tagged token, does", () => {
  const listed = row({ listed: true, tokenA: tok(FOO, "FOO", { verified: true }) });
  assert.equal(openPoolPage.entryReview({ rows: [listed], lookup: NOLOOK, key: "Pool111" }).review, undefined);
  const tagged = row({ listed: true });
  assert.deepEqual(openPoolPage.entryReview({ rows: [tagged], lookup: NOLOOK, key: "Pool111" }).review, rev(tagged.tokenA, tagged.tokenB, false));
  const r = openPoolPage.entryReview({ rows: [], lookup: { row: row(), done: true, error: false }, key: "Pool111" });
  assert.equal(r.state, "ready");
  assert.equal(r.row.swapState, "Pool111");
  assert.equal(r.review.unlisted, true);
});

test("entryReview: reading the list or the lookup is loading, never an unreviewed swap; a pool the book lacks gets the safe review", () => {
  assert.equal(openPoolPage.entryReview({ rows: null, lookup: NOLOOK, key: "P" }).state, "loading");
  assert.equal(openPoolPage.entryReview({ rows: [], lookup: NOLOOK, key: "P" }).state, "loading");
  assert.deepEqual(openPoolPage.entryReview({ rows: [], lookup: { row: undefined, done: true, error: false }, key: "P" }), { state: "ready", row: null, review: SAFE });
  assert.deepEqual(openPoolPage.entryReview({ rows: [], lookup: { row: undefined, done: false, error: true }, key: "P" }), { state: "ready", row: null, review: SAFE });
});

// A concentrated pool of the device list: anyone can create one (init_pool checks only that the payer signs), and Find a pool adds any initialized one at the canonical
// address. So only a pool the chain's config names keeps the plain path; every other one is reviewed, with the tags of its tokens.
const USDC = "UsdcMint1111111111111111111111111111111111111";
const CONFIGURED = new Map([[SOL, "SOL"], [USDC, "USDC"]]);
const LOOK = "LookMint111111111111111111111111111111111111";

test("clmmTokenFacts: a configured mint is verified and carries no tag; any other is Unverified until the token service says otherwise", () => {
  const sol = openPoolPage.clmmTokenFacts({ mint: SOL, symbol: "SOL", decimals: 9, configured: CONFIGURED, api: null });
  assert.deepEqual([sol.verified, sol.configured, sol.lookalikeOf], [true, true, null]);
  const foo = openPoolPage.clmmTokenFacts({ mint: FOO, symbol: "FOO", decimals: 6, configured: CONFIGURED, api: null });
  assert.deepEqual([foo.verified, foo.configured, foo.lookalikeOf, foo.symbol, foo.decimals], [false, false, null, "FOO", 6]);
  const ok = openPoolPage.clmmTokenFacts({ mint: FOO, symbol: "FOO", decimals: 6, configured: CONFIGURED, api: { symbol: "FOO", name: "Foo", verified: true, lookalikeOf: null } });
  assert.deepEqual([ok.verified, ok.name], [true, "Foo"]);
});

test("clmmTokenFacts: a look-alike is named by the token service, or by the symbol rule when the service cannot be read; its symbol carries its short address once", () => {
  const viaApi = openPoolPage.clmmTokenFacts({ mint: LOOK, symbol: "USDC", decimals: 6, configured: CONFIGURED, api: { symbol: "USDC", name: null, verified: false, lookalikeOf: USDC } });
  assert.equal(viaApi.lookalikeOf, USDC);
  assert.match(viaApi.symbol, /^USDC \(.+….+\)$/);
  const viaRule = openPoolPage.clmmTokenFacts({ mint: LOOK, symbol: "usdc", decimals: 6, configured: CONFIGURED, api: null });
  assert.equal(viaRule.lookalikeOf, USDC);
  assert.equal(viaRule.symbol.match(/\(/g).length, 1);
  const again = openPoolPage.clmmTokenFacts({ mint: LOOK, symbol: viaRule.symbol, decimals: 6, configured: CONFIGURED, api: null });
  assert.equal(again.symbol, viaRule.symbol);
});

test("clmmEntryReview: a pool the chain configures keeps the plain path (no review, no row)", () => {
  assert.deepEqual(openPoolPage.clmmEntryReview({ configured: true, a: undefined, b: undefined }), { state: "ready", row: null, review: undefined });
});

test("clmmEntryReview: any other concentrated pool is reviewed as unlisted, with its two tokens' facts, and shows their tags", () => {
  const a = openPoolPage.clmmTokenFacts({ mint: FOO, symbol: "FOO", decimals: 6, configured: CONFIGURED, api: null });
  const b = openPoolPage.clmmTokenFacts({ mint: SOL, symbol: "SOL", decimals: 9, configured: CONFIGURED, api: null });
  const r = openPoolPage.clmmEntryReview({ configured: false, a, b });
  assert.equal(r.state, "ready");
  assert.deepEqual(r.review, { tokenA: a, tokenB: b, unlisted: true });
  assert.deepEqual([r.row.tokenA, r.row.tokenB], [a, b]);
  assert.equal(openPoolPage.needsReview({ listed: false, tokenA: a, tokenB: b }), true);
});

test("clmmEntryReview: while the token facts are read it is loading, never an unreviewed swap", () => {
  const b = openPoolPage.clmmTokenFacts({ mint: SOL, symbol: "SOL", decimals: 9, configured: CONFIGURED, api: null });
  assert.equal(openPoolPage.clmmEntryReview({ configured: false, a: undefined, b }).state, "loading");
  assert.equal(openPoolPage.clmmEntryReview({ configured: false, a: undefined, b: undefined }).review, undefined);
});

test("clmmEntryReview: the book could not be asked: the listing is unknown (not claimed unlisted), the tokens' facts stay, still a review", () => {
  const a = openPoolPage.clmmTokenFacts({ mint: FOO, symbol: "FOO", decimals: 6, configured: CONFIGURED, api: null });
  const b = openPoolPage.clmmTokenFacts({ mint: SOL, symbol: "SOL", decimals: 9, configured: CONFIGURED, api: null });
  const r = openPoolPage.clmmEntryReview({ configured: false, a, b, listingUnknown: true });
  assert.equal(r.state, "ready");
  assert.deepEqual(r.review, { tokenA: a, tokenB: b, unlisted: false, listingUnknown: true });
  const answered = openPoolPage.clmmEntryReview({ configured: false, a, b, listingUnknown: false });
  assert.deepEqual(answered.review, { tokenA: a, tokenB: b, unlisted: true });
  assert.equal(openPoolPage.clmmEntryReview({ configured: false, a: undefined, b, listingUnknown: true }).state, "loading");
});
