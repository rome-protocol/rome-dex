// pythPrice.mjs: the indexer's read of a Pyth push-oracle account (the same PriceUpdateV2 account the site's /api/price reads), through the
// indexer's own routed RPC (rpc.mjs). The account is the PDA of the chain's configured shard (chains.yaml oracle.pythShard).
import { PYTH_FEED_IDS, PYTH_RECEIVER_PROGRAM, pythFeedAccount, pythPriceFromAccount } from "../lib/pyth.mjs";

/**
 * @param {(ctx: { solanaRpc: string }) => { accountsInfo(keys: string[]): Promise<{ accounts: ({ data: Buffer, owner: string } | null)[] }> }} rpcFor the indexer's RPC for a chain's Solana endpoint
 * @returns {(pair: string, ctx: { solanaRpc: string, pythShard: number }, nowSec: number) => Promise<object | null>}
 *   the pair's price in the app's PriceResult shape (stale flagged by PYTH_STALE_AFTER_SECONDS), or null when the account is absent, not the receiver's, or not this feed's; a failed read throws
 */
export function createPythReader(rpcFor) {
  return async function readPyth(pair, ctx, nowSec) {
    const feedId = PYTH_FEED_IDS[pair];
    const { accounts } = await rpcFor(ctx).accountsInfo([pythFeedAccount(feedId, ctx.pythShard).toBase58()]);
    const account = accounts[0];
    if (!account || account.owner !== PYTH_RECEIVER_PROGRAM.toBase58()) return null;
    return pythPriceFromAccount(account.data, feedId, ctx.pythShard, nowSec);
  };
}
