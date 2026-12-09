import { test } from "node:test";
import assert from "node:assert/strict";
import {
  quoteFeesFor,
  decodeSwapV2,
  lpOwnedReserves,
  reservesFromVaults,
  poolMatchesDerivation,
  classifyPoolAccount,
  PROTOCOL_FEES_A_OFFSET,
  PROTOCOL_FEES_B_OFFSET,
  IS_INITIALIZED_OFFSET, BUMP_SEED_OFFSET, TOKEN_A_OFFSET, TOKEN_B_OFFSET, POOL_MINT_OFFSET,
  TOKEN_A_MINT_OFFSET, TOKEN_B_MINT_OFFSET, FEES_OFFSET, CURVE_TYPE_OFFSET,
} from "./swapState.mjs";

// Cross-language byte pin: the Rust layout test's own pinned constants
// (program/src/state.rs:303-304,330-331 — TEST_PROTOCOL_FEES_A = 111_222,
// TEST_PROTOCOL_FEES_B = 333_444) at the SAME account-relative offsets the
// Rust `swap_v2_offsets_pinned` test asserts (292/300). Every non-fee byte
// is filled with a distinct sentinel (0xAB), not zero — an off-by-one or
// wrong-width read picks up sentinel bytes and produces a wildly
// wrong number instead of coincidentally matching.
const LATEST_LEN = 308; // SwapVersion::LATEST_LEN
function fixture(version = 2) {
  const buf = new Uint8Array(LATEST_LEN).fill(0xab);
  buf[0] = version;
  const feesA = 111_222n;
  const feesB = 333_444n;
  writeU64LE(buf, PROTOCOL_FEES_A_OFFSET, feesA);
  writeU64LE(buf, PROTOCOL_FEES_B_OFFSET, feesB);
  return buf;
}
function writeU64LE(buf, offset, v) {
  for (let i = 0; i < 8; i++) {
    buf[offset + i] = Number(v & 0xffn);
    v >>= 8n;
  }
}

test("decodeSwapV2 reads protocol_fees_a/b at the pinned offsets", () => {
  const decoded = decodeSwapV2(fixture());
  assert.equal(decoded.protocolFeesA, 111_222n);
  assert.equal(decoded.protocolFeesB, 333_444n);
});

// Decoder accepts version != 2 — must return null for anything else,
// including the retired v1 byte and a garbage/uninitialized account.
test("decodeSwapV2 fails closed on a non-v2 version byte", () => {
  assert.equal(decodeSwapV2(fixture(1)), null); // retired v1 shape
  assert.equal(decodeSwapV2(fixture(0)), null); // uninitialized
  assert.equal(decodeSwapV2(fixture(9)), null); // unknown/garbage
});

test("decodeSwapV2 fails closed on a too-short buffer", () => {
  assert.equal(decodeSwapV2(new Uint8Array(10)), null);
  assert.equal(decodeSwapV2(null), null);
});

// A-arm: the A-side subtraction must not be dropped.
test("lpOwnedReserves excludes protocol_fees_a from vaultA", () => {
  const { reserveA } = lpOwnedReserves({ vaultA: 1000n, vaultB: 0n, feesA: 300n, feesB: 0n });
  assert.equal(reserveA, 700n);
});

// B-arm (drops the B-side subtraction) — its own case, symmetric to
// the A-arm above (every two-sided thing gets both arms
// tested independently).
test("lpOwnedReserves excludes protocol_fees_b from vaultB", () => {
  const { reserveB } = lpOwnedReserves({ vaultA: 0n, vaultB: 2000n, feesA: 0n, feesB: 500n });
  assert.equal(reserveB, 1500n);
});

// The zero-clamp must stay — a transient RPC-read skew (counter read
// after a vault credit, before its own accrual write) must clamp to 0,
// never go negative.
test("lpOwnedReserves clamps to zero when the counter exceeds the vault", () => {
  const { reserveA, reserveB } = lpOwnedReserves({ vaultA: 100n, vaultB: 100n, feesA: 500n, feesB: 900n });
  assert.equal(reserveA, 0n);
  assert.equal(reserveB, 0n);
});

// A null decode (transient RPC failure of the
// swap-state read, or a not-yet-v2 account) must read as "pool unavailable"
// — reserves 0n — NOT the raw vault balance with fees treated as 0. The
// vault-read failure arm already fails closed (a failed getAccount ->
// 0n vault -> lpOwnedReserves clamps to 0); this pins the STATE-read arm to
// the same shape so the two failure modes can't diverge.
test("reservesFromVaults fails CLOSED on a null decode — not raw vault", () => {
  const { reserveA, reserveB } = reservesFromVaults({
    vaultA: 5_000_000n, vaultB: 3_000_000n, decoded: null,
  });
  assert.equal(reserveA, 0n);
  assert.equal(reserveB, 0n);
});

test("reservesFromVaults excludes fees normally when decode succeeds", () => {
  const { reserveA, reserveB } = reservesFromVaults({
    vaultA: 1000n, vaultB: 2000n, decoded: { protocolFeesA: 300n, protocolFeesB: 500n },
  });
  assert.equal(reserveA, 700n);
  assert.equal(reserveB, 1500n);
});

// ── Discovery validation: a pool at the canonical address must
// DESCRIBE that pool — stored mints, vaults, LP mint, bump, fee tier — or it
// is not presented as the requested pair. Offsets pin program/src/state.rs's
// SwapV2 pack order (is_initialized 1, bump 2, token_program 3, token_a 35,
// token_b 67, pool_mint 99, token_a_mint 131, token_b_mint 163, fees 195,
// curve 259, counters 292/300 — LATEST_LEN 308). ──
const K = (fill) => new Uint8Array(32).fill(fill);
function identityFixture({ initialized = 1, bump = 251, curve = 0, tradeNum = 25n, ownerNum = 5n } = {}) {
  const buf = new Uint8Array(LATEST_LEN);
  buf[0] = 2;
  buf[IS_INITIALIZED_OFFSET] = initialized;
  buf[BUMP_SEED_OFFSET] = bump;
  buf.set(K(0x11), TOKEN_A_OFFSET);       // vault A
  buf.set(K(0x22), TOKEN_B_OFFSET);       // vault B
  buf.set(K(0x33), POOL_MINT_OFFSET);     // LP mint
  buf.set(K(0x44), TOKEN_A_MINT_OFFSET);  // mint A
  buf.set(K(0x55), TOKEN_B_MINT_OFFSET);  // mint B
  writeU64LE(buf, FEES_OFFSET, tradeNum); writeU64LE(buf, FEES_OFFSET + 8, 10_000n);
  writeU64LE(buf, FEES_OFFSET + 16, ownerNum); writeU64LE(buf, FEES_OFFSET + 24, 10_000n);
  buf[CURVE_TYPE_OFFSET] = curve;
  return buf;
}
const EXPECTED = { mintA: K(0x44), mintB: K(0x55), vaultA: K(0x11), vaultB: K(0x22), lpMint: K(0x33), authorityBump: 251, feeBps: 30,
  tierFees: { tradeNum: 25n, tradeDen: 10_000n, ownerNum: 5n, ownerDen: 10_000n } };

test("decodeSwapV2 exposes the identity fields at the pinned offsets", () => {
  const d = decodeSwapV2(identityFixture());
  assert.equal(d.isInitialized, true);
  assert.equal(d.bumpSeed, 251);
  assert.deepEqual(d.tokenA, K(0x11));
  assert.deepEqual(d.tokenBMint, K(0x55));
  assert.deepEqual(d.poolMint, K(0x33));
  assert.equal(d.fees.tradeNum, 25n);
  assert.equal(d.curveType, 0);
});

test("poolMatchesDerivation accepts the pool the address names", () => {
  assert.deepEqual(poolMatchesDerivation(decodeSwapV2(identityFixture()), EXPECTED), { ok: true });
});

test("poolMatchesDerivation refuses each mismatch by name — never a partial match", () => {
  const cases = [
    [{ ...EXPECTED, mintA: K(0x99) }, "stored first mint differs"],
    [{ ...EXPECTED, mintB: K(0x99) }, "stored second mint differs"],
    [{ ...EXPECTED, vaultA: K(0x99) }, "stored first vault is not the canonical vault"],
    [{ ...EXPECTED, vaultB: K(0x99) }, "stored second vault is not the canonical vault"],
    [{ ...EXPECTED, lpMint: K(0x99) }, "stored LP mint is not the canonical LP mint"],
    [{ ...EXPECTED, authorityBump: 250 }, "stored authority bump differs"],
    [{ ...EXPECTED, feeBps: 31 }, "stored fees do not add up to the fee tier"],
    [{ ...EXPECTED, tierFees: { tradeNum: 30n, tradeDen: 10_000n, ownerNum: 0n, ownerDen: 10_000n } }, "stored fees are not the tier's fees"],
  ];
  for (const [expected, reason] of cases) {
    assert.deepEqual(poolMatchesDerivation(decodeSwapV2(identityFixture()), expected), { ok: false, reason });
  }
  assert.deepEqual(poolMatchesDerivation(decodeSwapV2(identityFixture({ initialized: 0 })), EXPECTED), { ok: false, reason: "pool is not initialized" });
  assert.deepEqual(poolMatchesDerivation(decodeSwapV2(identityFixture({ curve: 1 })), EXPECTED), { ok: false, reason: "not a constant-product pool" });
  assert.deepEqual(poolMatchesDerivation(null, EXPECTED), { ok: false, reason: "not a readable pool" });
});

// ── Pre-create classification: the UI must refuse a
// create ONLY when an initialized dex pool already sits at the canonical
// address. Any other account there — an empty system-owned shell someone
// pre-funded with a lamport — is adopted by the program (top-up/allocate/
// assign), so treating it as "pool exists" would hand a griefer a UI-level
// denial the program itself does not have. Bytes-in, verdict-out; no RPC.
const SYSTEM = new Uint8Array(32); // 11111111111111111111111111111111
const DEX = new Uint8Array(32).fill(0x66);
test("classifyPoolAccount: no account -> absent (create may proceed)", () => {
  assert.deepEqual(classifyPoolAccount(null, DEX), { state: "absent" });
});
test("classifyPoolAccount: empty system-owned shell with lamports -> prefunded-shell (create may proceed; the program adopts it)", () => {
  assert.deepEqual(classifyPoolAccount({ owner: SYSTEM, data: new Uint8Array(0), lamports: 1n }, DEX), { state: "prefunded-shell" });
});
test("classifyPoolAccount: initialized dex pool -> exists (refuse before asking for a signature)", () => {
  assert.deepEqual(classifyPoolAccount({ owner: DEX, data: identityFixture(), lamports: 1n }, DEX), { state: "exists" });
});
test("classifyPoolAccount: dex-owned but not an initialized v2 pool, or foreign-owned -> foreign (refuse; explain)", () => {
  assert.equal(classifyPoolAccount({ owner: DEX, data: identityFixture({ initialized: 0 }), lamports: 1n }, DEX).state, "foreign");
  assert.equal(classifyPoolAccount({ owner: new Uint8Array(32).fill(0x99), data: new Uint8Array(10), lamports: 1n }, DEX).state, "foreign");
  assert.equal(classifyPoolAccount({ owner: SYSTEM, data: new Uint8Array(4), lamports: 1n }, DEX).state, "foreign");
});

// Quoting must price with the fees the POOL stores, not a static table
// keyed by bps: the program pins the curated split, but a pool created by
// an older build (or on a lenient build) can carry a different split at the
// same bps, and a quote from the wrong split is a wrong minOut. Fall back to
// the tier table only when the state account could not be decoded.
const TIER_030 = { tradeNum: 25n, tradeDen: 10_000n, ownerNum: 5n, ownerDen: 10_000n };
test("quoteFeesFor: decoded pool -> the STORED fees, even when they differ from the tier table", () => {
  const decoded = decodeSwapV2(identityFixture({ tradeNum: 30n, ownerNum: 0n }));
  assert.deepEqual(quoteFeesFor(decoded, TIER_030), { tradeNum: 30n, tradeDen: 10_000n, ownerNum: 0n, ownerDen: 10_000n });
});
test("quoteFeesFor: no decode -> the fallback tier fees", () => {
  assert.deepEqual(quoteFeesFor(null, TIER_030), TIER_030);
});
