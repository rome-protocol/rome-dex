// addReview.mjs: the lines of the review before an Add on a pool that is not listed or has a tagged token ("Add anyway"). It is the same for every such add, the pool's
// creator's included. Facts only: both mint addresses, the specific warning, the pool price, the deposit and the LP received. Remove never asks.
import { shortMint } from "./tokenMeta.mjs";
import { liquidityReviewText } from "./tokenLabel.mjs";

/**
 * @param {{ symA: string, symB: string, mintA: string, mintB: string, perA: string | null, deposit: { a: string, b: string }, lp: string, review: object }} a
 *   perA: the pool price as B per 1 A, already formatted (null: nothing in the pool yet)
 */
export function addReviewFacts({ symA, symB, mintA, mintB, perA, deposit, lp, review }) {
  return {
    mints: [{ symbol: symA, mint: mintA, short: shortMint(mintA) }, { symbol: symB, mint: mintB, short: shortMint(mintB) }],
    warning: liquidityReviewText(review),
    price: perA == null ? null : `Pool price 1 ${symA} = ${perA} ${symB}`,
    deposit: `Add ${deposit.a} ${symA} + ${deposit.b} ${symB}`,
    lp: `LP received ${lp}`,
  };
}
