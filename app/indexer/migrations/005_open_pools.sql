-- Open pools: the pools anyone creates on a dex program, found by the indexer (indexer/openPools.mjs, behind the open-pools switch).
-- A pool belongs to a Solana cluster and a dex program; what a chain makes of it (tokens, listing) belongs to one chain.
--   open_pools    one row per pool state account seen, checked once against the canonical derivation (lib/swapState.mjs poolMatchesDerivation)
--     ok = false: the account failed the check, `why` says how, and mint_a, mint_b, fee_bps, creator stay NULL: an unverified derivation is never stored
--     routable: both mints and the pool's token program are classic SPL (the only kind the swap builders handle)
--     creator: the owner of the destination LP account [cp_dest, pool]; NULL when that account could not be read
--   open_tokens   one row per (chain, mint): what the token service resolved (filled by a later slice)
--   open_listing  one row per (chain, pool): TVL and whether the default view lists it (filled by a later slice); hidden = operator takedown
-- Civitas does not read these tables, so there are no grants.
CREATE TABLE open_pools (
  cluster TEXT NOT NULL,
  address TEXT NOT NULL,
  program TEXT NOT NULL,
  mint_a TEXT,
  mint_b TEXT,
  fee_bps INTEGER,
  creator TEXT,
  first_seen_slot BIGINT NOT NULL,
  ok BOOLEAN NOT NULL,
  routable BOOLEAN NOT NULL DEFAULT FALSE,
  why TEXT,
  PRIMARY KEY (cluster, address),
  CHECK (
    (ok AND mint_a IS NOT NULL AND mint_b IS NOT NULL AND fee_bps IS NOT NULL)
    OR (NOT ok AND mint_a IS NULL AND mint_b IS NULL AND fee_bps IS NULL AND creator IS NULL AND NOT routable)
  )
);
-- the indexer's restart read, and the site's lookups of a chain's pools
CREATE INDEX open_pools_program ON open_pools (cluster, program);
-- a pool of a token pair, and "Pools you created"
CREATE INDEX open_pools_pair ON open_pools (cluster, program, mint_a, mint_b) WHERE ok;
CREATE INDEX open_pools_creator ON open_pools (creator) WHERE ok AND creator IS NOT NULL;

CREATE TABLE open_tokens (
  chain_id TEXT NOT NULL,
  mint TEXT NOT NULL,
  decimals SMALLINT,
  token_program TEXT,
  symbol TEXT,
  name TEXT,
  source TEXT NOT NULL,
  lookalike_of TEXT,
  checked_at BIGINT NOT NULL,
  PRIMARY KEY (chain_id, mint)
);
CREATE INDEX open_tokens_symbol ON open_tokens (chain_id, lower(symbol));

CREATE TABLE open_listing (
  chain_id TEXT NOT NULL,
  address TEXT NOT NULL,
  tvl_usd NUMERIC,
  listed BOOLEAN NOT NULL DEFAULT FALSE,
  hidden BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (chain_id, address)
);
-- the default list (listed, by TVL) and "Show all" (everything not hidden, by TVL)
CREATE INDEX open_listing_listed ON open_listing (chain_id, tvl_usd DESC NULLS LAST) WHERE listed AND NOT hidden;
CREATE INDEX open_listing_all ON open_listing (chain_id, tvl_usd DESC NULLS LAST) WHERE NOT hidden;
