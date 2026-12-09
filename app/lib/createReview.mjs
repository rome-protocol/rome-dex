// createReview.mjs: the review before a simple pool is created (both lanes), and the line after it. The first deposit sets the pool's price, so the review shows the pair, the
// fee tier, the initial price, the seed amounts and the creation fee, and warns when the price is far from the oracle's. It never blocks a create.
import { fmtPrice, offMarketPct } from "./startPrice.mjs";
import { fmtShort } from "./amounts.mjs";

/** A price this far (percent) from the oracle's gets the warning. */
export const PRICE_WARN_PCT = 5;
/** The line after a successful create (the indexer lists a new pool within about a minute). */
export const CREATED_TEXT = "Pool live. Shows in Pools in about a minute.";
/** The pool's own page, reachable the moment it is created (the page reads a pool that is not indexed yet on chain). */
export const createdPoolHref = (pool) => `/pools/${pool}`;

const sol = (lamports) => {
  const whole = lamports / 1_000_000_000n, frac = lamports % 1_000_000_000n;
  return `${whole}${frac === 0n ? "" : `.${frac.toString().padStart(9, "0").replace(/0+$/, "")}`} SOL`;
};
const num = (t) => { const v = Number(String(t ?? "").replace(/[,\s]/g, "")); return Number.isFinite(v) && v > 0 ? v : null; };
const pct = (p) => `${Math.abs(p) >= 10 ? Math.abs(p).toFixed(0) : Math.abs(p).toFixed(1)}%`;

/**
 * @param {{ symA: string, symB: string, tier: string, seedA: string, seedB: string, feeLamports: bigint | null, market: number | null }} a
 *   seedA / seedB: what was typed; market: B per A at the oracle (null unless both tokens have an oracle price)
 */
export function createReview({ symA, symB, tier, seedA, seedB, feeLamports, market }) {
  const a = num(seedA), b = num(seedB);
  const opening = a && b ? b / a : null;
  const price = opening ? `1 ${symA} = ${fmtPrice(opening)} ${symB}` : null;
  const off = opening && market ? offMarketPct(opening, market) : null;
  const warning = off != null && Math.abs(off) > PRICE_WARN_PCT
    ? `Your price ${price} · oracle ${fmtPrice(market)} ${symB} · ${pct(off)} ${off > 0 ? "above" : "below"}`
    : null;
  return {
    pair: `${symA} / ${symB}`, tier, price,
    seeds: [`${seedA} ${symA}`, `${seedB} ${symB}`],
    fee: feeLamports == null ? null : sol(feeLamports),
    warning,
  };
}

/** The line after a successful concentrated create: the pool is live and takes liquidity at once; the indexer lists it within about a minute. */
export const CREATED_CLMM_TEXT = "Pool live. Add liquidity next. It shows in Pools in about a minute.";
/** The new concentrated pool's own page: the range screen with the pool preselected (it reads a pool that is not indexed yet from the chain). */
export const createdClmmHref = (pool) => `/clmm?pool=${pool}`;

const sol4 = (lamports) => fmtShort(lamports, 9, 4, "up");

/** The accounts a concentrated create pays rent for, as one phrase: "the pool, 2 vaults and 3 price-range accounts (0.0295 SOL each)". Only what will be created. */
export function clmmRentWhat(est) {
  const parts = ["the pool"];
  if (est.vaults > 0) parts.push(`${est.vaults} vault${est.vaults === 1 ? "" : "s"}`);
  if (est.tickArrays > 0) parts.push(`${est.tickArrays} price-range account${est.tickArrays === 1 ? "" : "s"} (${sol4(est.tickArray)} SOL${est.tickArrays === 1 ? "" : " each"})`);
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** The network fee of a Solana-lane create and what the wallet keeps, as its own small line (an EVM create pays gas, shown after its check). */
export const clmmNetworkFeeText = (est) => `Network fees up to about ${fmtShort(est.fees, 9, 5, "up")} SOL; your wallet keeps ${fmtShort(est.keep, 9, 5, "up")} SOL`;

/** The refusal before the first signature when plain SOL cannot cover a Solana-lane concentrated create: the same figures and accounts as the form and the review (rent + network fee bound + what the wallet keeps = what the check compares). */
export const clmmShortSolText = (have, est) =>
  `Not enough SOL: you have ${fmtShort(have, 9, 4, "down")} SOL, creating this pool needs about ${sol4(est.rent)} SOL of rent for ${clmmRentWhat(est)}, plus network fees up to about ${fmtShort(est.fees, 9, 5, "up")} SOL; your wallet keeps ${fmtShort(est.keep, 9, 5, "up")} SOL.`;

/** The two lines of the card that offers to make a pool's missing price-range account (Solana lane): the rent with what the wallet has (`have` null: not read), and the fees line. */
export const clmmPrepareText = (est, have) => ({
  rent: `Needs about ${sol4(est.rent)} SOL of rent for the price-range account${have != null ? `; you have ${fmtShort(have, 9, 4, "down")} SOL` : ""}.`,
  network: clmmNetworkFeeText(est),
});

/**
 * The review before a concentrated pool is created. The pool is created empty: its opening price is the one thing set, and the cost is the rent of its accounts (no creation fee).
 * @param {{ sym0: string, sym1: string, tier: string, price: number, estimate: ReturnType<typeof import("./createCheck.mjs").clmmRentEstimate> | null, lane: "evm" | "solana" | null, market: number | null }} a
 *   price: token 1 per token 0 as typed; market: the same at the oracle (null unless both tokens have an oracle price); estimate: null until the chain's rent is read
 */
export function clmmCreateReview({ sym0, sym1, tier, price, estimate, lane, market }) {
  const opening = Number.isFinite(price) && price > 0 ? price : null;
  const line = opening ? `1 ${sym0} = ${fmtPrice(opening)} ${sym1}` : null;
  const off = opening && market ? offMarketPct(opening, market) : null;
  return {
    pair: `${sym0} / ${sym1}`, tier, price: line,
    rent: estimate ? `About ${sol4(estimate.rent)} SOL of rent for ${clmmRentWhat(estimate)}` : "Reading rent…",
    network: estimate && lane === "solana" ? clmmNetworkFeeText(estimate) : null,
    fee: "No creation fee",
    warning: off != null && Math.abs(off) > PRICE_WARN_PCT ? `Your price ${line} · oracle ${fmtPrice(market)} ${sym1} · ${pct(off)} ${off > 0 ? "above" : "below"}` : null,
  };
}
