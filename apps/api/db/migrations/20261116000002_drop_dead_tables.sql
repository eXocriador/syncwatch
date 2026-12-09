-- migrate:up
-- 2026-11-16: drop the tables nothing reads since the sign-in move. The legacy_* archive of the
-- earlier sign-in (2026-10-17), profiles (block/role, now the identity provider's) and Prisma's history. Children before
-- parents; no CASCADE: the only foreign keys are inside the archive and profiles → users.
DROP TABLE IF EXISTS legacy_identities;
DROP TABLE IF EXISTS legacy_sessions;
DROP TABLE IF EXISTS legacy_verification;
DROP TABLE IF EXISTS legacy_users;
DROP TABLE IF EXISTS legacy_room_members;
DROP TABLE IF EXISTS legacy_chat_messages;
DROP TABLE IF EXISTS legacy_rooms;
DROP TABLE IF EXISTS profiles;
DROP TABLE IF EXISTS _prisma_migrations;
DROP TYPE IF EXISTS "legacy_UserStatus";
DROP TYPE IF EXISTS "Role";

-- migrate:down
DO $$ BEGIN RAISE EXCEPTION 'no rollback: 20261116000002_drop_dead_tables dropped data; recovery is the VPS snapshot'; END $$;
