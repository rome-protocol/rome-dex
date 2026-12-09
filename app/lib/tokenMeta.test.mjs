import test from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import {
  decodeMint, decodeMetaplex, decodeToken2022Meta, metadataAddress, shortMint, displaySymbol, capSymbol, capName, readTokenMeta,
  TOKEN_PROGRAM, TOKEN_2022_PROGRAM, METADATA_PROGRAM,
} from "./tokenMeta.mjs";

const MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const str = (s, pad = 0) => { const b = Buffer.from(s, "utf8"); const out = Buffer.alloc(4 + Math.max(b.length, pad)); out.writeUInt32LE(Math.max(b.length, pad)); b.copy(out, 4); return out; };

function mintData(decimals, init = 1, len = 82) { const d = Buffer.alloc(len); d[44] = decimals; d[45] = init; return d; }
function metaplex(mint, name, symbol, uri = "https://x") {
  return Buffer.concat([Buffer.from([4]), Buffer.alloc(32, 7), new PublicKey(mint).toBuffer(), str(name, 32), str(symbol, 10), str(uri, 200), Buffer.from([0, 0, 0])]);
}
function token2022(decimals, name, symbol) {
  const base = Buffer.concat([mintData(decimals), Buffer.alloc(165 - 82), Buffer.from([1])]);
  const value = Buffer.concat([Buffer.alloc(32), Buffer.alloc(32), str(name), str(symbol), str("u"), Buffer.alloc(4)]);
  const tl = Buffer.alloc(4); tl.writeUInt16LE(19, 0); tl.writeUInt16LE(value.length, 2);
  const other = Buffer.alloc(4); other.writeUInt16LE(3, 0); other.writeUInt16LE(2, 2); // an unrelated extension first
  return Buffer.concat([base, other, Buffer.alloc(2), tl, value]);
}
const acct = (owner, data) => ({ owner, data: [Buffer.from(data).toString("base64"), "base64"], lamports: 1, executable: false });
const reply = (value, ok = true) => async () => ({ ok, json: async () => ({ jsonrpc: "2.0", id: 1, result: { value } }) });

test("decodeMint: decimals; not initialised or too short is null", () => {
  assert.deepEqual(decodeMint(mintData(6)), { decimals: 6, isInitialized: true });
  assert.equal(decodeMint(mintData(6, 0)), null);
  assert.equal(decodeMint(Buffer.alloc(10)), null);
  assert.equal(decodeMint(null), null);
});

test("decodeMetaplex reads padded name and symbol and checks the mint", () => {
  const d = metaplex(MINT, "USD Coin", "USDC");
  assert.deepEqual(decodeMetaplex(new Uint8Array(d), MINT), { name: "USD Coin", symbol: "USDC", uri: "https://x" });
  assert.equal(decodeMetaplex(new Uint8Array(d), "So11111111111111111111111111111111111111112"), null); // a different mint's metadata
  assert.equal(decodeMetaplex(new Uint8Array(Buffer.from([1, 2, 3])), MINT), null);
  const bad = Buffer.from(d); bad[0] = 9;
  assert.equal(decodeMetaplex(new Uint8Array(bad)), null);
  // a length that runs past the data is not read
  const cut = Buffer.concat([Buffer.from([4]), Buffer.alloc(64), Buffer.from([255, 255, 0, 0])]);
  assert.equal(decodeMetaplex(new Uint8Array(cut)), null);
});

test("decodeToken2022Meta finds the metadata extension after other extensions", () => {
  assert.deepEqual(decodeToken2022Meta(new Uint8Array(token2022(9, "Wrapped Thing", "WTH"))), { name: "Wrapped Thing", symbol: "WTH", uri: "u" });
  assert.equal(decodeToken2022Meta(new Uint8Array(mintData(6))), null);
  assert.equal(decodeToken2022Meta(new Uint8Array(Buffer.concat([mintData(6), Buffer.alloc(100), Buffer.from([1])]))), null);
});

test("metadataAddress is the Metaplex PDA of the mint", () => {
  const want = PublicKey.findProgramAddressSync([Buffer.from("metadata"), new PublicKey(METADATA_PROGRAM).toBuffer(), new PublicKey(MINT).toBuffer()], new PublicKey(METADATA_PROGRAM))[0].toBase58();
  assert.equal(metadataAddress(MINT), want);
  assert.throws(() => metadataAddress("nope"));
});

test("displaySymbol caps what a token calls itself: 32 characters of symbol, 64 of name (a Token-2022 string can be kilobytes)", () => {
  assert.equal(displaySymbol({ symbol: "S".repeat(5000), name: "", mint: MINT }).length, 32);
  assert.equal(displaySymbol({ symbol: "", name: "N".repeat(5000), mint: MINT }).length, 32); // the name stands in for a symbol: still a symbol
  assert.equal(capName("N".repeat(5000)).length, 64);
  assert.equal(capSymbol("USDC"), "USDC");
  assert.equal(capSymbol(null), null);
  assert.equal(displaySymbol({ symbol: "U".repeat(32), name: "", mint: MINT }, [{ symbol: "U".repeat(32), mint: "Other" }]), `${"U".repeat(32)} (${shortMint(MINT)})`); // the clash suffix is added after the cap
});

test("shortMint and displaySymbol: symbol, then name, then the short mint", () => {
  assert.equal(shortMint(MINT), "4zMM…JDncDU".replace("JDncDU", MINT.slice(-4)));
  assert.equal(displaySymbol({ symbol: "USDC", name: "USD Coin", mint: MINT }), "USDC");
  assert.equal(displaySymbol({ symbol: "", name: "USD Coin", mint: MINT }), "USD Coin");
  assert.equal(displaySymbol({ symbol: " ", name: "", mint: MINT }), shortMint(MINT));
});

test("displaySymbol: a symbol that a configured token already has gets the short mint, the configured token itself does not", () => {
  const other = "CLZWsPFnBjEoWqCrW2AGWnYYtcz3VNbkMvg9MqKkvVH";
  const configured = [{ symbol: "USDC", mint: other }];
  assert.equal(displaySymbol({ symbol: "usdc", name: "Fake", mint: MINT }, configured), `usdc (${shortMint(MINT)})`);
  assert.equal(displaySymbol({ symbol: "USDC", name: "USD Coin", mint: other }, configured), "USDC");
  assert.equal(displaySymbol({ symbol: "WIF", name: "", mint: MINT }, configured), "WIF");
  assert.equal(displaySymbol({ symbol: "", name: "USDC", mint: MINT }, configured), `USDC (${shortMint(MINT)})`);
});

test("displaySymbol: invisible and look-alike characters do not hide a configured symbol", () => {
  const other = "CLZWsPFnBjEoWqCrW2AGWnYYtcz3VNbkMvg9MqKkvVH";
  const configured = [{ symbol: "USDC", mint: other }];
  const tail = `USDC (${shortMint(MINT)})`;
  assert.equal(displaySymbol({ symbol: "US\u200bDC", name: "Fake", mint: MINT }, configured), tail); // zero-width space
  assert.equal(displaySymbol({ symbol: "\u202eUSDC\u202c", name: "Fake", mint: MINT }, configured), tail); // bidi override
  assert.equal(displaySymbol({ symbol: "\u2067USDC\u2069", name: "Fake", mint: MINT }, configured), tail); // bidi isolate
  assert.equal(displaySymbol({ symbol: "\uff35\uff33\uff24\uff23", name: "Fake", mint: MINT }, configured), `\uff35\uff33\uff24\uff23 (${shortMint(MINT)})`); // full-width letters fold to USDC
  // metadata read from the chain is cleaned on the way in
  const r = decodeMetaplex(metaplex(MINT, "USD Coin", "US\u200bDC\u202e"));
  assert.equal(r.symbol, "USDC");
});

test("readTokenMeta: a Metaplex-named classic mint", async () => {
  const r = await readTokenMeta({ rpcUrl: "x", mint: MINT, fetchImpl: reply([acct(TOKEN_PROGRAM, mintData(6)), acct(METADATA_PROGRAM, metaplex(MINT, "USD Coin", "USDC"))]) });
  assert.deepEqual(r, { kind: "token", mint: MINT, decimals: 6, symbol: "USDC", name: "USD Coin", uri: "https://x", program: "token", source: "metaplex" });
});

test("readTokenMeta: a mint with no metadata has decimals and no name (the caller shortens the mint)", async () => {
  const r = await readTokenMeta({ rpcUrl: "x", mint: MINT, fetchImpl: reply([acct(TOKEN_PROGRAM, mintData(9)), null]) });
  assert.equal(r.kind, "token"); assert.equal(r.decimals, 9); assert.equal(r.symbol, ""); assert.equal(r.source, "mint");
});

test("readTokenMeta: Token-2022 reads the extension; the app can then say it is not supported", async () => {
  const r = await readTokenMeta({ rpcUrl: "x", mint: MINT, fetchImpl: reply([acct(TOKEN_2022_PROGRAM, token2022(9, "Wrapped Thing", "WTH")), null]) });
  assert.equal(r.kind, "token"); assert.equal(r.program, "token-2022"); assert.equal(r.symbol, "WTH"); assert.equal(r.source, "token-2022"); assert.equal(r.decimals, 9);
});

test("readTokenMeta tells a network failure from a non-mint", async () => {
  assert.deepEqual(await readTokenMeta({ rpcUrl: "x", mint: "not an address", fetchImpl: reply([]) }), { kind: "not-a-mint", why: "address" });
  assert.deepEqual(await readTokenMeta({ rpcUrl: "x", mint: MINT, fetchImpl: reply([null, null]) }), { kind: "not-a-mint", why: "missing" });
  assert.deepEqual(await readTokenMeta({ rpcUrl: "x", mint: MINT, fetchImpl: reply([acct("11111111111111111111111111111111", Buffer.alloc(0)), null]) }), { kind: "not-a-mint", why: "owner" });
  assert.deepEqual(await readTokenMeta({ rpcUrl: "x", mint: MINT, fetchImpl: reply([acct(TOKEN_PROGRAM, Buffer.alloc(165)), null]) }), { kind: "not-a-mint", why: "data" });
  // a token ACCOUNT (165 bytes, bytes 44-45 may look like a mint's) is not a mint
  { const acc = Buffer.alloc(165); acc[44] = 6; acc[45] = 1; assert.deepEqual(await readTokenMeta({ rpcUrl: "x", mint: MINT, fetchImpl: reply([acct(TOKEN_PROGRAM, acc), null]) }), { kind: "not-a-mint", why: "data" }); }
  assert.equal((await readTokenMeta({ rpcUrl: "x", mint: MINT, fetchImpl: async () => { throw new Error("down"); } })).kind, "unreadable");
  assert.equal((await readTokenMeta({ rpcUrl: "x", mint: MINT, fetchImpl: reply(null, false) })).kind, "unreadable");
  assert.equal((await readTokenMeta({ rpcUrl: "x", mint: MINT, fetchImpl: async () => ({ ok: true, json: async () => ({ error: { message: "rate" } }) }) })).kind, "unreadable");
  assert.equal((await readTokenMeta({ rpcUrl: "x", mint: MINT, fetchImpl: async () => ({ ok: true, json: async () => { throw new Error("html"); } }) })).kind, "unreadable");
});
