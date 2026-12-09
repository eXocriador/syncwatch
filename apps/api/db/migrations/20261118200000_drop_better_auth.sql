-- migrate:up
-- An earlier sign-in library's leftovers, unread since the move to the current sign-in.
DROP TABLE IF EXISTS verification, sessions, identities;
ALTER TABLE users DROP COLUMN IF EXISTS login, DROP COLUMN IF EXISTS avatar_url;

-- migrate:down
DO $$ BEGIN RAISE EXCEPTION 'drop_better_auth is not reversible: the VPS backup is the way back'; END $$;
