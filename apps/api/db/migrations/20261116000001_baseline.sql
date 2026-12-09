-- migrate:up
-- The product schema as Prisma left it on 2026-11-16 (last Prisma migration 20261115000001_guest_invites).
-- The live database already has it, so there this is a no-op and dbmate only records the version; an empty
-- database (the stand, a rehearsal) gets the whole schema. Column names stay Prisma's camelCase.
-- `_prisma_migrations`, `profiles` (block/role, now the identity provider's) and the `legacy_*` archive stay untouched.
DO $baseline$
BEGIN
  IF to_regclass('public.rooms') IS NOT NULL THEN
    RETURN;
  END IF;

  CREATE TYPE "Role" AS ENUM ('USER', 'ADMIN');
  CREATE TYPE "RoomVisibility" AS ENUM ('PUBLIC', 'PRIVATE');

  CREATE TABLE profiles (
    user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    role "Role" NOT NULL DEFAULT 'USER',
    blocked_at timestamptz,
    last_seen_at timestamptz
  );

  CREATE TABLE rooms (
    id text PRIMARY KEY,
    name text NOT NULL,
    "videoUrl" text,
    "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamp(3) NOT NULL,
    position double precision NOT NULL DEFAULT 0,
    visibility "RoomVisibility" NOT NULL DEFAULT 'PRIVATE',
    "passwordHash" text,
    "createdById" uuid NOT NULL REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT
  );
  CREATE INDEX "rooms_visibility_updatedAt_idx" ON rooms (visibility, "updatedAt");

  CREATE TABLE room_members (
    id text PRIMARY KEY,
    "roomId" text NOT NULL REFERENCES rooms(id) ON UPDATE CASCADE ON DELETE CASCADE,
    "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" uuid NOT NULL REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE
  );
  CREATE UNIQUE INDEX "room_members_roomId_userId_key" ON room_members ("roomId", "userId");
  CREATE INDEX "room_members_userId_idx" ON room_members ("userId");

  CREATE TABLE room_invites (
    id text PRIMARY KEY,
    "roomId" text NOT NULL REFERENCES rooms(id) ON UPDATE CASCADE ON DELETE CASCADE,
    token text NOT NULL,
    "createdById" uuid NOT NULL REFERENCES users(id) ON UPDATE CASCADE ON DELETE CASCADE,
    "expiresAt" timestamp(3) NOT NULL,
    "revokedAt" timestamp(3),
    "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE UNIQUE INDEX room_invites_token_key ON room_invites (token);
  CREATE INDEX "room_invites_roomId_revokedAt_idx" ON room_invites ("roomId", "revokedAt");

  CREATE TABLE room_guests (
    id text PRIMARY KEY,
    "roomId" text NOT NULL REFERENCES rooms(id) ON UPDATE CASCADE ON DELETE CASCADE,
    "inviteId" text NOT NULL REFERENCES room_invites(id) ON UPDATE CASCADE ON DELETE CASCADE,
    name text NOT NULL,
    "tokenHash" text NOT NULL,
    "expiresAt" timestamp(3) NOT NULL,
    "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE UNIQUE INDEX "room_guests_tokenHash_key" ON room_guests ("tokenHash");
  CREATE INDEX "room_guests_inviteId_expiresAt_idx" ON room_guests ("inviteId", "expiresAt");

  CREATE TABLE chat_messages (
    id text PRIMARY KEY,
    "roomId" text NOT NULL REFERENCES rooms(id) ON UPDATE CASCADE ON DELETE CASCADE,
    content text NOT NULL,
    "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" uuid REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT,
    "guestId" text REFERENCES room_guests(id) ON UPDATE CASCADE ON DELETE CASCADE,
    CONSTRAINT chat_messages_one_author CHECK (num_nonnulls("userId", "guestId") = 1)
  );
  CREATE INDEX "chat_messages_roomId_createdAt_idx" ON chat_messages ("roomId", "createdAt");
END
$baseline$;

-- migrate:down
DO $$ BEGIN RAISE EXCEPTION 'no rollback: 20261116000001_baseline'; END $$;
