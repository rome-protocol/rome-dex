// Legacy-order configured pools and their SORTED twins.
// Devnet and testnet configure pools made before the sorted-mints rule: mint A is the HIGHER mint (USDC / SOL, USDC / SOL on every chain of chains.yaml below), so their
// address is seeded USDC-first. Once anyone may create pools, someone can create the SORTED twin (SOL first) for the same pair and fee tier at another address.
// This pins, over the real chains.yaml, that such a twin never replaces or hides the configured pool in the book the swap card routes from, /api/tiers, the pools list and its
// tiles, the pool page keys, the analytics ids, findOpenRow and the indexer's feed, and that it can only be an open pool under its own rules (listed by the priced-value rule,
// else Show all). The swap card's own functions (pairsOf, poolForTier) and findPool run in e2e/legacy-twin.spec.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import yaml from "js-yaml";
import { PublicKey } from "@solana/web3.js";
import { createOpenBook } from "./openBook.mjs";
import { poolRow, unlistedRow } from "./poolsApi.mjs";
import { resolvePoolAddresses, poolAddress, TOKEN_PROGRAM } from "../poolPda.mjs";
import { bookEntries, mergeTiers, groupPairs, pickTier } from "../poolBook.mjs";
import { marketAfterPick } from "../swapPick.mjs";
import { simpleEntry, poolTotals } from "../poolsTable.mjs";
import { tableSections, poolHref, poolKeyOf, isOpenRow, mergeUnlisted } from "../openPoolsTable.mjs";
import { findOpenRow } from "../openPoolPage.mjs";
import { buildPools } from "../../indexer/pools.mjs";
import { decideListing } from "../../indexer/openListing.mjs";

// The live chains plus the fixture chain (lib/fixtures/fixture-chains.yaml): its pools sit at made-up addresses, so they stand for configured pools that are derivable in neither order.
const chains = ["../../chains.yaml", "../fixtures/fixture-chains.yaml"].flatMap((f) => yaml.load(readFileSync(new URL(f, import.meta.url), "utf8")).chains);
const higher = (a, b) => Buffer.compare(new PublicKey(a).toBuffer(), new PublicKey(b).toBuffer()) > 0;

/** Every configured simple pool whose mint A is the higher mint: the legacy order. */
const legacy = [];
const sorted = [];
for (const c of chains) {
  for (const t of c.dex?.tiers ?? []) (higher(t.mintA, t.mintB) ? legacy : sorted).push({ chain: c, tier: t });
}

function state() {
  const d = new Uint8Array(308); d[0] = 2; d[1] = 1;
  const v = new DataView(d.buffer);
  [25n, 10000n, 5n, 10000n].forEach((x, i) => v.setBigUint64(195 + i * 8, x, true));
  return d;
}
const tokenCols = (side, sym) => ({ [`sym_${side}`]: sym, [`name_${side}`]: sym, [`dec_${side}`]: 6, [`tp_${side}`]: TOKEN_PROGRAM, [`ver_${side}`]: true, [`look_${side}`]: null });
/** The database row of a pool anyone made at (lo, hi, bps): mint A is the lower mint, as CreatePool requires. */
function dbRow(c, address, lo, hi, bps, status, tvl) {
  const sym = (m) => c.dex.tiers.map((t) => (t.mintA === m ? t.symbols.A : t.mintB === m ? t.symbols.B : null)).find(Boolean);
  return {
    address, program: c.dex.dexProgram, mint_a: lo, mint_b: hi, fee_bps: bps, creator: "Creator1111111111111111111111111111111111111", routable: true, status, reason: status === "listed" ? "x" : "priced value below the floor",
    hidden: false, tvl_usd: tvl, ...tokenCols("a", sym(lo)), ...tokenCols("b", sym(hi)), state: status === "listed" ? state() : null, total: 1,
  };
}
const twinOf = ({ chain: c, tier: t }) => {
  const [lo, hi] = [t.mintB, t.mintA]; // the sorted order of a legacy pool's pair
  return { lo, hi, address: poolAddress(c.dex.dexProgram, lo, hi, t.bps) };
};

test("the fixtures: the configured pools of USDC / SOL are legacy order on every chain (so the twin case is real), and every legacy pool's twin is at another address", () => {
  assert.ok(legacy.length >= 6, `legacy configured pools: ${legacy.length}`);
  for (const l of legacy) {
    const { address } = twinOf(l);
    assert.notEqual(address, l.tier.swapState, `${l.chain.name} ${l.tier.pairId} ${l.tier.tier}: the sorted address is not the configured one`);
  }
  // Hadrian and Martius (dex program 6uGAEN…): the configured pools ARE the USDC-first derivation, so the sorted pool is a different PDA of the same pair and fee.
  // The fixture chain (Esquiline): pools made with the classic keypair Initialize, not derivable in either order; a twin there is another account too.
  const derived = legacy.filter((l) => poolAddress(l.tier.program, l.tier.mintA, l.tier.mintB, l.tier.bps) === l.tier.swapState).map((l) => `${l.chain.name} ${l.tier.tier}`);
  assert.deepEqual(derived, ["Hadrian 0.05%", "Hadrian 0.30%", "Hadrian 1.00%", "Martius 0.05%", "Martius 0.30%", "Martius 1.00%"]);
  for (const l of legacy.filter((x) => !derived.includes(`${x.chain.name} ${x.tier.tier}`))) {
    assert.notEqual(poolAddress(l.tier.program, l.tier.mintB, l.tier.mintA, l.tier.bps), l.tier.swapState, `${l.chain.name} ${l.tier.tier}: a keypair pool, in neither derivation`);
  }
});

for (const mode of ["listed", "unlisted"]) {
  test(`a ${mode} sorted twin of every legacy configured pool: it never takes the configured (pair, tier) slot; the configured pool stays what routing, /api/tiers and the list return`, async () => {
    for (const c of chains) {
      const mine = legacy.filter((l) => l.chain === c);
      if (mine.length === 0) continue;
      const rows = mine.map((l) => { const w = twinOf(l); return dbRow(c, w.address, w.lo, w.hi, l.tier.bps, mode, 5000); });
      const book = createOpenBook({ query: async (text) => ({ rows: /LIMIT/.test(text) ? (mode === "unlisted" ? rows : []) : (mode === "listed" ? rows : []) }), now: () => 1_000_000 });
      await book.refresh(c);
      const open = mode === "listed" ? book.listed(c) : (await book.unlisted(c, { limit: 50, offset: 0 })).rows;
      assert.equal(open.length, mine.length, `${c.name}: every twin is served as an open pool`);
      const config = c.dex.tiers;
      for (const l of mine) {
        const w = twinOf(l);
        const twin = open.find((r) => r.swapState === w.address);
        assert.ok(twin, `${c.name} ${l.tier.tier}: twin row`);
        // its own market, keyed by its mints in sorted order, never the configured pair
        assert.equal(twin.pairId, `${w.lo}-${w.hi}`);
        assert.notEqual(twin.pairId, l.tier.pairId);
        assert.equal(twin.tier, l.tier.tier);
        assert.equal(twin.source, "open");
        assert.ok(twin.poolId < 0 && !config.some((t) => t.poolId === twin.poolId), "an open pool's id never meets a configured pool's analytics id");
      }

      // /api/pools rows (what the pages read), then the browser's book and the swap card's data
      const cfgRows = config.map((t) => poolRow({ ...t, reserveA: "1", reserveB: "1", lpSupply: "1", feesAccruedA: "0", feesAccruedB: "0", symbolA: t.symbols.A, symbolB: t.symbols.B }, t, true));
      const openRows = mode === "listed" ? open.map((t) => poolRow({ ...t, reserveA: "1", reserveB: "1", lpSupply: "1", feesAccruedA: "0", feesAccruedB: "0" }, t, true)) : open.map(unlistedRow);
      const entries = bookEntries([...cfgRows, ...openRows], c.dex.dexProgram);
      assert.equal(entries.length, mine.length, "the configured rows are not book entries");
      const merged = mergeTiers(config, entries.map((e) => e.tier));
      for (const t of config) assert.equal(pickTier(merged, config[0].pairId, t.tier, t.pairId)?.swapState, t.swapState, `${c.name} ${t.pairId} ${t.tier}: the configured pool wins its slot`);
      for (const l of mine) {
        const w = twinOf(l);
        assert.equal(pickTier(merged, config[0].pairId, l.tier.tier, `${w.lo}-${w.hi}`, w.address)?.swapState, w.address, "the twin is reached only by its own market and its own address");
        assert.equal(pickTier(merged, config[0].pairId, l.tier.tier, l.tier.pairId, w.address), undefined, "a trade pinned to the twin's address is refused at the configured slot");
      }
      const markets = groupPairs(merged);
      assert.equal(markets[0].pairId, config[0].pairId, "the default market is still the configured one");
      for (const pid of new Set(config.map((t) => t.pairId))) {
        const m = markets.find((x) => x.pairId === pid);
        assert.equal(m.source, "config");
        assert.deepEqual(m.tiers.map((t) => t.swapState), config.filter((t) => t.pairId === pid).map((t) => t.swapState), "the configured market has its configured pools only, in order");
      }
      // choosing the two tokens on the card lands on the configured market, from either side
      const plain = markets.map((m) => ({ pairId: m.pairId, mintA: m.mintA, mintB: m.mintB }));
      for (const l of mine) {
        assert.equal(marketAfterPick(plain, { side: "in", pickedMint: l.tier.mintA, otherMint: l.tier.mintB }).pairId, l.tier.pairId);
        assert.equal(marketAfterPick(plain, { side: "in", pickedMint: l.tier.mintB, otherMint: l.tier.mintA }).pairId, l.tier.pairId);
      }

      // /api/tiers for the configured pair: lib/chain.ts tierStates keeps the tiers whose pairId is the asked one
      const served = [...config, ...(mode === "listed" ? open : [])];
      for (const pid of new Set(config.map((t) => t.pairId))) {
        assert.deepEqual(served.filter((t) => t.pairId === pid).map((t) => t.swapState), config.filter((t) => t.pairId === pid).map((t) => t.swapState), `/api/tiers ${pid}`);
      }

      // the Pools page: the configured rows keep their keys and links; the pool page of a configured pool is /pools/<poolId> and finds no open row; the twin's page is its address
      const cfgEntries = cfgRows.map((r, i) => simpleEntry(r, 100 + i, undefined));
      const openEntries = openRows.map((r) => simpleEntry(r, 40, undefined));
      assert.equal(new Set([...cfgEntries, ...openEntries].map((e) => e.key)).size, cfgEntries.length + openEntries.length, "every row has its own key");
      for (const r of cfgRows) { assert.equal(poolHref(r), `/pools/${r.poolId}`); assert.equal(findOpenRow([...cfgRows, ...openRows], r.swapState), undefined); assert.equal(isOpenRow(r), false); }
      for (const r of openRows) { assert.equal(poolKeyOf(r), r.swapState); assert.equal(findOpenRow([...cfgRows, ...openRows], r.swapState), r); }
      const base = poolTotals(cfgEntries);
      const withTwins = poolTotals([...cfgEntries, ...openEntries]);
      if (mode === "listed") {
        assert.equal(withTwins.count, base.count + mine.length, "a listed twin is one more pool in the tiles, the configured pools stay counted");
        assert.equal(withTwins.tvl, base.tvl + 40 * mine.length);
        assert.equal(withTwins.pairs, base.pairs, "the same two tokens are not a second pair");
      } else {
        assert.deepEqual(withTwins, base, "an unlisted twin is in no tile");
        const sec = tableSections(cfgEntries, openRows, { query: "", sort: null, showAll: true });
        assert.deepEqual(sec.main.map((e) => e.key), cfgEntries.map((e) => e.key), "the configured rows are the main rows, unchanged");
        assert.equal(sec.unlisted.length, mine.length);
        assert.equal(mergeUnlisted({ rows: [], total: null }, { pools: [...cfgRows, ...openRows], unlisted: { total: openRows.length, limit: 50, offset: 0, returned: openRows.length } }, 0).rows.length, openRows.length);
      }
    }
  });
}

test("the indexer follows the configured pools into the actions feed and analytics, never a twin", () => {
  for (const c of chains) {
    const cfg = { ...c, solanaRpc: "http://rpc.invalid" };
    assert.deepEqual(buildPools([cfg]).map((p) => p.swapState).sort(), (c.dex.tiers ?? []).map((t) => t.swapState).sort(), c.name);
  }
});

test("a pool at a SORTED configured address (USDC / ETH) is the configured pool: it is never served as an open pool", async () => {
  assert.ok(sorted.length > 0);
  for (const s of sorted) {
    const [lo, hi] = [s.tier.mintA, s.tier.mintB];
    const book = createOpenBook({ query: async (text) => ({ rows: /LIMIT/.test(text) ? [] : [dbRow(s.chain, s.tier.swapState, lo, hi, s.tier.bps, "listed", 9000)] }), now: () => 1_000_000 });
    await book.refresh(s.chain);
    assert.deepEqual(book.listed(s.chain), [], `${s.chain.name} ${s.tier.pairId}: the sorted configured address is not an open pool`);
  }
});

test("a twin is listed only by the priced-value rule: both tokens verified (configured) and priced value at the floor; otherwise it is unlisted and only under Show all", () => {
  const floor = 1000;
  const base = { routable: true, verifiedA: true, verifiedB: true, floorUsd: floor, hidden: false };
  assert.equal(decideListing({ ...base, pricedUsd: floor }).status, "listed");
  assert.equal(decideListing({ ...base, pricedUsd: floor - 1 }).status, "unlisted");
  assert.equal(decideListing({ ...base, pricedUsd: null }).status, "unlisted");
  // being a twin of a configured pool changes nothing about it: the decision has no input for it
  assert.deepEqual(Object.keys(decideListing({ ...base, pricedUsd: floor })).sort(), ["listed", "reason", "status"]);
  assert.equal(decideListing({ ...base, pricedUsd: 10 * floor, hidden: true }).status, "hidden");
});
