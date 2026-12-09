-- 20200101000010_kit_signin.sql — sign-in tables: the link to the identity provider's account (`users.exo_sub`,
-- renamed to `subject` by 20261202100000_users_subject) and the service's own sessions. Additive and convergent: it
-- runs on a fresh database and on one made by an earlier sign-in, which it reads once (backfill) and never changes.
-- No `users` row is inserted, deleted or renumbered; every foreign key keeps pointing at the same id.

-- migrate:up
CREATE TABLE IF NOT EXISTS users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name           text,
  email          text NOT NULL,
  email_verified boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS name           text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS updated_at     timestamptz NOT NULL DEFAULT now();
ALTER TABLE users ADD COLUMN IF NOT EXISTS exo_sub        text;
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_key ON users (lower(email));
CREATE UNIQUE INDEX IF NOT EXISTS users_exo_sub_key ON users (exo_sub) WHERE exo_sub IS NOT NULL;

CREATE TABLE IF NOT EXISTS account_sessions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash     text NOT NULL UNIQUE,
  user_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  level          text NOT NULL CHECK (level IN ('owner', 'admin', 'member')),
  refresh_token  bytea NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  checked_at     timestamptz NOT NULL DEFAULT now(),
  next_check_at  timestamptz NOT NULL DEFAULT now() + interval '10 minutes',
  ip             text,
  user_agent     text
);
CREATE INDEX IF NOT EXISTS account_sessions_user_idx ON account_sessions (user_id);

-- Backfill from an earlier sign-in's identities table. A user with two such identities cannot be mapped to one
-- sub: the migration stops.
DO $$ BEGIN
  IF to_regclass('identities') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM identities WHERE provider = 'exo' GROUP BY user_id HAVING count(*) > 1) THEN
      RAISE EXCEPTION 'kit_signin: a user has more than one exo identity';
    END IF;
    UPDATE users u SET exo_sub = i.provider_id
      FROM identities i WHERE i.user_id = u.id AND i.provider = 'exo' AND u.exo_sub IS NULL;
  END IF;
END $$;

-- migrate:down
DO $$ BEGIN RAISE EXCEPTION 'no rollback: 20200101000010_kit_signin'; END $$;
