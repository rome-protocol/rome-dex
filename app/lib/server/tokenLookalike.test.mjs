// The look-alike guard of the token service runs against the chain's configured tokens (it used to run against none).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTokenService as createRealTokenService } from "./tokenService.mjs";

const createTokenService = (deps) => createRealTokenService({ jupiter: null, registry: null, ...deps });
const USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const SOL = "So11111111111111111111111111111111111111112";
const FAKE_USDC = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs";
const bare = { chainId: "200010", name: "Hadrian", solanaRpc: "unused" };
const configured = { ...bare, dex: { tiers: [{ mintA: USDC, mintB: SOL, pairId: "USDC-SOL", symbols: { A: "USDC", B: "SOL" } }] } };
const meta = (mint, symbol) => async () => ({ kind: "token", mint, decimals: 6, symbol, name: "x", uri: "", program: "token", source: "metaplex" });

test("a token that calls itself like a configured token, with another mint, is named with its short mint", async () => {
  const id = await createTokenService({ readMeta: meta(FAKE_USDC, "USDC") }).identity(configured, FAKE_USDC);
  assert.equal(id.symbol, "USDC (7vfC…voxs)");
  assert.equal(id.source, "chain");
});

test("the configured token itself keeps its plain symbol; a chain with no tokens configured adds nothing", async () => {
  assert.equal((await createTokenService({ readMeta: meta(USDC, "USDC") }).identity(configured, USDC)).symbol, "USDC");
  assert.equal((await createTokenService({ readMeta: meta(FAKE_USDC, "USDC") }).identity(bare, FAKE_USDC)).symbol, "USDC");
});

test("the look-alike check folds case and full-width letters", async () => {
  assert.equal((await createTokenService({ readMeta: meta(FAKE_USDC, "usdc") }).identity(configured, FAKE_USDC)).symbol, "usdc (7vfC…voxs)");
  assert.equal((await createTokenService({ readMeta: meta(FAKE_USDC, "ＵＳＤＣ") }).identity(configured, FAKE_USDC)).symbol, "ＵＳＤＣ (7vfC…voxs)");
});

// ---- review: the suffixed display symbol must not hide the look-alike from the indexer ----
import { resolveTokens } from "../../indexer/openListing.mjs";
import { createOpenBook } from "./openBook.mjs";
import { resolvePoolAddresses, TOKEN_PROGRAM } from "../poolPda.mjs";

const mintAcct = () => { const d = new Uint8Array(82); d[44] = 6; d[45] = 1; return { data: d, owner: TOKEN_PROGRAM }; };
const rpcOf = { accountsInfo: async (keys) => ({ slot: 1, accounts: keys.map(() => mintAcct()) }) };
const PROGRAM = "6uGAEN6UJgJUcDoUNHtGQoGwcSRSx4nEBtsYtfkhyaey";

test("identity keeps the token's own symbol beside the display symbol", async () => {
  const id = await createTokenService({ readMeta: meta(FAKE_USDC, "USDC") }).identity(configured, FAKE_USDC);
  assert.equal(id.symbol, "USDC (7vfC…voxs)");
  assert.equal(id.baseSymbol, "USDC");
});

test("token service -> resolveTokens -> book: a fake USDC is stored with its own symbol and the configured USDC as its look-alike, and shown suffixed", async () => {
  const service = createTokenService({ readMeta: meta(FAKE_USDC, "USDC") });
  const [row] = await resolveTokens({ chain: configured, mints: [FAKE_USDC], service, rpc: rpcOf, now: 5 });
  assert.equal(row.symbol, "USDC");
  assert.equal(row.lookalike_of, USDC);
  assert.equal(row.verified, false);

  const chain = { ...configured, solanaCluster: "devnet", dex: { ...configured.dex, dexProgram: PROGRAM } };
  const addr = resolvePoolAddresses(PROGRAM, FAKE_USDC, SOL, 30, TOKEN_PROGRAM, TOKEN_PROGRAM);
  const st = new Uint8Array(308); st[0] = 2; st[1] = 1;
  const pool = {
    address: addr.pool, program: PROGRAM, mint_a: FAKE_USDC, mint_b: SOL, fee_bps: 30, creator: "C", status: "listed", reason: "x", hidden: false, tvl_usd: 5000,
    sym_a: row.symbol, name_a: row.name, dec_a: 6, tp_a: TOKEN_PROGRAM, ver_a: row.verified, look_a: row.lookalike_of,
    sym_b: "SOL", name_b: "x", dec_b: 9, tp_b: TOKEN_PROGRAM, ver_b: true, look_b: null, state: st, read_at: null,
  };
  const book = createOpenBook({ query: async () => ({ rows: [pool] }) });
  await book.refresh(chain);
  const [t] = book.listed(chain);
  assert.equal(t.tokenA.lookalikeOf, USDC);
  assert.equal(t.tokenA.symbol, "USDC (7vfC…voxs)");
});

// ---- second review: the Jupiter path gets the same suffix ----
test("a Jupiter-verified token on another mint that calls itself USDC is shown suffixed too; its own symbol stays in baseSymbol", async () => {
  const jupiter = { token: async (mint) => ({ id: mint, symbol: "USDC", name: "Fake Dollar", icon: "https://cdn.example.com/x.png", isVerified: true }) };
  const id = await createTokenService({ jupiter, readMeta: async () => { throw new Error("not read"); } }).identity(configured, FAKE_USDC);
  assert.equal(id.source, "jupiter");
  assert.equal(id.symbol, "USDC (7vfC…voxs)");
  assert.equal(id.baseSymbol, "USDC");
  // the configured mint itself is not a look-alike of itself
  const own = await createTokenService({ jupiter, readMeta: async () => { throw new Error("not read"); } }).identity(configured, USDC);
  assert.equal(own.symbol, "USDC");
});
