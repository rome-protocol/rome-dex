// lpHolding.mjs: the LP a wallet can withdraw from a simple pool, in ONE rule for Remove, Positions and the EVM precheck.
// It is the wallet's LP ATA plus the pool's creation account [cp_dest, pool] when that token account is owned by the wallet (CreatePool mints the creator's seed LP there).
// The ATA's address is derived from (owner, mint), so it needs no field check; the creation account is counted only when it is a classic token account of the pool's LP mint
// whose token-account owner is this wallet. A withdraw takes from the ATA first, then the creation account, each as its own instruction.
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { seedLpAddress, TOKEN_PROGRAM } from "./poolPda.mjs";

/** mint, owner and amount of a classic token account (as { owner: programId, data }); null when it is not one. */
export function parseTokenAccount(info) {
  if (!info || info.owner !== TOKEN_PROGRAM || !info.data || info.data.length < 72) return null;
  const d = Buffer.from(info.data.buffer ?? info.data, info.data.byteOffset ?? 0, info.data.byteLength ?? info.data.length);
  return { mint: new PublicKey(d.subarray(0, 32)).toBase58(), owner: new PublicKey(d.subarray(32, 64)).toBase58(), amount: d.readBigUInt64LE(64) };
}

const ataAddress = (owner, mint) => getAssociatedTokenAddressSync(new PublicKey(mint), new PublicKey(owner), true).toBase58();

/**
 * The rule over a list of the wallet's LP token accounts ({ address, mint?, owner?, amount }).
 * @returns {{ ata: bigint, seed: bigint, total: bigint, ataAddress: string, seedAddress: string }}
 */
export function lpFromAccounts({ owner, poolMint, program, pool, accounts }) {
  const ata = ataAddress(owner, poolMint), seed = seedLpAddress(program, pool);
  let a = 0n, s = 0n;
  for (const x of accounts) {
    if (x.address === ata) a += x.amount;
    else if (x.address === seed && x.mint === poolMint && x.owner === owner) s += x.amount;
  }
  return { ata: a, seed: s, total: a + s, ataAddress: ata, seedAddress: seed };
}

/**
 * The holding from ONE read of both accounts (getMultipleAccounts [ata, creation account], one snapshot). Each is the account as read (owner = program, data),
 * null when it does not exist (a missing ATA is 0), undefined when the read failed. A failed read, or an ATA that is not a classic token account, is an unread balance (null),
 * never a smaller one.
 */
export function lpHolding({ owner, poolMint, program, pool, ataInfo, seedInfo }) {
  if (ataInfo === undefined || seedInfo === undefined) return null;
  const ataParsed = ataInfo === null ? { amount: 0n } : parseTokenAccount(ataInfo);
  if (!ataParsed) return null;
  const parsed = parseTokenAccount(seedInfo);
  const accounts = [{ address: ataAddress(owner, poolMint), amount: ataParsed.amount }];
  if (parsed) accounts.push({ address: seedLpAddress(program, pool), ...parsed });
  return lpFromAccounts({ owner, poolMint, program, pool, accounts });
}

/** Which side a withdrawal of `n` LP pays 0 of ("A" | "B"), or null when it pays both. The program refuses a withdraw that pays 0 of a side that has reserve (ZeroTradingTokens). */
function zeroSide(n, { rA, rB, lpS }) {
  if (rA > 0n && (n * rA) / lpS === 0n) return "A";
  if (rB > 0n && (n * rB) / lpS === 0n) return "B";
  return null;
}
/** The least LP that pays something of every side that has reserve. */
function leastPaying({ rA, rB, lpS }) {
  const up = (r) => (r > 0n ? (lpS + r - 1n) / r : 1n);
  const a = up(rA), b = up(rB);
  return a > b ? a : b;
}

/**
 * The holding as it can be withdrawn: an account whose WHOLE balance pays 0 of a side (the program refuses it: ZeroTradingTokens) is left out, because no part of it can be sent
 * (1 raw LP dropped into the creator's ATA, or left in the creation account, is stuck for good). `stuck` is what was left out and `stuckSide` the side it pays 0 of.
 * Without `reserves` (or with no supply) no payout check is made and nothing is left out.
 * @returns {{ ata: bigint, seed: bigint, total: bigint, ataAddress: string, seedAddress: string, stuck: bigint, stuckSide: "A" | "B" | null }}
 */
export function withdrawable({ holding, reserves }) {
  const check = reserves && reserves.lpS > 0n ? reserves : null;
  let { ata, seed } = holding, stuck = 0n, stuckSide = null;
  if (check) {
    const za = ata > 0n ? zeroSide(ata, check) : null;
    const zs = seed > 0n ? zeroSide(seed, check) : null;
    if (za) { stuck += ata; stuckSide = za; ata = 0n; }
    if (zs) { stuck += seed; stuckSide = stuckSide ?? zs; seed = 0n; }
  }
  return { ...holding, ata, seed, total: ata + seed, stuck, stuckSide };
}

/**
 * Plans the withdrawal of `lp` over the holding: the ATA first, then the creation account, and never a slice that pays 0 of a side. `reserves` = { rA, rB, lpS } as withdrawalFor
 * takes them (lpS is the supply the program divides by: minted + 1000); a slice pays floor(LP x reserve / lpS) of each side, the program's own rule. An account whose whole balance
 * pays 0 of a side is left out (see withdrawable), so `lp` may be at most the withdrawable amount. When the ATA-first split would leave a slice that pays 0, one account that covers
 * the whole amount takes it in ONE slice; failing that the slice is folded into the other account. `minA` / `minB` are for the whole `lp`; each slice gets its own LP share of them
 * (rounded down) and the rounding remainder goes to the LARGEST slice, as far as its own payout allows, so together they are exactly the total minimum and no slice's minimum is above its own payout.
 * Without `reserves` no payout check is made.
 * @returns {{ ok: true, slices: { source: string, lp: bigint, minA: bigint, minB: bigint }[] } | { ok: false, side: "A" | "B" }}  not ok: the amount cannot be sent without a slice that pays 0 of `side`
 */
export function planWithdrawal({ lp, holding, minA, minB, reserves }) {
  if (lp <= 0n) throw new Error("nothing to withdraw");
  if (lp > holding.total) throw new Error("more than the LP held");
  const check = reserves && reserves.lpS > 0n ? reserves : null;
  const w = withdrawable({ holding, reserves: check });
  if (lp > w.total) return { ok: false, side: w.stuckSide ?? "A" }; // more than what can be withdrawn: the rest is dust that pays 0
  const lo = lp > w.seed ? lp - w.seed : 0n; // the least the ATA must give
  const hi = lp < w.ata ? lp : w.ata; // the most it can give
  let x = hi; // ATA first
  if (check) {
    const t = leastPaying(check);
    const ok = (v) => v >= lo && v <= hi && (v === 0n || v >= t) && (lp - v === 0n || lp - v >= t);
    // ATA first; else one account that covers the whole amount (all from the creation account, or all from the ATA); else fold into a slice of the least paying size
    const pick = [hi, 0n, lp, lp - t, lo, t].find((v) => v >= lo && v <= hi && ok(v));
    if (pick === undefined) {
      const bad = [hi, lp - hi].filter((n) => n > 0n).map((n) => zeroSide(n, check)).find((z) => z !== null);
      return { ok: false, side: bad ?? "A" };
    }
    x = pick;
  }
  const parts = [[w.ataAddress, x], [w.seedAddress, lp - x]].filter(([, n]) => n > 0n);
  const slices = parts.map(([source, n]) => ({ source, lp: n, minA: (minA * n) / lp, minB: (minB * n) / lp }));
  // The rounding remainder of the minimums goes to the LARGEST slice first, as far as that slice's own payout allows (a minimum above its payout is refused: ExceededSlippage); any rest goes to the next.
  const bySize = slices.map((_, i) => i).sort((p, q) => (slices[p].lp < slices[q].lp ? 1 : slices[p].lp > slices[q].lp ? -1 : p - q));
  const spread = (key, total, reserve) => {
    let rest = total - slices.reduce((n, sl) => n + sl[key], 0n);
    for (const i of bySize) {
      const room = check ? ((slices[i].lp * reserve) / check.lpS) - slices[i][key] : rest;
      const give = room < rest ? (room > 0n ? room : 0n) : rest;
      slices[i][key] += give; rest -= give;
    }
    if (rest > 0n) slices[bySize[0]][key] += rest; // the minimum is above what the slices can pay: the total stays exact and the check before sending refuses it
  };
  spread("minA", minA, check?.rA ?? 0n);
  spread("minB", minB, check?.rB ?? 0n);
  return { ok: true, slices };
}

/** planWithdrawal's slices; an amount that cannot be sent without a slice that pays 0 of a side throws (error.dust = "A" | "B"). */
export function splitWithdrawal(args) {
  const p = planWithdrawal(args);
  if (!p.ok) throw Object.assign(new Error(`too little LP: a withdrawal of it pays 0 of token ${p.side}`), { dust: p.side });
  return p.slices;
}
