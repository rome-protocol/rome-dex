-- unresolved_actions: a DEX action whose EVM sender the indexer could not determine (skip it, log it,
-- alert; the pool never stops for it). Same columns and primary key as `actions`, with trader nullable (it is null), plus:
--   reason       unknown_hash            the chain's EVM RPC still did not know the transaction hash 10 minutes after its block time, or
--                                        answered with something that cannot be taken (another hash, a zero from, or a wallet other
--                                        than the Ed25519 signer of the holder hash)
--                unrecoverable_signature the signed transaction in the instruction has a signature that cannot be recovered
--                unreadable_instruction  the Rome EVM instruction of a successful transaction is none of the layouts the decoder knows
--   first_seen   unix seconds when the indexer wrote it
-- Civitas reads `actions` only: an unresolved action earns no point, and its login is not granted on this table. The site's
-- analytics read `actions` only too, so an unresolved action is missing from volume. indexed_through moves past it like any action.
CREATE TABLE unresolved_actions (LIKE actions INCLUDING ALL);
ALTER TABLE unresolved_actions ALTER COLUMN trader DROP NOT NULL;
ALTER TABLE unresolved_actions ADD COLUMN reason TEXT NOT NULL;
ALTER TABLE unresolved_actions ADD COLUMN first_seen BIGINT NOT NULL;
