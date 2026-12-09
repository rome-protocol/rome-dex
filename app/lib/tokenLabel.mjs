// tokenLabel.mjs: how a token that is not verified is named on screen. A token is verified when the Rome registry or Jupiter's verified list names it
// (the token service's `verified`, served by /api/pools and /api/token while the open-pools switch is on). A token whose symbol is a configured token's
// symbol but whose mint is not that token's is a look-alike. Facts only: the labels say what the token is, never what to do.
import { shortMint } from "./tokenMeta.mjs";

export const UNVERIFIED = "Unverified";
export const LOOKALIKE = "Look-alike";

/** The tag a token carries: "Look-alike", "Unverified", or null (verified, or the answer does not say). `verified: false` must be said outright. */
export function tokenTag(facts) {
  if (!facts) return null;
  if (facts.lookalikeOf) return LOOKALIKE;
  return facts.verified === false ? UNVERIFIED : null;
}

/** A look-alike's symbol with its short address, "USDC (CLZW…kvVH)", added once (the pools list already adds it); any other token keeps its symbol. */
export function labelSymbol(symbol, mint, lookalikeOf) {
  if (!lookalikeOf) return symbol;
  const suffix = `(${shortMint(mint)})`;
  return symbol.endsWith(suffix) ? symbol : `${symbol} ${suffix}`;
}

/** The review of a swap needs the "Swap anyway" button when either token has a tag. */
export const needsSwapAnyway = (tokens) => tokens.some((t) => tokenTag(t) !== null);

/**
 * The facts the review shows for a tagged token: its tag, its full address and short lines.
 * @param {{ symbol: string, mint: string, verified?: boolean, lookalikeOf?: string | null }} token
 * @param {{ priced: boolean, listedSymbol?: string }} ctx `priced`: the token has a USD price; `listedSymbol`: the configured token a look-alike copies.
 */
export function reviewFacts(token, ctx) {
  const lines = [];
  if (token.lookalikeOf && ctx.listedSymbol) lines.push(`Same symbol as listed ${ctx.listedSymbol}. Different token.`);
  if (!ctx.priced) lines.push("No USD price");
  return { symbol: token.symbol, tag: tokenTag(token), address: token.mint, lines };
}

/**
 * Which tokens of a swap get a facts block in the review: [in, out] as booleans. A tagged token always does. Every pool shown only under "Show all" (`unlisted`)
 * gets the review with the facts, even when both tokens are verified: its tokens that no configuration names get a block, or both tokens when the config names both.
 * @param {[any, any]} tokens the facts of the token paid and the token received (undefined when the answer does not say)
 * @param {boolean} unlisted the pool is not listed
 */
export function reviewTokenBlocks(tokens, unlisted) {
  const [a, b] = tokens;
  const own = (t) => Boolean(t) && (tokenTag(t) !== null || (unlisted && t.configured !== true));
  let r = [own(a), own(b)];
  if (unlisted && !r[0] && !r[1]) r = [Boolean(a), Boolean(b)];
  return r;
}

const nameList = (names) => (names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

/**
 * The chips a pool row carries: ONE per kind, however many tokens carry it, each with a tooltip that names the token(s). Look-alike is its own chip (a look-alike
 * is not also called Unverified). A pool with no tagged token has none.
 * @param {any} tokenA the facts of token A (undefined when the answer does not say)
 * @param {any} tokenB
 * @returns {{ tag: string, tip: string, look: boolean }[]}
 */
export function poolTags(tokenA, tokenB) {
  const out = [];
  for (const [tag, look, one, many] of [[LOOKALIKE, true, "is a look-alike", "are look-alikes"], [UNVERIFIED, false, "is unverified", "are unverified"]]) {
    const names = [tokenA, tokenB].filter((t) => t && tokenTag(t) === tag).map((t) => t.symbol);
    if (names.length > 0) out.push({ tag, tip: `${nameList(names)} ${names.length === 1 ? one : many}`, look });
  }
  return out;
}

/** The facts line of the review of an add on a pool anyone created ({ unlisted, and the two tokens' facts }, as openPoolPage.addReviewOf makes it): "Not listed. 89uo…MBLD is unverified." Facts only. */
export function liquidityReviewText(review) {
  const parts = [];
  if (review.listingUnknown) parts.push("Couldn't check the listing."); // the book did not answer: neither listed nor unlisted is claimed
  else if (review.unlisted) parts.push("Not listed.");
  for (const t of poolTags(review.tokenA, review.tokenB)) parts.push(`${t.tip}.`);
  return parts.join(" ");
}
