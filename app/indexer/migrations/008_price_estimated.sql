-- price_estimated: true on a row indexed while a price feed was down (the oracle adapter reverts StalePriceFeed, has no round, or returns no price). Its usd_value is then the
-- pool's own rate against the other token's oracle price, or null when neither token had a price, and tvl_usd_after is null. Real feed prices are never overwritten.
-- Civitas ignores columns it does not know. The two other tables of action rows get the column too, so their shape stays the same as `actions`.
ALTER TABLE actions ADD COLUMN price_estimated BOOLEAN DEFAULT false;
ALTER TABLE pool_actions ADD COLUMN price_estimated BOOLEAN DEFAULT false;
ALTER TABLE unresolved_actions ADD COLUMN price_estimated BOOLEAN DEFAULT false;
