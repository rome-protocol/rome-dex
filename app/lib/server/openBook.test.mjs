// The site's book of open pools, read from the database only. The query is a fake that answers the rows the SQL would.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createOpenBook, openPoolsServing, openRequest, openPoolKey, loadOpenTiers, normalisePage, OPEN_POOLS_LIMIT, UNLISTED_PAGE_MAX, UNLISTED_OFFSET_MAX } from "./openBook.mjs";
import { createRateLimiter, clientKey } from "./rateLimit.mjs";
import { resolvePoolAddresses, TOKEN_PROGRAM } from "../poolPda.mjs";

const PROGRAM = "6uGAEN6UJgJUcDoUNHtGQoGwcSRSx4nEBtsYtfkhyaey";
const USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const WSOL = "So11111111111111111111111111111111111111112";
const MINT_REG = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs";
const MINT_JUP = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const MINT_FAKE = "2krxPtrJCAghMFFn8roLm7cUxXHG242k7bgVHZBwPSvK"; // calls itself USDC
const CONFIGURED_POOL = "5td2ALwhjWYo58ABkSWht9HzVSLKxppxcAMbUV64TiKt";

const cfg = {
  chainId: "200010", solanaCluster: "devnet",
  dex: { dexProgram: PROGRAM, tiers: [{ swapState: CONFIGURED_POOL, pairId: "USDC-SOL", pairName: "USDC / SOL", mintA: USDC, mintB: WSOL, symbols: { A: "USDC", B: "SOL" }, tier: "0.30%", bps: 30 }] },
};

function state({ trade = [25n, 10000n], owner = [5n, 10000n] } = {}) {
  const d = new Uint8Array(308); d[0] = 2; d[1] = 1;
  const v = new DataView(d.buffer);
  [trade[0], trade[1], owner[0], owner[1]].forEach((x, i) => v.setBigUint64(195 + i * 8, x, true));
  return d;
}
const pick = (o, k, dflt) => (k in o ? o[k] : dflt); // an explicit null stays null
const tokenRow = (side, o) => ({ [`sym_${side}`]: pick(o, "symbol", null), [`name_${side}`]: pick(o, "name", null), [`dec_${side}`]: pick(o, "dec", 6), [`tp_${side}`]: pick(o, "tp", TOKEN_PROGRAM), [`ver_${side}`]: pick(o, "verified", true), [`look_${side}`]: pick(o, "look", null) });
/** A row as the SQL answers it. */
function dbRow({ mintA = MINT_REG, mintB = MINT_JUP, fee = 30, status = "listed", hidden = false, tvl = 5000, reason = "both tokens verified, TVL at or above the floor", a = {}, b = {}, withState = true, creator = "Creator1111111111111111111111111111111111111", total, routable = true } = {}) {
  const r = resolvePoolAddresses(PROGRAM, mintA, mintB, fee, TOKEN_PROGRAM, TOKEN_PROGRAM);
  return {
    address: r.pool, program: PROGRAM, mint_a: mintA, mint_b: mintB, fee_bps: fee, creator, status, reason, hidden, tvl_usd: tvl, routable,
    ...tokenRow("a", { symbol: "REG", name: "Registered", ...a }), ...tokenRow("b", { symbol: "JUP", name: "Jupiter listed", ...b }),
    state: withState ? state() : null, ...(total != null ? { total } : {}),
  };
}

/** A query fake: `listed` rows for the listed read, `unlisted` rows for the paged read. Records every call. */
function fakeQuery({ listed = [], unlisted = [], fail = false } = {}) {
  const calls = [];
  const query = async (text, params) => {
    calls.push({ text, params });
    if (fail) throw new Error("db down");
    return { rows: /LIMIT/.test(text) ? unlisted : listed };
  };
  return { query, calls };
}
const clock = () => { const c = { t: 1_000_000 }; c.now = () => c.t; return c; };

test("a listed pool becomes a tier: fees from its stored state, addresses derived from the mints, symbols and decimals from its tokens", async () => {
  const row = dbRow();
  const { query } = fakeQuery({ listed: [row] });
  const book = createOpenBook({ query });
  await book.refresh(cfg);
  const [t] = book.listed(cfg);
  const r = resolvePoolAddresses(PROGRAM, MINT_REG, MINT_JUP, 30, TOKEN_PROGRAM, TOKEN_PROGRAM);
  assert.equal(t.swapState, row.address);
  assert.equal(t.program, PROGRAM);
  assert.equal(t.vaultA, r.vaultA);
  assert.equal(t.vaultB, r.vaultB);
  assert.equal(t.poolMint, r.lpMint);
  assert.equal(t.authority, r.authority);
  assert.deepEqual([t.mintA, t.mintB], [MINT_REG, MINT_JUP]);
  assert.deepEqual([t.feeTradeNum, t.feeTradeDen, t.feeOwnerNum, t.feeOwnerDen], [25, 10000, 5, 10000]);
  assert.deepEqual([t.symbolA, t.symbolB, t.decimalsA, t.decimalsB], ["REG", "JUP", 6, 6]);
  assert.deepEqual(t.symbols, { A: "REG", B: "JUP" });
  assert.equal(t.tier, "0.30%");
  assert.equal(t.bps, 30);
  assert.equal(t.pairName, "REG / JUP");
  assert.equal(t.pairId, `${MINT_REG}-${MINT_JUP}`); // a pair the config does not name is keyed by its mints
  assert.equal(t.source, "open");
  assert.equal(t.listed, true);
  assert.equal(t.creator, row.creator);
  assert.deepEqual(t.listing, { status: "listed", reason: row.reason, tvlUsd: 5000, floorUsd: 1000 });
  assert.deepEqual(t.tokenA, { mint: MINT_REG, symbol: "REG", name: "Registered", decimals: 6, tokenProgram: TOKEN_PROGRAM, verified: true, lookalikeOf: null, configured: false });
  assert.equal(t.routable, true);
});

test("poolId is negative and per pool, so it never meets a configured pool's analytics row", async () => {
  const { query } = fakeQuery({ listed: [dbRow(), dbRow({ fee: 5 })] });
  const book = createOpenBook({ query });
  await book.refresh(cfg);
  const [a, b] = book.listed(cfg);
  assert.ok(a.poolId < 0 && b.poolId < 0);
  assert.notEqual(a.poolId, b.poolId);
  const again = createOpenBook({ query });
  await again.refresh(cfg);
  assert.equal(again.listed(cfg)[0].poolId, a.poolId); // stable: the same pool has the same id
});

test("a listed pool whose state the indexer has not stored yet is not served; one without token facts either", async () => {
  const { query } = fakeQuery({ listed: [dbRow({ withState: false }), dbRow({ fee: 5, a: { dec: null } }), dbRow({ fee: 100 })] });
  const book = createOpenBook({ query });
  await book.refresh(cfg);
  assert.deepEqual(book.listed(cfg).map((t) => t.bps), [100]);
});

test("a listed pool whose stored state is old (the indexer has not read it since it was listed again) is not served yet, so it cannot make every pool's data look old", async () => {
  const c = clock();
  const fresh = { ...dbRow({ fee: 5 }), read_at: c.t - 1_000 };
  const old = { ...dbRow({ fee: 100 }), read_at: c.t - 60_000 };
  const { query } = fakeQuery({ listed: [fresh, old] });
  const book = createOpenBook({ query, now: c.now });
  await book.refresh(cfg);
  assert.deepEqual(book.listed(cfg).map((t) => t.bps), [5]);
});

test("a hidden pool is never served, even when the query hands one back", async () => {
  const hiddenFlag = dbRow({ fee: 5, hidden: true });
  const hiddenStatus = dbRow({ fee: 100, status: "hidden" });
  const { query } = fakeQuery({ listed: [hiddenFlag, hiddenStatus, dbRow()], unlisted: [dbRow({ fee: 30, mintA: MINT_FAKE, status: "hidden" }), dbRow({ fee: 30, mintA: MINT_FAKE, hidden: true })] });
  const book = createOpenBook({ query });
  await book.refresh(cfg);
  assert.deepEqual(book.listed(cfg).map((t) => t.bps), [30]);
  const u = await book.unlisted(cfg, { limit: 10, offset: 0 });
  assert.deepEqual(u.rows, []);
});

test("only a row with status listed counts as listed: an unlisted row in the listed answer is dropped", async () => {
  const { query } = fakeQuery({ listed: [dbRow({ status: "unlisted", fee: 5 }), dbRow()] });
  const book = createOpenBook({ query });
  await book.refresh(cfg);
  assert.deepEqual(book.listed(cfg).map((t) => t.bps), [30]);
});

test("the SQL itself asks for listed and not hidden, in this chain's cluster and dex program only", async () => {
  const { query, calls } = fakeQuery({ listed: [] });
  const book = createOpenBook({ query });
  await book.refresh(cfg);
  assert.equal(calls.length, 1);
  assert.match(calls[0].text, /status = 'listed'/);
  assert.match(calls[0].text, /NOT l\.hidden/);
  assert.deepEqual(calls[0].params, ["200010", "devnet", PROGRAM]);
});

test("a pool the config already lists is not an open pool: it is dropped", async () => {
  const row = { ...dbRow(), address: CONFIGURED_POOL };
  const { query } = fakeQuery({ listed: [row] });
  const book = createOpenBook({ query });
  await book.refresh(cfg);
  assert.deepEqual(book.listed(cfg), []);
});

test("a pool on a configured pair, same order of mints, takes that pair's id and name so its tier joins the pair; the other order does not", async () => {
  const same = dbRow({ mintA: USDC, mintB: WSOL, fee: 100, a: { symbol: "USDC", verified: true }, b: { symbol: "SOL" } });
  const reversed = dbRow({ mintA: WSOL, mintB: USDC, fee: 100, a: { symbol: "SOL" }, b: { symbol: "USDC" } });
  const { query } = fakeQuery({ listed: [same, reversed] });
  const book = createOpenBook({ query });
  await book.refresh(cfg);
  const [s, r] = book.listed(cfg);
  assert.equal(s.pairId, "USDC-SOL");
  assert.equal(s.pairName, "USDC / SOL");
  assert.equal(r.pairId, `${WSOL}-${USDC}`);
});

test("a configured mint carries its configured symbol and is flagged configured; a look-alike gets the short mint and the flag", async () => {
  const row = dbRow({ mintA: MINT_FAKE, mintB: WSOL, a: { symbol: "USDC", name: "Fake USD", verified: true, look: USDC }, b: { symbol: "Wrapped SOL" } });
  const { query } = fakeQuery({ listed: [row] });
  const book = createOpenBook({ query });
  await book.refresh(cfg);
  const [t] = book.listed(cfg);
  assert.equal(t.symbolA, "USDC (2krx…PSvK)");
  assert.equal(t.tokenA.symbol, "USDC (2krx…PSvK)");
  assert.equal(t.tokenA.lookalikeOf, USDC);
  assert.equal(t.tokenA.configured, false);
  assert.equal(t.symbolB, "SOL"); // the configured mint: its configured symbol, whatever the token record says
  assert.equal(t.tokenB.configured, true);
  assert.equal(t.tokenB.lookalikeOf, null);
});

test("the look-alike is worked out here when the stored row has none (a record written before the check)", async () => {
  const row = dbRow({ mintA: MINT_FAKE, mintB: MINT_JUP, a: { symbol: "usdc", look: null } });
  const { query } = fakeQuery({ listed: [row] });
  const book = createOpenBook({ query });
  await book.refresh(cfg);
  const [t] = book.listed(cfg);
  assert.equal(t.tokenA.lookalikeOf, USDC);
  assert.equal(t.symbolA, "usdc (2krx…PSvK)");
});

test("a token's own symbol and name are capped when the pool's row is built (32 and 64 characters)", async () => {
  const { query } = fakeQuery({ listed: [dbRow({ a: { symbol: "S".repeat(4000), name: "N".repeat(4000) } })] });
  const book = createOpenBook({ query });
  await book.refresh(cfg);
  const [t] = book.listed(cfg);
  assert.equal(t.tokenA.symbol.length, 32);
  assert.equal(t.symbolA.length, 32);
  assert.equal(t.tokenA.name.length, 64);
});

test("a token with no symbol is named by its name, then its short mint", async () => {
  const { query } = fakeQuery({ listed: [dbRow({ a: { symbol: null, name: "Just a name" }, b: { symbol: null, name: null } })] });
  const book = createOpenBook({ query });
  await book.refresh(cfg);
  const [t] = book.listed(cfg);
  assert.equal(t.symbolA, "Just a name");
  assert.equal(t.symbolB, "9WzD…AWWM");
});

test("unlisted: a page of the non-hidden, unlisted pools, with the total, the token flags and the reason; no reserves or fees", async () => {
  const u1 = dbRow({ status: "unlisted", reason: "neither token is verified", tvl: 12, a: { verified: false, symbol: "FOO" }, b: { verified: false, symbol: "BAR" }, withState: false, total: 7 });
  const u2 = dbRow({ fee: 100, status: "unlisted", reason: "a token is not read yet", tvl: null, a: { dec: null, tp: null, symbol: null, verified: false, name: null }, withState: false, total: 7 });
  const { query, calls } = fakeQuery({ unlisted: [u1, u2] });
  const book = createOpenBook({ query });
  const page = await book.unlisted(cfg, { limit: 50, offset: 100 });
  assert.equal(page.total, 7);
  assert.equal(page.rows.length, 2);
  const [a, b] = page.rows;
  assert.equal(a.source, "open");
  assert.equal(a.listed, false);
  assert.deepEqual(a.listing, { status: "unlisted", reason: "neither token is verified", tvlUsd: 12, floorUsd: 1000 });
  assert.equal(a.tokenA.verified, false);
  assert.equal(a.reserveA, undefined);
  assert.equal(a.feeTradeNum, null);
  assert.ok(a.vaultA && a.vaultB && a.poolMint && a.authority);
  assert.equal(b.listing.tvlUsd, null);
  assert.equal(b.vaultA, null); // the token program is not known yet, so the vault cannot be derived
  assert.equal(b.decimalsA, null);
  assert.match(calls[0].text, /status = 'unlisted'/);
  assert.match(calls[0].text, /NOT l\.hidden/);
  assert.deepEqual(calls[0].params.slice(-2), [50, 100]);
});

test("unlisted: a pool that is not routable (a Token-2022 side) says so, with each token's program, so the UI shows no trade control without parsing the reason", async () => {
  const T22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
  const u = dbRow({ status: "unlisted", reason: "not routable (a token is not a classic SPL token)", tvl: null, routable: false, a: { tp: T22, verified: false }, withState: false, total: 1 });
  const { query } = fakeQuery({ unlisted: [u] });
  const book = createOpenBook({ query });
  const [r] = (await book.unlisted(cfg)).rows;
  assert.equal(r.routable, false);
  assert.equal(r.tokenA.tokenProgram, T22);
  assert.equal(r.tokenB.tokenProgram, TOKEN_PROGRAM);
});

test("the SQL asks for the routable flag", async () => {
  const { query, calls } = fakeQuery({ listed: [], unlisted: [] });
  const book = createOpenBook({ query });
  await book.refresh(cfg);
  await book.unlisted(cfg);
  for (const c of calls) assert.match(c.text, /p\.routable/);
});

test("unlisted: the answer is kept briefly per page, and the page size is capped", async () => {
  const c = clock();
  const { query, calls } = fakeQuery({ unlisted: [] });
  const book = createOpenBook({ query, now: c.now, ttlMs: 10_000 });
  await book.unlisted(cfg, { limit: 50, offset: 0 });
  await book.unlisted(cfg, { limit: 50, offset: 0 });
  assert.equal(calls.length, 1);
  await book.unlisted(cfg, { limit: 50, offset: 50 });
  assert.equal(calls.length, 2);
  c.t += 10_001;
  await book.unlisted(cfg, { limit: 50, offset: 0 });
  assert.equal(calls.length, 3);
  await book.unlisted(cfg, { limit: 100000, offset: 0 });
  assert.equal(calls.at(-1).params.at(-2), 50); // not a size the app asks for: the default
  await book.unlisted(cfg, { limit: UNLISTED_PAGE_MAX, offset: 0 });
  assert.equal(calls.at(-1).params.at(-2), UNLISTED_PAGE_MAX);
});

test("refresh: one read per ttl, shared by callers that arrive together; an error keeps the last good list and never throws", async () => {
  const c = clock();
  let fail = false;
  let n = 0;
  const query = async () => { n++; if (fail) throw new Error("db down"); await new Promise((r) => setTimeout(r, 5)); return { rows: [dbRow()] }; };
  const logs = [];
  const book = createOpenBook({ query, now: c.now, ttlMs: 10_000, log: (l) => logs.push(l) });
  await Promise.all([book.refresh(cfg), book.refresh(cfg), book.refresh(cfg)]);
  assert.equal(n, 1);
  await book.refresh(cfg);
  assert.equal(n, 1); // within the ttl
  c.t += 10_001;
  fail = true;
  await book.refresh(cfg); // does not throw
  assert.equal(n, 2);
  assert.equal(book.listed(cfg).length, 1); // the last good list
  await book.refresh(cfg);
  assert.equal(n, 3); // a failed read is retried at the next call, not kept for the ttl
  assert.equal(logs.length, 1); // and logged once
});

test("the lists of two chains are kept apart", async () => {
  const other = { ...cfg, chainId: "7531" };
  const query = async (_t, params) => ({ rows: params[0] === "200010" ? [dbRow()] : [] });
  const book = createOpenBook({ query });
  await book.refresh(cfg);
  await book.refresh(other);
  assert.equal(book.listed(cfg).length, 1);
  assert.equal(book.listed(other).length, 0);
});

test("the same array comes back until the list changes (callers keep one list per chain)", async () => {
  const c = clock();
  const { query } = fakeQuery({ listed: [dbRow()] });
  const book = createOpenBook({ query, now: c.now, ttlMs: 10 });
  await book.refresh(cfg);
  const first = book.listed(cfg);
  assert.equal(book.listed(cfg), first);
  c.t += 100;
  await book.refresh(cfg); // same rows: the list is rebuilt only when something in it changed
  assert.equal(book.listed(cfg), first);
});

test("a chain with no dex program or no cluster has no open pools and asks nothing", async () => {
  const { query, calls } = fakeQuery({ listed: [dbRow()] });
  const book = createOpenBook({ query });
  await book.refresh({ chainId: "1", dex: { tiers: [] } });
  await book.refresh({ chainId: "2", solanaCluster: "devnet", dex: { tiers: [] } });
  assert.equal(calls.length, 0);
  assert.deepEqual(book.listed({ chainId: "1", dex: { tiers: [] } }), []);
});

// ---- the switch ----
test("openPoolsServing: off unless the switch is on or lists wallets (a team rollout)", () => {
  const env = (v) => ({ ROME_DEX_FEATURES: v });
  assert.equal(openPoolsServing({}), "off");
  assert.equal(openPoolsServing(env("not json")), "off");
  assert.equal(openPoolsServing(env(JSON.stringify({ "open-pools": "off" }))), "off");
  assert.equal(openPoolsServing(env(JSON.stringify({ "open-pools": "on" }))), "on");
  assert.equal(openPoolsServing(env(JSON.stringify({ "open-pools": [] }))), "off");
  assert.equal(openPoolsServing(env(JSON.stringify({ "open-pools": ["0x" + "a".repeat(40)] }))), "team");
  assert.equal(openPoolsServing(env(JSON.stringify({ swap: "on" }))), "off");
});

test("openRequest: off ignores every flag; with the switch on or a team rollout the request must ask (open=1 or all=1), so an old client never gets a tier it cannot route", () => {
  const p = (s) => new URLSearchParams(s);
  assert.deepEqual(openRequest("off", p("all=1&open=1")), { include: false, all: false, limit: 0, offset: 0 });
  for (const mode of ["on", "team"]) {
    assert.deepEqual(openRequest(mode, p("")), { include: false, all: false, limit: 0, offset: 0 }, `${mode}: no flag, today's answer`);
    assert.deepEqual(openRequest(mode, p("open=0")), { include: false, all: false, limit: 0, offset: 0 });
    assert.deepEqual(openRequest(mode, p("open=1")), { include: true, all: false, limit: 50, offset: 0 });
    assert.deepEqual(openRequest(mode, p("all=1")), { include: true, all: true, limit: 50, offset: 0 });
  }
  assert.deepEqual(openRequest("team", p("all=1&limit=200&offset=400")), { include: true, all: true, limit: 200, offset: 400 });
  assert.deepEqual(openRequest("team", p("all=1&limit=20&offset=40")), { include: true, all: true, limit: 50, offset: 0 }); // a size the app never asks for is the default; the offset a multiple of it
  assert.equal(openRequest("on", p("all=1&limit=99999")).limit, 50);
  assert.equal(openRequest("on", p("all=1&limit=abc&offset=-3")).limit, 50);
  assert.equal(openRequest("on", p("all=1&limit=abc&offset=-3")).offset, 0);
  assert.equal(openRequest("on", p("all=0")).all, false);
});

test("loadOpenTiers: with the switch off the book is never asked, so the database is never read", async () => {
  const { query, calls } = fakeQuery({ listed: [dbRow()] });
  const book = createOpenBook({ query });
  assert.deepEqual(await loadOpenTiers(book, cfg, "off"), []);
  assert.equal(calls.length, 0);
  assert.equal((await loadOpenTiers(book, cfg, "on")).length, 1);
  assert.equal(calls.length, 1);
  assert.equal((await loadOpenTiers(book, cfg, "team")).length, 1);
});

test("an open pool never takes a configured pool's (pair, tier) slot: same mints in the configured order and the same fee keep their own pair key, so a tier label stays unique within a pair", async () => {
  // The configured USDC-SOL 0.30% pool sits at a legacy address, so the canonical pool of that pair and fee is a different, open one.
  const legacy = { ...cfg, dex: { ...cfg.dex, tiers: [{ ...cfg.dex.tiers[0], swapState: "LegacyPool11111111111111111111111111111111111" }] } };
  const sameTier = dbRow({ mintA: USDC, mintB: WSOL, fee: 30, a: { symbol: "USDC" }, b: { symbol: "SOL" } }); // the configured tier is USDC-SOL 0.30%
  const otherTier = dbRow({ mintA: USDC, mintB: WSOL, fee: 100, a: { symbol: "USDC" }, b: { symbol: "SOL" } });
  const { query } = fakeQuery({ listed: [sameTier, otherTier] });
  const book = createOpenBook({ query });
  await book.refresh(legacy);
  const [s, o] = book.listed(legacy);
  assert.equal(s.pairId, `${USDC}-${WSOL}`); // not "USDC-SOL": that pair already has a 0.30% pool
  assert.equal(o.pairId, "USDC-SOL"); // a fee the pair does not have yet still joins
  const labels = [...legacy.dex.tiers, ...book.listed(legacy)].filter((t) => t.pairId === "USDC-SOL").map((t) => t.tier);
  assert.equal(new Set(labels).size, labels.length);
});

test("unlisted: offset is clamped, so a caller cannot make endless distinct pages", async () => {
  const { query, calls } = fakeQuery({ unlisted: [] });
  const book = createOpenBook({ query });
  await book.unlisted(cfg, { limit: 50, offset: Number.MAX_SAFE_INTEGER });
  await book.unlisted(cfg, { limit: 50, offset: UNLISTED_OFFSET_MAX + 12345 });
  assert.equal(calls.length, 1); // both clamp to the same page
  assert.equal(calls[0].params.at(-1), UNLISTED_OFFSET_MAX);
  assert.equal(openRequest("on", new URLSearchParams("all=1&offset=999999999999")).offset, UNLISTED_OFFSET_MAX);
  assert.equal(UNLISTED_OFFSET_MAX % 50, 0);
  assert.equal(UNLISTED_OFFSET_MAX % 200, 0);
});

test("unlisted: the page key is normalised to what the app asks for, so distinct keys stay bounded (limit 50 or 200, offset a multiple of it)", async () => {
  assert.deepEqual(normalisePage({ limit: 50, offset: 0 }), { limit: 50, offset: 0 });
  assert.deepEqual(normalisePage({ limit: 200, offset: 600 }), { limit: 200, offset: 600 });
  assert.deepEqual(normalisePage({ limit: 7, offset: 123 }), { limit: 50, offset: 100 });
  assert.deepEqual(normalisePage({ limit: 199, offset: 1 }), { limit: 50, offset: 0 });
  assert.deepEqual(normalisePage({ limit: 200, offset: 599 }), { limit: 200, offset: 400 });
  assert.deepEqual(normalisePage({ limit: 50, offset: -5 }), { limit: 50, offset: 0 });
  assert.deepEqual(normalisePage({}), { limit: 50, offset: 0 });
  const { query, calls } = fakeQuery({ unlisted: [] });
  const book = createOpenBook({ query });
  for (let limit = 1; limit <= 60; limit++) for (let offset = 0; offset < 100; offset += 7) await book.unlisted(cfg, { limit, offset });
  const distinct = new Set(calls.map((c) => c.params.slice(-2).join("/")));
  assert.ok(distinct.size <= 3, `only ${[...distinct]} may reach the database`); // limit 50 with offset 0, 50 (100 never reached below 100)
  assert.ok(calls.every((c) => [50, 200].includes(c.params.at(-2)) && c.params.at(-1) % c.params.at(-2) === 0));
});

test("unlisted: callers that arrive together for the same page share one database read (single flight)", async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  let n = 0;
  const query = async () => { n++; await gate; return { rows: [] }; };
  const book = createOpenBook({ query });
  const all = [book.unlisted(cfg, { limit: 50, offset: 0 }), book.unlisted(cfg, { limit: 50, offset: 0 }), book.unlisted(cfg, { limit: 50, offset: 0 })];
  release();
  const answers = await Promise.all(all);
  assert.equal(n, 1);
  assert.equal(answers[0], answers[2]);
});

test("unlisted: a failed read is not kept in flight; the next caller reads again", async () => {
  let n = 0;
  const query = async () => { n++; if (n === 1) throw new Error("db down"); return { rows: [] }; };
  const book = createOpenBook({ query });
  await assert.rejects(book.unlisted(cfg, { limit: 50, offset: 0 }), /db down/);
  await book.unlisted(cfg, { limit: 50, offset: 0 });
  assert.equal(n, 2);
});

test("openPoolKey: ?pool= is one base58 address (an unlisted pool looked up by the pool page); anything else is no lookup", () => {
  const p = (s) => new URLSearchParams(s);
  assert.equal(openPoolKey(p(`pool=${CONFIGURED_POOL}`)), CONFIGURED_POOL);
  assert.equal(openPoolKey(p("")), null);
  assert.equal(openPoolKey(p("pool=")), null);
  assert.equal(openPoolKey(p("pool=abc")), null);
  assert.equal(openPoolKey(p(`pool=${CONFIGURED_POOL}%27--`)), null);
  assert.equal(openPoolKey(p(`pool=${"1".repeat(60)}`)), null);
  assert.equal(openPoolKey(p("pool=0OIl0OIl0OIl0OIl0OIl0OIl0OIl0OIl0OIl")), null); // not base58
});

test("unlistedOne: one indexed query for one address, with the same rules as a page (unlisted, not hidden); the answer is kept briefly per address", async () => {
  const c = clock();
  const u = dbRow({ status: "unlisted", reason: "neither token is verified", tvl: 12, a: { verified: false, symbol: "FOO" }, withState: false, total: 1 });
  const { query, calls } = fakeQuery({ unlisted: [u] });
  const book = createOpenBook({ query, now: c.now, ttlMs: 10_000 });
  const rows = await book.unlistedOne(cfg, u.address);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].swapState, u.address);
  assert.equal(rows[0].listed, false);
  assert.match(calls[0].text, /status = 'unlisted'/);
  assert.match(calls[0].text, /NOT l\.hidden/);
  assert.match(calls[0].text, /p\.address = \$4/);
  assert.doesNotMatch(calls[0].text, /OFFSET/);
  assert.equal(calls[0].params[3], u.address);
  await book.unlistedOne(cfg, u.address);
  assert.equal(calls.length, 1);
  c.t += 10_001;
  await book.unlistedOne(cfg, u.address);
  assert.equal(calls.length, 2);
});

test("unlistedOne: callers that arrive together for one address share one database read (single flight), and a failed read is not kept", async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  let n = 0;
  const query = async () => { n++; await gate; return { rows: [] }; };
  const book = createOpenBook({ query });
  const all = [book.unlistedOne(cfg, CONFIGURED_POOL), book.unlistedOne(cfg, CONFIGURED_POOL), book.unlistedOne(cfg, CONFIGURED_POOL)];
  release();
  await Promise.all(all);
  assert.equal(n, 1);
  let m = 0;
  const flaky = createOpenBook({ query: async () => { m++; if (m === 1) throw new Error("db down"); return { rows: [] }; } });
  await assert.rejects(flaky.unlistedOne(cfg, CONFIGURED_POOL), /db down/);
  await flaky.unlistedOne(cfg, CONFIGURED_POOL);
  assert.equal(m, 2);
});

test("unlistedOne: a pool that is not there (or a hidden one that slipped through) is an empty answer", async () => {
  const hidden = dbRow({ status: "unlisted", hidden: true, withState: false });
  const { query } = fakeQuery({ unlisted: [hidden] });
  const book = createOpenBook({ query });
  assert.deepEqual(await book.unlistedOne(cfg, hidden.address), []);
  const none = createOpenBook({ query: fakeQuery({ unlisted: [] }).query });
  assert.deepEqual(await none.unlistedOne(cfg, CONFIGURED_POOL), []);
});

test("the open-pools reads of /api/pools are limited per client: a page's polling fits, a script's rotation does not", () => {
  const c = clock();
  const allow = createRateLimiter({ ...OPEN_POOLS_LIMIT, now: c.now });
  const user = clientKey("203.0.113.7");
  for (let i = 0; i < OPEN_POOLS_LIMIT.max; i++) assert.equal(allow(user), true, `call ${i + 1}`);
  assert.equal(allow(user), false);
  assert.equal(allow(clientKey("203.0.113.8")), true); // another client is not affected
  c.t += OPEN_POOLS_LIMIT.windowMs + 1;
  assert.equal(allow(user), true);
  assert.ok(OPEN_POOLS_LIMIT.max >= 3 * (OPEN_POOLS_LIMIT.windowMs / 20_000)); // three tabs polling every 20 s fit
});
