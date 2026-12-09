// unindexedPool.mjs: a pool that exists on chain but is not in the book yet (the indexer is up to a minute behind a create). Its page reads it on chain: the pool account,
// its mints, vaults and LP mint, checked with the indexer's own check (lib/openPoolCheck.mjs), and says "Indexing…". Only a successful empty read says it does not exist.
import test from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { unindexedPool, onChainAddresses } from "./unindexedPool.mjs";
import { checkPool } from "./openPoolCheck.mjs";
import { lookupState } from "./openPoolPage.mjs";
import { whyNotTradeable } from "./poolBook.mjs";
import { tokenTag } from "./tokenLabel.mjs";
import { resolvePoolAddresses, TOKEN_PROGRAM, TOKEN_2022_PROGRAM } from "./poolPda.mjs";

const PROGRAM = "6uGAEN6UJgJUcDoUNHtGQoGwcSRSx4nEBtsYtfkhyaey";
const MINT_X = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs";
const SOL = "So11111111111111111111111111111111111111112";
const CREATOR = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const k = (b58) => new PublicKey(b58).toBytes();
const acct = (data, owner) => ({ data, owner });

function stateBytes({ resolved, mintA, mintB, feeBps = 30, curve = 0 }) {
  const b = new Uint8Array(308);
  b[0] = 2; b[1] = 1; b[2] = resolved.authorityBump;
  b.set(k(TOKEN_PROGRAM), 3); b.set(k(resolved.vaultA), 35); b.set(k(resolved.vaultB), 67); b.set(k(resolved.lpMint), 99); b.set(k(mintA), 131); b.set(k(mintB), 163);
  const dv = new DataView(b.buffer);
  const owner = Math.floor(feeBps / 6);
  dv.setBigUint64(195, BigInt(feeBps - owner), true); dv.setBigUint64(203, 10000n, true); dv.setBigUint64(211, BigInt(owner), true); dv.setBigUint64(219, 10000n, true);
  b[259] = curve;
  return b;
}
const tokenAccount = (owner, amount = 0n) => { const b = new Uint8Array(165); b.set(k(owner), 32); new DataView(b.buffer).setBigUint64(64, amount, true); return b; };
const mintAccount = (decimals, supply = 0n) => { const b = new Uint8Array(82); new DataView(b.buffer).setBigUint64(36, supply, true); b[44] = decimals; b[45] = 1; return b; };

function chain({ mintA = MINT_X, mintB = SOL, feeBps = 30, decA = 6, decB = 9, reserveA = 500_000_000n, reserveB = 1_000_000_000n } = {}) {
  const resolved = resolvePoolAddresses(PROGRAM, mintA, mintB, feeBps, TOKEN_PROGRAM, TOKEN_PROGRAM);
  return {
    resolved,
    read: {
      address: resolved.pool, program: PROGRAM,
      state: acct(stateBytes({ resolved, mintA, mintB, feeBps }), PROGRAM),
      destination: acct(tokenAccount(CREATOR, 1000n), TOKEN_PROGRAM),
      mintAccountA: acct(mintAccount(decA), TOKEN_PROGRAM), mintAccountB: acct(mintAccount(decB), TOKEN_PROGRAM),
      vaultA: acct(tokenAccount(resolved.authority, reserveA), TOKEN_PROGRAM), vaultB: acct(tokenAccount(resolved.authority, reserveB), TOKEN_PROGRAM),
      lpMint: acct(mintAccount(6, 22_360_679n), TOKEN_PROGRAM),
      identityOf: (m) => (m === SOL ? { symbol: "SOL", name: "Wrapped SOL", verified: true } : { symbol: "FOO", name: "Foo coin", verified: false }), configured: new Set([SOL]),
    },
  };
}

test("onChainAddresses: the state names the mints and the fee; the vaults, LP mint and destination are derived from them", () => {
  const c = chain();
  const s = onChainAddresses({ address: c.read.address, program: PROGRAM, state: c.read.state });
  assert.equal(s.ok, true);
  assert.equal(s.mintA, MINT_X);
  assert.equal(s.mintB, SOL);
  assert.equal(s.feeBps, 30);
  const r = c.resolved;
  assert.deepEqual([s.vaultA, s.vaultB, s.lpMint, s.destination], [r.vaultA, r.vaultB, r.lpMint, r.destination]);
});

test("onChainAddresses: nothing at the address, a foreign account, an uninitialised or non-constant-product pool: not a pool", () => {
  const c = chain();
  assert.equal(onChainAddresses({ address: c.read.address, program: PROGRAM, state: null }).ok, false);
  assert.equal(onChainAddresses({ address: c.read.address, program: PROGRAM, state: acct(c.read.state.data, "11111111111111111111111111111111") }).ok, false);
  assert.equal(onChainAddresses({ address: MINT_X, program: PROGRAM, state: c.read.state }).ok, false); // not the canonical address of what the state names
  const lie = { ...c.read.state, data: stateBytes({ resolved: c.resolved, mintA: MINT_X, mintB: SOL, curve: 1 }) };
  assert.equal(onChainAddresses({ address: c.read.address, program: PROGRAM, state: lie }).ok, false);
});

test("a pool read on chain: reserves, tokens, fee and creator, unlisted and 'Indexing…'", () => {
  const { read } = chain();
  const out = unindexedPool(read);
  assert.equal(out.status, "found");
  const r = out.row;
  assert.equal(r.source, "open");
  assert.equal(r.listed, false);
  assert.equal(r.indexing, true);
  assert.equal(r.swapState, read.address);
  assert.equal(r.tier, "0.30%");
  assert.equal(r.bps, 30);
  assert.equal(r.mintA, MINT_X);
  assert.equal(r.mintB, SOL);
  assert.equal(r.symbolA, "FOO");
  assert.equal(r.symbolB, "SOL");
  assert.equal(r.decimalsA, 6);
  assert.equal(r.decimalsB, 9);
  assert.equal(r.reserveA, "500000000");
  assert.equal(r.reserveB, "1000000000");
  assert.equal(r.creator, CREATOR);
  assert.equal(r.routable, true);
  assert.equal(r.tokenA.configured, false);
  assert.equal(r.tokenB.configured, true);
  assert.equal(r.tokenA.verified, false);
  assert.equal(r.listing.status, "unlisted");
  assert.equal(r.listing.tvlUsd, null);
  assert.equal(r.vaultA, chain().resolved.vaultA);
  assert.equal(r.pairName, "FOO / SOL");
});

test("the on-chain row agrees with the indexer's check of the same accounts (one rule)", () => {
  const { read } = chain();
  const v = checkPool({ address: read.address, program: PROGRAM, state: read.state, dest: read.destination, mintAccountA: read.mintAccountA, mintAccountB: read.mintAccountB });
  const r = unindexedPool(read).row;
  assert.equal(v.ok, true);
  assert.deepEqual([r.mintA, r.mintB, r.bps, r.creator, r.routable], [v.mint_a, v.mint_b, v.fee_bps, v.creator, v.routable]);
});

test("only the state account decides 'none': no account, a foreign owner, or a state that fails the check", () => {
  const { read } = chain();
  assert.equal(unindexedPool({ ...read, state: null }).status, "none");
  assert.equal(unindexedPool({ ...read, state: acct(read.state.data, "11111111111111111111111111111111") }).status, "none");
  assert.equal(unindexedPool({ ...read, address: MINT_X }).status, "none"); // not the canonical address of what the state names
});

test("a pool the state confirms is never 'does not exist': a failed read of the rest is 'failed'", () => {
  const { read } = chain();
  assert.equal(unindexedPool({ ...read, mintAccountA: null }).status, "failed");
  assert.equal(unindexedPool({ ...read, mintAccountB: null }).status, "failed");
  assert.equal(unindexedPool({ ...read, vaultA: null }).status, "failed");
  assert.equal(unindexedPool({ ...read, vaultB: null }).status, "failed");
  assert.equal(unindexedPool({ ...read, lpMint: null }).status, "failed");
  assert.equal(unindexedPool({ ...read, mintAccountA: acct(new Uint8Array(10), TOKEN_PROGRAM) }).status, "failed"); // not a mint
});

test("a Token-2022 pool: found, shown as not supported (not routable), reserves unread (never 'does not exist')", () => {
  const r2 = resolvePoolAddresses(PROGRAM, MINT_X, SOL, 30, TOKEN_2022_PROGRAM, TOKEN_PROGRAM);
  const base = chain().read;
  const read = { ...base, address: r2.pool, state: acct(stateBytes({ resolved: r2, mintA: MINT_X, mintB: SOL }), PROGRAM), mintAccountA: acct(mintAccount(6), TOKEN_2022_PROGRAM), vaultA: null, vaultB: null, lpMint: null };
  const out = unindexedPool(read);
  assert.equal(out.status, "found");
  assert.equal(out.row.routable, false);
  assert.equal(out.row.tokenA.tokenProgram, TOKEN_2022_PROGRAM);
  assert.equal(out.row.reserveA, null);
  assert.equal(out.row.reserveB, null);
  assert.equal(out.row.indexing, true);
  assert.equal(whyNotTradeable(out.row, PROGRAM) !== null, true);
});

test("a token's verification comes from the token service (registry or Jupiter), not only from the chain's own list", () => {
  const { read } = chain();
  const r = unindexedPool({ ...read, identityOf: (m) => (m === SOL ? { symbol: "SOL", name: "Wrapped SOL", verified: true } : { symbol: "FOO", name: "Foo coin", verified: true }) }).row;
  assert.equal(r.tokenA.verified, true);
  assert.equal(r.tokenA.configured, false);
  assert.equal(r.tokenA.name, "Foo coin");
  assert.equal(unindexedPool(read).row.tokenA.verified, false);
});

test("onChainAddresses: the vaults follow each mint's token program once the mints are read", () => {
  const c = chain();
  const s = onChainAddresses({ address: c.read.address, program: PROGRAM, state: c.read.state, ownerA: TOKEN_2022_PROGRAM, ownerB: TOKEN_PROGRAM });
  const r2 = resolvePoolAddresses(PROGRAM, MINT_X, SOL, 30, TOKEN_2022_PROGRAM, TOKEN_PROGRAM);
  assert.deepEqual([s.vaultA, s.vaultB, s.lpMint], [r2.vaultA, r2.vaultB, r2.lpMint]);
});

test("lookupState: 'does not exist' only after a successful empty answer AND a successful empty on-chain read; an on-chain pool shows; a failed read is a failure", () => {
  const base = { shown: undefined, done: true, error: false };
  assert.equal(lookupState({ ...base, onChain: "none" }), "missing");
  assert.equal(lookupState({ ...base, onChain: "found" }), "chain");
  assert.equal(lookupState({ ...base, onChain: "failed" }), "failed");
  assert.equal(lookupState({ ...base, onChain: "pending" }), "loading");
  assert.equal(lookupState(base), "loading"); // the on-chain read has not been asked yet
  assert.equal(lookupState({ shown: { swapState: "x" }, done: true, error: false, onChain: "pending" }), "row");
  assert.equal(lookupState({ shown: undefined, done: false, error: true }), "failed");
});

test("a token the token service calls a look-alike carries lookalikeOf while the pool is Indexing, so the row tags it Look-alike", () => {
  const { read } = chain();
  const row = unindexedPool({ ...read, identityOf: (m) => (m === SOL ? { symbol: "SOL", name: "Wrapped SOL", verified: true } : { symbol: "USDC (MINT…)", name: "x", verified: false, lookalikeOf: "ListedUsdcMint" }) }).row;
  assert.equal(row.tokenA.lookalikeOf, "ListedUsdcMint");
  assert.equal(row.tokenB.lookalikeOf, null);
  assert.equal(tokenTag(row.tokenA), "Look-alike");
  assert.equal(tokenTag(unindexedPool(read).row.tokenA), "Unverified"); // no look-alike answer: as before
});
