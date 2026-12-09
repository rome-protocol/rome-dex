// Rome's Chainlink-compatible Oracle Gateway feeds, read with eth_call on the chain's EVM RPC. The one place this read
// lives: lib/oracle.ts (the app) and indexer/ (the DEX indexer) both use it.
// Chainlink AggregatorV3: latestRoundData() 0xfeaf968c -> 5 uint256 words (roundId, answer, startedAt, updatedAt,
// answeredInRound); decimals() 0x313ce567. Feed addresses come from the chain's oracle.feeds ("SOL/USD", ...).

const SEL_LATEST_ROUND_DATA = "0xfeaf968c";
const SEL_DECIMALS = "0x313ce567";

// Rome's oracle keeper refreshes the Pyth PDA about every 306 s (180 s interval + tick), so the window must clear one full cycle;
// the on-chain adapters allow 3600 s.
export const STALE_AFTER_SECONDS = 900;

/** A price last updated at `updatedAt` (unix s) is stale after STALE_AFTER_SECONDS; never updated (0) is stale. */
export function isStale(updatedAt, nowSec) {
  return updatedAt > 0 ? nowSec - updatedAt > STALE_AFTER_SECONDS : true;
}

export const SYMBOL_TO_PAIR = {
  SOL: "SOL/USD", WSOL: "SOL/USD",
  USDC: "USDC/USD", WUSDC: "USDC/USD",
  ETH: "ETH/USD", WETH: "ETH/USD",
};

/**
 * A token symbol or an "X/USD" pair to its feed address, or null.
 * @param {string | null | undefined} symbol
 * @param {Record<string, string>} feeds
 * @returns {string | null}
 */
export function feedFor(symbol, feeds) {
  if (!symbol) return null;
  const s = String(symbol).trim();
  if (feeds[s]) return feeds[s];
  // A symbol with no entry in SYMBOL_TO_PAIR still has a feed when the chain lists "<SYM>/USD" (a later gateway feed is config only).
  return feeds[SYMBOL_TO_PAIR[s.toUpperCase()] ?? `${s.toUpperCase()}/USD`] ?? null;
}

/** The feed's adapter refused to answer (StalePriceFeed, no round yet): a state of the feed, not a failed read, so a caller may carry on without its price. */
export class FeedDownError extends Error {}

async function ethCall(to, data, rpc) {
  const res = await fetch(rpc, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to, data }, "latest"] }),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000), // a hung EVM RPC must not hold a caller (the indexer is one loop) for undici's default
  });
  const j = await res.json();
  if (j.error) {
    const why = `eth_call ${to}: ${JSON.stringify(j.error).slice(0, 200)}`;
    throw j.error.code === 3 || /execution reverted/i.test(String(j.error.message)) ? new FeedDownError(why) : new Error(why);
  }
  return j.result;
}

function toSignedBigInt(word) {
  let v = BigInt("0x" + word);
  const MAX = 1n << 255n;
  if (v >= MAX) v -= 1n << 256n;
  return v;
}

/**
 * Reads a live price for a feed pair or token symbol. Null when no feed maps to the symbol; throws FeedDownError when the adapter reverts and another Error when the feed cannot be read.
 * @param {string} symbolOrPair
 * @param {string} rpc the chain's EVM RPC
 * @param {Record<string, string>} feeds
 * @returns {Promise<{ price: number, decimals: number, updatedAt: number, stale: boolean, answer: string, address: string, source: "gateway" } | null>}
 */
export async function fetchGatewayPrice(symbolOrPair, rpc, feeds) {
  const address = feedFor(symbolOrPair, feeds);
  if (!address) return null;

  const [roundHex, decHex] = await Promise.all([
    ethCall(address, SEL_LATEST_ROUND_DATA, rpc),
    ethCall(address, SEL_DECIMALS, rpc),
  ]);

  const body = roundHex.slice(2);
  const word = (i) => body.slice(i * 64, i * 64 + 64);
  const answer = toSignedBigInt(word(1));
  const updatedAt = Number(BigInt("0x" + word(3)));
  const decimals = Number(BigInt(decHex));

  const price = Number(answer) / 10 ** decimals;
  const nowSec = Math.floor(Date.now() / 1000);
  const stale = isStale(updatedAt, nowSec);

  return { price, decimals, updatedAt, stale, answer: answer.toString(), address, source: "gateway" };
}
