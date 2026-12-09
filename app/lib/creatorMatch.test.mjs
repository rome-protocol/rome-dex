// creatorMatch.mjs: "Created by you". The indexer stores a pool's creator as the owner of the destination LP account: the Solana wallet's address, or an EVM user's
// Rome external_auth PDA. The tag compares that SERVED value with the connected wallet's identity; nothing the client holds counts as a creator.
import test from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { walletCreatorIds, isCreatedBy, mineOnly, readMine, writeMine, dropIndexed, MINE_KEY } from "./creatorMatch.mjs";

const ROME_EVM = "RPTWwELXAY4KC9ZPHhaxp7Sq1hHtU3HNEgLbSegCcWf";
const EOA = "0x1111222233334444555566667777888899990000";
const SOL_WALLET = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const pdaOf = (eoa) => PublicKey.findProgramAddressSync([Buffer.from("EXTERNAL_AUTHORITY"), Buffer.from(eoa.slice(2), "hex")], new PublicKey(ROME_EVM))[0].toBase58();

test("a Solana wallet is its own address", () => {
  assert.deepEqual(walletCreatorIds({ solana: SOL_WALLET, evm: null, romeEvmProgramId: ROME_EVM }), [SOL_WALLET]);
});

test("an EVM wallet is its Rome external_auth PDA (the owner the indexer stores for an EVM-lane create), in either case of the address", () => {
  const want = pdaOf(EOA);
  assert.deepEqual(walletCreatorIds({ solana: null, evm: EOA, romeEvmProgramId: ROME_EVM }), [want]);
  assert.deepEqual(walletCreatorIds({ solana: null, evm: EOA.toUpperCase().replace("0X", "0x"), romeEvmProgramId: ROME_EVM }), [want]);
});

test("no wallet, or an EVM wallet on a chain with no program id, has no identity", () => {
  assert.deepEqual(walletCreatorIds({ solana: null, evm: null, romeEvmProgramId: ROME_EVM }), []);
  assert.deepEqual(walletCreatorIds({ solana: null, evm: EOA, romeEvmProgramId: undefined }), []);
  assert.deepEqual(walletCreatorIds({ solana: null, evm: "not an address", romeEvmProgramId: ROME_EVM }), []);
});

test("isCreatedBy: the row's served creator against the wallet's identities; an open row only", () => {
  const ids = [SOL_WALLET];
  assert.equal(isCreatedBy({ source: "open", creator: SOL_WALLET }, ids), true);
  assert.equal(isCreatedBy({ source: "open", creator: pdaOf(EOA) }, ids), false);
  assert.equal(isCreatedBy({ source: "open", creator: pdaOf(EOA) }, [pdaOf(EOA)]), true);
  assert.equal(isCreatedBy({ source: "open", creator: null }, ids), false);
  assert.equal(isCreatedBy({ source: "open" }, ids), false);
  assert.equal(isCreatedBy({ source: "config", creator: SOL_WALLET }, ids), false);
  assert.equal(isCreatedBy({ source: "open", creator: SOL_WALLET }, []), false);
  assert.equal(isCreatedBy(undefined, ids), false);
});

const entry = (key, creator, over = {}) => ({ key, kind: "simple", ref: { source: "open", creator, ...over } });

test("mineOnly: keeps the open pools the wallet created, in order", () => {
  const all = [entry("a", SOL_WALLET), entry("b", "Other"), { key: "c", kind: "clmm", ref: {} }, entry("d", SOL_WALLET), { key: "e", kind: "simple", ref: { source: "config", creator: SOL_WALLET } }];
  assert.deepEqual(mineOnly(all, [SOL_WALLET]).map((e) => e.key), ["a", "d"]);
  assert.deepEqual(mineOnly(all, []).map((e) => e.key), []);
});

test("the My pools choice is remembered per browser; storage that throws or holds junk reads as off", () => {
  const mem = new Map();
  const store = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => { mem.set(k, v); } };
  assert.equal(readMine(store), false);
  writeMine(store, true);
  assert.equal(mem.get(MINE_KEY), "1");
  assert.equal(readMine(store), true);
  writeMine(store, false);
  assert.equal(readMine(store), false);
  const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
  assert.equal(readMine(broken), false);
  assert.doesNotThrow(() => writeMine(broken, true));
  assert.equal(readMine(null), false);
  assert.doesNotThrow(() => writeMine(null, true));
  mem.set(MINE_KEY, "{junk");
  assert.equal(readMine(store), false);
});

test("dropIndexed: a device-list pool the book already holds is not shown twice; the rest stay in order", () => {
  const device = [{ pool: "P1" }, { pool: "P2" }, { pool: "P3" }];
  assert.deepEqual(dropIndexed(device, new Set(["P2"])).map((p) => p.pool), ["P1", "P3"]);
  assert.deepEqual(dropIndexed(device, new Set()).map((p) => p.pool), ["P1", "P2", "P3"]);
  assert.deepEqual(dropIndexed(device, new Set(["P1", "P2", "P3"])), []);
});
