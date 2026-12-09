-- Columns for the site's analytics (Civitas ignores columns it does not know).
--   usd_value        the action's USD value at index time, from Rome's oracle feeds (USDC at 1). A swap: the amount that went in.
--                    Liquidity and pool creation: both sides added up. Null on a failed row or when a token has no price feed.
--   reserve_*_after  the pool vault balances after the transaction.
--   tvl_usd_after    those two balances in USD at index time, for the daily TVL.
ALTER TABLE actions ADD COLUMN usd_value NUMERIC;
ALTER TABLE actions ADD COLUMN reserve_a_after NUMERIC;
ALTER TABLE actions ADD COLUMN reserve_b_after NUMERIC;
ALTER TABLE actions ADD COLUMN tvl_usd_after NUMERIC;
CREATE INDEX actions_by_pool_time ON actions (pool, block_time);
