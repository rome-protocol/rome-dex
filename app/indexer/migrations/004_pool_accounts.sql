-- pool_accounts: the raw pool accounts of the site (read once and shared). The indexer reads every pool account of the
-- served chains from Helius about every 3 s (indexer/poolAccounts.mjs) and writes them here; every site copy reads them from
-- here and never from the chain (lib/server/poolDb.mjs).
--   address   the account address (swap state, vault, LP mint, CLMM pool, farm)
--   data      the raw account bytes; NULL = the account does not exist
--   slot      the getMultipleAccounts context slot of the read
--   read_at   unix milliseconds when the read landed; the site refuses data more than 10 s old
-- Civitas does not read this table, so there are no grants.
CREATE TABLE pool_accounts (address TEXT PRIMARY KEY, data BYTEA, slot BIGINT NOT NULL, read_at BIGINT NOT NULL);
