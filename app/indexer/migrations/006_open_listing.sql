-- Open pools: token verification and listing (indexer/openListing.mjs, behind the open-pools switch).
--   open_tokens.verified   the token is in the Rome registry for the chain or on Jupiter's verified list (source = 'registry' or 'jupiter')
--   open_listing.status    'listed' | 'unlisted' | 'hidden': the ONE field the site reads. Only 'listed' pools count toward Civitas points
--                          and headline TVL and volume. hidden = the operator's takedown flag and always wins over listed.
--   open_listing.reason    why the pool has that status, in words
-- The operator hides a pool with ONE statement that sets every column, so `status` is right at once (readers read status alone):
--   UPDATE open_listing SET hidden = true, listed = false, status = 'hidden', reason = 'hidden by the operator'
--     WHERE chain_id = '...' AND address = '...'
-- or, for a pool the indexer has not seen yet, an INSERT of the row with the same values and updated_at:
--   INSERT INTO open_listing (chain_id, address, hidden, listed, status, reason, updated_at)
--     VALUES ('...', '...', true, false, 'hidden', 'hidden by the operator', 0)
-- The table refuses a partial takedown (a bare `SET hidden = true`) with the CHECK below. The indexer never writes `hidden`; its upsert
-- keeps a hidden row hidden whatever a pass computes.
ALTER TABLE open_tokens ADD COLUMN verified BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE open_listing ADD COLUMN status TEXT NOT NULL DEFAULT 'unlisted' CHECK (status IN ('listed', 'unlisted', 'hidden'));
ALTER TABLE open_listing ADD COLUMN reason TEXT;
-- a hidden row is always status 'hidden' and not listed (rows hidden before this migration are brought in line first)
UPDATE open_listing SET listed = FALSE, status = 'hidden', reason = 'hidden by the operator' WHERE hidden;
ALTER TABLE open_listing ADD CONSTRAINT open_listing_hidden_wins CHECK (NOT hidden OR (status = 'hidden' AND NOT listed));
