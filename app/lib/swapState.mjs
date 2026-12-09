// Pure decoder for on-chain rome-dex SwapV2 pool-state bytes
// (program/src/state.rs). Runtime-agnostic — no @solana/web3.js dependency —
// so it's usable from server routes (chain.ts) and node --test alike.
//
// Fail-closed: anything whose version byte isn't 2 is NOT decoded — the
// caller must treat it as pool-unavailable (return null), never silently
// fall back to a v1 layout. The v1 shape no longer exists in program code
// (unknown versions unpack to UninitializedAccount, state.rs:78-86); a byte
// mainnet can never contain must not be trusted here either.

export const SWAP_V2_VERSION = 2;
// Account-relative offsets (include the leading version byte) — pinned at
// program/src/state.rs:209,226,353-359.
export const PROTOCOL_FEES_A_OFFSET = 292;
export const PROTOCOL_FEES_B_OFFSET = 300;
const MIN_LEN = PROTOCOL_FEES_B_OFFSET + 8; // 308 = SwapVersion::LATEST_LEN

function readU64LE(bytes, offset) {
  let v = 0n;
  for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(bytes[offset + i]);
  return v;
}

// Account-relative offsets of the SwapV2 head (program/src/state.rs SwapV2
// pack order: is_initialized, bump_seed, token_program_id, token_a, token_b,
// pool_mint, token_a_mint, token_b_mint, fees(64), swap_curve(33), counters).
export const IS_INITIALIZED_OFFSET = 1;
export const BUMP_SEED_OFFSET = 2;
export const TOKEN_PROGRAM_OFFSET = 3;
export const TOKEN_A_OFFSET = 35;
export const TOKEN_B_OFFSET = 67;
export const POOL_MINT_OFFSET = 99;
export const TOKEN_A_MINT_OFFSET = 131;
export const TOKEN_B_MINT_OFFSET = 163;
export const FEES_OFFSET = 195;
export const CURVE_TYPE_OFFSET = 259;

const bytes32 = (b, o) => Uint8Array.from(b.subarray ? b.subarray(o, o + 32) : b.slice(o, o + 32));

/// Decode a raw SwapV2 account buffer: the two protocol-fee counters (what the
/// reserve readers use) PLUS the identity fields discovery verifies against
/// the canonical derivation: stored vaults, LP mint, mints, bump,
/// fee tier and curve. Pubkeys are 32-byte Uint8Arrays (this module has no
/// web3.js dependency). Returns null (never throws) for anything that isn't
/// a well-formed v2 account — too short, or a version byte other than 2
/// (includes the retired v1 shape and an uninitialized/garbage account).
export function decodeSwapV2(bytes) {
  if (!bytes || bytes.length < MIN_LEN) return null;
  if (bytes[0] !== SWAP_V2_VERSION) return null;
  return {
    isInitialized: bytes[IS_INITIALIZED_OFFSET] === 1,
    bumpSeed: bytes[BUMP_SEED_OFFSET],
    tokenProgramId: bytes32(bytes, TOKEN_PROGRAM_OFFSET),
    tokenA: bytes32(bytes, TOKEN_A_OFFSET),
    tokenB: bytes32(bytes, TOKEN_B_OFFSET),
    poolMint: bytes32(bytes, POOL_MINT_OFFSET),
    tokenAMint: bytes32(bytes, TOKEN_A_MINT_OFFSET),
    tokenBMint: bytes32(bytes, TOKEN_B_MINT_OFFSET),
    fees: {
      tradeNum: readU64LE(bytes, FEES_OFFSET), tradeDen: readU64LE(bytes, FEES_OFFSET + 8),
      ownerNum: readU64LE(bytes, FEES_OFFSET + 16), ownerDen: readU64LE(bytes, FEES_OFFSET + 24),
    },
    curveType: bytes[CURVE_TYPE_OFFSET],
    protocolFeesA: readU64LE(bytes, PROTOCOL_FEES_A_OFFSET),
    protocolFeesB: readU64LE(bytes, PROTOCOL_FEES_B_OFFSET),
  };
}

const sameBytes = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

const SYSTEM_PROGRAM = new Uint8Array(32);

/// Pre-create classification of whatever sits at the canonical pool address
/// `account` is `{ owner: Uint8Array(32), data: Uint8Array,
/// lamports }` or null; `dexProgram` the dex program id bytes.
///   absent            — nothing there: create may proceed
///   prefunded-shell   — empty, system-owned (someone parked lamports there):
///                       create may proceed — the program tops up / allocates /
///                       assigns exactly this shape, so it must NOT read as
///                       "pool exists" (that would be a UI-level denial the
///                       program itself does not have)
///   exists            — an initialized SwapV2 pool owned by the dex program:
///                       refuse before asking for a signature
///   foreign           — anything else (dex-owned but not a readable
///                       initialized pool, a system account carrying data, or
///                       another owner): refuse and say so; the program would
///                       refuse too
export function classifyPoolAccount(account, dexProgram) {
  if (!account) return { state: "absent" };
  const owner = account.owner;
  const data = account.data ?? new Uint8Array(0);
  if (sameBytes(owner, SYSTEM_PROGRAM)) {
    return data.length === 0 ? { state: "prefunded-shell" } : { state: "foreign", reason: "a system account with data sits at this pool's address" };
  }
  if (sameBytes(owner, dexProgram)) {
    const decoded = decodeSwapV2(data);
    if (decoded && decoded.isInitialized) return { state: "exists" };
    return { state: "foreign", reason: "an account sits at this pool's address but it is not a pool" };
  }
  return { state: "foreign", reason: "an account owned by another program sits at this pool's address" };
}

/// Discovery validation: does a DECODED pool at the canonical
/// (mintA, mintB, feeBps) address actually describe that pool? Every field
/// the address commits to must match the derivation — owner + data length is
/// not proof. `expected` carries 32-byte pubkeys (Uint8Array) for
/// mintA/mintB/vaultA/vaultB/lpMint, the authority bump, feeBps, and
/// optionally the tier's fee numerators (`tierFees`). Returns {ok} or
/// {ok:false, reason} naming the FIRST mismatch (fail-closed, never a partial
/// match presented as the pair).
export function poolMatchesDerivation(decoded, expected) {
  if (!decoded) return { ok: false, reason: "not a readable pool" };
  if (!decoded.isInitialized) return { ok: false, reason: "pool is not initialized" };
  if (decoded.curveType !== 0) return { ok: false, reason: "not a constant-product pool" };
  if (!sameBytes(decoded.tokenAMint, expected.mintA)) return { ok: false, reason: "stored first mint differs" };
  if (!sameBytes(decoded.tokenBMint, expected.mintB)) return { ok: false, reason: "stored second mint differs" };
  if (!sameBytes(decoded.tokenA, expected.vaultA)) return { ok: false, reason: "stored first vault is not the canonical vault" };
  if (!sameBytes(decoded.tokenB, expected.vaultB)) return { ok: false, reason: "stored second vault is not the canonical vault" };
  if (!sameBytes(decoded.poolMint, expected.lpMint)) return { ok: false, reason: "stored LP mint is not the canonical LP mint" };
  if (decoded.bumpSeed !== expected.authorityBump) return { ok: false, reason: "stored authority bump differs" };
  // Fee tier: the on-chain bind (trade + owner numerators over 10000 == fee_bps).
  const { tradeNum, tradeDen, ownerNum, ownerDen } = decoded.fees;
  const term = (n, d) => (d === 0n ? 0n : (n * 10000n) / d);
  if (term(tradeNum, tradeDen) + term(ownerNum, ownerDen) !== BigInt(expected.feeBps)) return { ok: false, reason: "stored fees do not add up to the fee tier" };
  if (expected.tierFees) {
    const t = expected.tierFees;
    if (tradeNum !== t.tradeNum || tradeDen !== t.tradeDen || ownerNum !== t.ownerNum || ownerDen !== t.ownerDen) {
      return { ok: false, reason: "stored fees are not the tier's fees" };
    }
  }
  return { ok: true };
}

/// Fees to QUOTE with: the pool's stored split when the state decoded,
/// else the caller's tier-table fallback. The program pins the curated split
/// at creation, but pools from an older or lenient build can carry another
/// split at the same bps — a quote from the static table would then price
/// the wrong fee and hand the user a wrong minOut. The stored fees are the
/// ones the swap will actually charge.
export function quoteFeesFor(decoded, fallback) {
  if (!decoded || !decoded.fees) return fallback;
  const { tradeNum, tradeDen, ownerNum, ownerDen } = decoded.fees;
  return { tradeNum, tradeDen, ownerNum, ownerDen };
}

/// LP-owned reserve per side = vault balance - the accrued protocol-fee
/// counter, clamped to zero. Clamped (not checked/reverting) because app reads are non-atomic across accounts — the
/// vault and the swap-state account come from separate RPC reads, so a
/// swap landing between them can transiently skew the two numbers; clamp-
/// to-zero is the safe read-side behavior. Each side's subtraction is
/// independent — both arms of this are separately mutation-tested.
export function lpOwnedReserves({ vaultA, vaultB, feesA, feesB }) {
  const a = BigInt(vaultA);
  const b = BigInt(vaultB);
  const fa = BigInt(feesA);
  const fb = BigInt(feesB);
  return {
    reserveA: a > fa ? a - fa : 0n,
    reserveB: b > fb ? b - fb : 0n,
  };
}

/// LP-owned reserves for one pool, decode-failure included — the single
/// helper both chain.ts (liveReserves) and myPools.ts (readMyPoolState)
/// route through, so the fail-closed direction can't be applied on one
/// call path and missed on the other. `decoded` is whatever
/// decodeSwapV2(...) returned (null when the state account read failed or
/// didn't decode). A null decode means "pool unavailable" and MUST return
/// the same zero shape a failed vault read already returns — never the raw
/// vault balance with fees=0, which would silently reintroduce the
/// counter-included mispricing this module exists to close (visible only
/// during a transient RPC failure of the state read while the vault reads
/// succeed).
export function reservesFromVaults({ vaultA, vaultB, decoded }) {
  if (!decoded) return { reserveA: 0n, reserveB: 0n, feesAccruedA: 0n, feesAccruedB: 0n };
  const { reserveA, reserveB } = lpOwnedReserves({
    vaultA, vaultB, feesA: decoded.protocolFeesA, feesB: decoded.protocolFeesB,
  });
  return { reserveA, reserveB, feesAccruedA: decoded.protocolFeesA, feesAccruedB: decoded.protocolFeesB };
}
