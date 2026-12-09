// The My pools view asks the server for every open pool one creator made (?open=1&creator=<address>), listed or not: one bounded, indexed query answered from the database,
// counted by the open-pools limiter. The creator on every row is the one the indexer stored; the page compares it with the wallet's identity itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createOpenBook, openRequest, openCreator, CREATOR_POOLS_MAX } from "./openBook.mjs";
import { lpRow } from "./poolsApi.mjs";
import { resolvePoolAddresses, TOKEN_PROGRAM } from "../poolPda.mjs";

const PROGRAM = "6uGAEN6UJgJUcDoUNHtGQoGwcSRSx4nEBtsYtfkhyaey";
const MINT_REG = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs";
const MINT_JUP = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const ME = "Creator1111111111111111111111111111111111111";
const cfg = { chainId: "200010", solanaCluster: "devnet", openPoolFloorUsd: 2500, dex: { dexProgram: PROGRAM, tiers: [] } };
const p = (s) => new URLSearchParams(s);

function dbRow(fee, status, creator = ME) {
  const r = resolvePoolAddresses(PROGRAM, MINT_REG, MINT_JUP, fee, TOKEN_PROGRAM, TOKEN_PROGRAM);
  return {
    address: r.pool, program: PROGRAM, mint_a: MINT_REG, mint_b: MINT_JUP, fee_bps: fee, creator, routable: true, status, reason: status === "listed" ? "ok" : "priced value below the floor",
    hidden: false, tvl_usd: 840, sym_a: "REG", name_a: null, dec_a: 6, tp_a: TOKEN_PROGRAM, ver_a: true, look_a: null, sym_b: "JUP", name_b: null, dec_b: 6, tp_b: TOKEN_PROGRAM, ver_b: true, look_b: null,
  };
}

test("openCreator: one valid base58 address, or none", () => {
  assert.equal(openCreator(p(`creator=${ME}`)), ME);
  assert.equal(openCreator(p("creator=")), null);
  assert.equal(openCreator(p("creator=not-an-address!")), null);
  assert.equal(openCreator(p("")), null);
  assert.equal(openCreator(p(`creator=${ME},${ME}`)), null);
});

test("openRequest: a creator lookup is an open-pools read (counted by the limiter); with the switch off it is ignored", () => {
  assert.deepEqual(openRequest("off", p(`open=1&creator=${ME}`)), { include: false, all: false, limit: 0, offset: 0 });
  const r = openRequest("on", p(`open=1&creator=${ME}`));
  assert.equal(r.include, true);
  assert.equal(r.creator, ME);
  assert.equal("creator" in openRequest("on", p("open=1")), false);
  assert.equal(openRequest("team", p(`creator=${ME}`)).include, true);
});

test("byCreator: the creator's pools, listed or not, asked for by creator (a bounded query), each row shaped like the other open rows", async () => {
  const rows = [dbRow(5, "listed"), dbRow(30, "unlisted")];
  const calls = [];
  const query = async (text, params) => { calls.push({ text, params }); return { rows }; };
  const out = await createOpenBook({ query }).byCreator(cfg, ME);
  assert.deepEqual(out.map((r) => r.swapState), rows.map((r) => r.address));
  assert.equal(out[0].listed, true);
  assert.equal(out[1].listed, false);
  assert.equal(out[1].creator, ME);
  assert.equal(calls.length, 1);
  assert.match(calls[0].text, /p\.creator = \$4/);
  assert.match(calls[0].text, /NOT l\.hidden/);
  assert.match(calls[0].text, new RegExp(`LIMIT ${CREATOR_POOLS_MAX}`));
  assert.equal(calls[0].params[3], ME);
  assert.equal(CREATOR_POOLS_MAX, 200);
});

test("byCreator: hidden is never served, whatever the query returned; a burst is one read; no creator is no read", async () => {
  let n = 0;
  const query = async () => { n++; return { rows: [{ ...dbRow(5, "listed"), hidden: true }, dbRow(30, "unlisted")] }; };
  const book = createOpenBook({ query });
  const [a] = await Promise.all([book.byCreator(cfg, ME), book.byCreator(cfg, ME)]);
  assert.equal(a.length, 1);
  assert.equal(n, 1);
  assert.deepEqual(await book.byCreator(cfg, ""), []);
  assert.equal(n, 1);
});

test("a row's listing says the chain's floor (its own openPoolFloorUsd, else $1,000), so the page can say how far a pool is", async () => {
  const query = async () => ({ rows: [dbRow(30, "unlisted")] });
  const [r] = await createOpenBook({ query }).byCreator(cfg, ME);
  assert.equal(r.listing.floorUsd, 2500);
  const [d] = await createOpenBook({ query }).byCreator({ ...cfg, openPoolFloorUsd: undefined, chainId: "2" }, ME);
  assert.equal(d.listing.floorUsd, 1000);
  const body = lpRow({ ...r, pairId: "P" });
  assert.equal(body.listing.floorUsd, 2500);
  assert.equal(body.creator, ME);
});
