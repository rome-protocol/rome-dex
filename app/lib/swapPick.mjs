// Choosing a token on the swap card, Limit and DCA. A market is a pair of tokens with pools; the token pills do not make up new
// markets, they move between the existing ones. Both pills list every token of the chain; choosing one sets the market (and which side is
// paid) so the two pills always name a market that exists: the token on the other side stays when a pool joins the two, otherwise the
// market becomes the first one that has the picked token. Choosing the token that is on the other side swaps the two sides.
// Pairs here are plain: { pairId, mintA, mintB, symbolA, symbolB, decimalsA, decimalsB } with the mints as base58 strings.

/** Every token of the chain's pairs, in the order the pairs are listed (each once). */
export function allTokens(pairs) {
  const out = [];
  const seen = new Set();
  for (const p of pairs) {
    for (const t of [{ mint: p.mintA, symbol: p.symbolA, decimals: p.decimalsA }, { mint: p.mintB, symbol: p.symbolB, decimals: p.decimalsB }]) {
      if (!seen.has(t.mint)) { seen.add(t.mint); out.push(t); }
    }
  }
  return out;
}

/**
 * The market and direction after choosing `pickedMint` on one side while `otherMint` stays on the other.
 * side "in": the picked token is the one paid; side "out": the picked token is the one received.
 * Returns { pairId, dir } (dir "AtoB" pays the pair's first token). When no pool joins the two, the first market that has the picked
 * token is used and the other side becomes that market's other token (`moved: true`); null only when no pair has the picked token.
 */
export function marketAfterPick(pairs, { side, pickedMint, otherMint }) {
  const joined = pairs.find((p) => (p.mintA === pickedMint && p.mintB === otherMint) || (p.mintB === pickedMint && p.mintA === otherMint));
  const pair = joined ?? pairs.find((p) => p.mintA === pickedMint || p.mintB === pickedMint);
  if (!pair) return null;
  const partner = pair.mintA === pickedMint ? pair.mintB : pair.mintA;
  const paid = side === "in" ? pickedMint : partner;
  return { pairId: pair.pairId, dir: pair.mintA === paid ? "AtoB" : "BtoA", ...(joined ? {} : { moved: true }) };
}

/** The token paid / received by a market and direction. */
function sideMint(pair, dir, side) {
  if (!pair) return "";
  return (dir === "AtoB") === (side === "in") ? pair.mintA : pair.mintB;
}

/**
 * Does the side the person typed in keep the same token when the market changes from `prev` to `next` ({ pairId, dir })?
 * Then the typed amount stays and is quoted again; otherwise it is cleared. `typed` is "in" (exact-in) or "out" (exact-out).
 */
export function typedTokenKept(pairs, prev, next, typed) {
  const a = sideMint(pairs.find((p) => p.pairId === prev.pairId), prev.dir, typed);
  const b = sideMint(pairs.find((p) => p.pairId === next.pairId), next.dir, typed);
  return a !== "" && a === b;
}
