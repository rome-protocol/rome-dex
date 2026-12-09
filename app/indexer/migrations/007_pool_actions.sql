-- pool_actions: the DEX actions of the pools the `actions` table does not hold, for the site's analytics (switch analytics-pools): the concentrated pools (the chains file's
-- and the listed open ones) and the listed open simple pools. Same columns and primary key as `actions` (see 001 and 002). Civitas reads `actions` only and never this table,
-- so nothing here changes what Civitas sees, and indexed_through does not wait for these pools. A pool's rows are written from its first transaction, so a pool listed later
-- brings its whole history. A row carries the pool's own address in `pool`; which chains list it is decided at read time (open_listing).
-- No grant here: the site's read-only role is named per deployment, so its SELECT on pool_actions is a rollout step.
-- pool_actions_progress: how far each such pool has been read (like pool_progress: the last signature and the slot the pool is complete through).
CREATE TABLE pool_actions (LIKE actions INCLUDING ALL);
CREATE TABLE pool_actions_progress (
  pool TEXT PRIMARY KEY,
  last_signature TEXT,
  complete_through BIGINT NOT NULL DEFAULT 0,
  complete_time BIGINT
);
