// The Positions page finds a wallet's LP in open pools: token accounts read once, the held mints narrowed to ones shaped like an LP mint, asked of the server 20 at a time,
// and each matched pool read for its share and the tokens the LP holds. Pure parts.
import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { resolvePoolAddresses } from "./poolPda.mjs";
import { heldMints, isLpMintShape, chunk, lpLookupUrl, matchHeld, positionFigures, capCandidates, collectPositions, positionsNote, LOOKUP_CHUNK, MAX_CANDIDATES } from "./openPositions.mjs";

const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const T22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
// A token account as the relay returns it: the first 72 bytes (mint, owner, amount), base64.
const WALLET = Keypair.generate().publicKey.toBase58();
const acct = (mint, amount, pubkey = "x", owner = WALLET) => {
  const b = Buffer.alloc(72);
  b.set(new PublicKey(mint).toBytes(), 0);
  b.set(new PublicKey(owner).toBytes(), 32);
  b.writeBigUInt64LE(BigInt(amount), 64);
  return { pubkey, account: { data: [b.toString("base64"), "base64"] } };
};
const mintA = Keypair.generate().publicKey.toBase58(), mintB = Keypair.generate().publicKey.toBase58(), mintC = Keypair.generate().publicKey.toBase58();

test("heldMints: one entry per mint with what is held across its accounts; empty accounts and bad rows are dropped", () => {
  const short = { account: { data: [Buffer.alloc(40).toString("base64"), "base64"] } };
  const out = heldMints([acct(mintA, 5), acct(mintB, 0), acct(mintA, 7), { account: { data: {} } }, null, short, { account: { data: ["!!!", "base64"] } }, acct(mintC, 2n ** 63n)]);
  assert.deepEqual(out.map((h) => [h.mint, h.amount]), [[mintA, 12n], [mintC, 2n ** 63n]]);
  // each held mint carries its accounts (address, mint, owner, amount): the balance rule picks among them
  assert.deepEqual(out[0].accounts, [{ address: "x", mint: mintA, owner: WALLET, amount: 5n }, { address: "x", mint: mintA, owner: WALLET, amount: 7n }]);
  assert.deepEqual(heldMints(undefined), []);
});

test("isLpMintShape: a classic mint of 6 decimals (what CreatePool makes); another program, other decimals or a short account are not", () => {
  const mint = (decimals, len = 82) => { const d = new Uint8Array(len); d[44] = decimals; return d; };
  assert.equal(isLpMintShape({ owner: TOKEN, data: mint(6) }), true);
  assert.equal(isLpMintShape({ owner: TOKEN, data: mint(9) }), false);
  assert.equal(isLpMintShape({ owner: T22, data: mint(6) }), false);
  assert.equal(isLpMintShape({ owner: TOKEN, data: mint(6, 40) }), false);
  assert.equal(isLpMintShape(null), false);
});

test("chunk and the bounds: 20 mints per server request, and a wallet's candidates are capped", () => {
  assert.equal(LOOKUP_CHUNK, 20);
  assert.ok(MAX_CANDIDATES >= LOOKUP_CHUNK && MAX_CANDIDATES % LOOKUP_CHUNK === 0);
  const xs = Array.from({ length: 45 }, (_, i) => `m${i}`);
  assert.deepEqual(chunk(xs, 20).map((c) => c.length), [20, 20, 5]);
  assert.deepEqual(chunk([], 20), []);
});

test("lpLookupUrl: the chain and the mints, open=1", () => {
  assert.equal(lpLookupUrl("200010", ["a", "b"]), "/api/pools?chain=200010&open=1&lp=a,b");
});

test("matchHeld: a server row matches the held mint it was found by, with the LP of the balance rule (ATA + the creation account); a row for a mint not held, or held only in a stray account, is dropped", () => {
  const prog = Keypair.generate().publicKey.toBase58();
  const mk = (n) => { const a = resolvePoolAddresses(prog, mintA, mintB, n, TOKEN, TOKEN); return { swapState: a.pool, poolMint: a.lpMint, program: prog, addr: a }; };
  const p1 = mk(30), p2 = mk(100), p3 = mk(5), p4 = mk(1);
  const ataOf = (p) => getAssociatedTokenAddressSync(new PublicKey(p.poolMint), new PublicKey(WALLET), true).toBase58();
  const held = heldMints([
    acct(p1.poolMint, 100, ataOf(p1)), acct(p1.poolMint, 999, p1.addr.destination), // ATA + the creation account: both count
    acct(p2.poolMint, 5, ataOf(p2)), acct(p2.poolMint, 77, Keypair.generate().publicKey.toBase58()), // a stray account does not
    acct(p4.poolMint, 9, Keypair.generate().publicKey.toBase58()), // held only in a stray account: no position
  ]);
  const rows = [p1, p3, p2, p4].map((p) => ({ swapState: p.swapState, poolMint: p.poolMint, program: p.program }));
  const out = matchHeld(rows, held, WALLET);
  assert.deepEqual(out.map((m) => [m.row.swapState, m.lp]), [[p1.swapState, 1099n], [p2.swapState, 5n]]);
});

test("positionFigures: the share is of the effective supply (mint supply plus the 1,000 lock) and the tokens are the screen's withdrawal arithmetic", () => {
  const reserves = { rA: 1_000_000n, rB: 2_000_000n, lpS: 5_001_000n };
  const f = positionFigures(5_000_000n, reserves);
  assert.equal(f.outA, (5_000_000n * 1_000_000n) / 5_001_000n);
  assert.equal(f.outB, (5_000_000n * 2_000_000n) / 5_001_000n);
  assert.ok(Math.abs(f.sharePct - (5_000_000 / 5_001_000) * 100) < 1e-9);
  assert.deepEqual(positionFigures(0n, reserves), { sharePct: 0, outA: 0n, outB: 0n });
  assert.deepEqual(positionFigures(5n, { rA: 0n, rB: 0n, lpS: 0n }), { sharePct: 0, outA: 0n, outB: 0n });
});

const DEX = "Prog";
const tokOf = (symbol, prog = TOKEN) => Object.fromEntries([["mint", `M${symbol}`], ["symbol", symbol], ["decimals", 6], ["tokenProgram", prog]]);
const lpRow = (over = {}) => ({
  swapState: "P1", poolMint: "LP1", program: DEX, mintA: "MA", mintB: "MB", vaultA: "VA", vaultB: "VB", authority: "AU", decimalsA: 6, decimalsB: 9,
  routable: true, tokenA: tokOf("A"), tokenB: tokOf("B"), ...over,
});
const reserves = { rA: 1n, rB: 1n, lpS: 1n };

test("collectPositions: a Token-2022 pool with a classic LP mint is left out and is no failed read (it never reaches the reader)", async () => {
  const reads = [];
  const matched = [
    { row: lpRow({ swapState: "P2", routable: false, tokenB: tokOf("B", T22) }), lp: 5n },
    { row: lpRow({ swapState: "P1" }), lp: 7n },
  ];
  const out = await collectPositions(matched, DEX, async (row) => { reads.push(row.swapState); return reserves; });
  assert.equal(out.failed, false);
  assert.deepEqual(out.positions.map((p) => [p.row.swapState, p.lp]), [["P1", 7n]]);
  assert.deepEqual(reads, ["P1"]);
});

test("collectPositions: a pool of another program is left out; one whose tokens are not read yet, or whose read throws, sets failed", async () => {
  const other = await collectPositions([{ row: lpRow({ program: "Other" }), lp: 1n }], DEX, async () => reserves);
  assert.deepEqual(other, { positions: [], failed: false });
  const notRead = await collectPositions([{ row: lpRow({ vaultA: "" }), lp: 1n }], DEX, async () => reserves);
  assert.deepEqual(notRead, { positions: [], failed: true });
  const threw = await collectPositions([{ row: lpRow(), lp: 1n }, { row: lpRow({ swapState: "P0" }), lp: 2n }], DEX, async (r) => { if (r.swapState === "P1") throw new Error("rpc"); return reserves; });
  assert.equal(threw.failed, true);
  assert.deepEqual(threw.positions.map((p) => p.row.swapState), ["P0"]);
});

test("positionsNote: a failed read says it will be read again; a wallet with too many tokens says only what is true (nothing refreshes it)", () => {
  assert.equal(positionsNote({ failed: false, truncated: false }), null);
  assert.equal(positionsNote({ failed: true, truncated: false }), "Some balances could not be read right now, so this list may be incomplete. It will refresh on its own.");
  const t = positionsNote({ failed: false, truncated: true });
  assert.equal(t, "This list may be incomplete: the wallet holds many tokens.");
  assert.doesNotMatch(t, /refresh/);
  // both: the failed read's sentence (it does refresh), and the truncation is still said
  assert.match(positionsNote({ failed: true, truncated: true }), /many tokens/);
});

test("capCandidates: more LP-shaped mints than the cap are cut and said to be (the page then notes the list may be incomplete)", () => {
  const mints = (n) => Array.from({ length: n }, (_, i) => ({ mint: `m${i}`, amount: 1n }));
  const full = capCandidates(mints(MAX_CANDIDATES));
  assert.equal(full.truncated, false);
  assert.equal(full.candidates.length, MAX_CANDIDATES);
  const over = capCandidates(mints(MAX_CANDIDATES + 1));
  assert.equal(over.truncated, true);
  assert.equal(over.candidates.length, MAX_CANDIDATES);
});
