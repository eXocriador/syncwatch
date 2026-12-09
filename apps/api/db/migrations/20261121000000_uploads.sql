-- migrate:up
-- One row per uploaded file: the owner's byte quota and the 30-day retention sweep read it.
-- user_id is null for files that predate the table (registered by the first sweep).
CREATE TABLE uploads (
  filename     text PRIMARY KEY,
  user_id      uuid REFERENCES users (id) ON DELETE SET NULL,
  bytes        bigint NOT NULL CHECK (bytes >= 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX uploads_user_idx ON uploads (user_id);

-- migrate:down
DROP TABLE uploads;
