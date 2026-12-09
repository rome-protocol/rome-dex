-- The DEX indexer's tables. The columns of `actions` and `indexed_through` are the ones Civitas reads
-- (the Civitas rome_dex reader); a change here is a change to that reader.
--
-- actions: one row per DEX instruction, written once its transaction is finalized.
--   lane   solana | evm            kind    swap | add_liquidity | remove_liquidity | create_pool
--   trader Solana lane: the wallet that owns the tokens (base58). EVM lane: the EVM sender (0x, lower case).
--   token_a / amount_a / token_b / amount_b: mints and raw base-unit amounts that moved. Swap: a is what went in, b what came out.
--          Add and create_pool: both deposited. Remove: both withdrawn. Null on a failed row.
--   lp_amount: pool tokens minted (add, create_pool) or burned (remove).
--   rubicon_tx_hash: the EVM transaction hash, EVM lane only.
--   status success | failed
CREATE TABLE actions (
  solana_signature TEXT NOT NULL,
  ix_index INT NOT NULL,
  slot BIGINT NOT NULL,
  block_time BIGINT NOT NULL,
  pool TEXT NOT NULL,
  lane TEXT NOT NULL,
  kind TEXT NOT NULL,
  trader TEXT NOT NULL,
  token_a TEXT,
  amount_a NUMERIC,
  token_b TEXT,
  amount_b NUMERIC,
  lp_amount NUMERIC,
  rubicon_tx_hash TEXT,
  status TEXT NOT NULL,
  PRIMARY KEY (solana_signature, ix_index)
);
CREATE INDEX actions_by_slot ON actions (slot, solana_signature, ix_index);

-- indexed_through: one row. Every action at or below this slot is already written. The indexer reads each pool
-- separately, so it is the lowest slot any pool is complete through. block_time is that slot's time (for the lag).
CREATE TABLE indexed_through (
  slot BIGINT NOT NULL,
  block_time BIGINT
);
INSERT INTO indexed_through (slot, block_time) VALUES (0, NULL);

-- The indexer's own bookkeeping: how far each pool has been read.
CREATE TABLE pool_progress (
  pool TEXT PRIMARY KEY,
  last_signature TEXT,
  complete_through BIGINT NOT NULL DEFAULT 0,
  complete_time BIGINT
);
