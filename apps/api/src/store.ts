import { randomBytes } from 'node:crypto';
import type { Db } from './db.js';
import { guestPresenceId, inviteExpiry, newSecret, type GuestStore } from './guest.js';

// Every query of the product's own tables. Column names are Prisma's camelCase, hence the quotes.

export type Visibility = 'PUBLIC' | 'PRIVATE';

/** Same alphabet and length class as the cuid ids already in the table. */
export function newId(): string {
  return `c${BigInt(`0x${randomBytes(15).toString('hex')}`).toString(36).padStart(24, '0').slice(0, 24)}`;
}

export interface RoomSummary {
  id: string;
  name: string;
  playing: boolean;
  visibility: Visibility;
  hasPassword: boolean;
  updatedAt: Date;
  owner: string | null;
  members: number;
}

const SUMMARY = `
  SELECT r.id, r.name, r."videoUrl" IS NOT NULL AS playing, r.visibility, r."passwordHash" IS NOT NULL AS "hasPassword",
         r."updatedAt", u.name AS owner,
         (SELECT count(*)::int FROM room_members m WHERE m."roomId" = r.id) AS members
    FROM rooms r JOIN users u ON u.id = r."createdById"`;

export interface EntryRoom {
  id: string;
  name: string;
  videoUrl: string | null;
  visibility: Visibility;
  passwordHash: string | null;
  createdById: string;
  isMember: boolean;
}

export interface ChatView {
  id: string;
  content: string;
  createdAt: Date;
  user: { id: string; name: string; guest?: boolean };
}

type ChatRow = { id: string; content: string; createdAt: Date; userId: string | null; userName: string | null; guestId: string | null; guestName: string | null };

const CHAT = `
  SELECT c.id, c.content, c."createdAt", c."userId", u.name AS "userName", c."guestId", g.name AS "guestName"
    FROM chat_messages c LEFT JOIN users u ON u.id = c."userId" LEFT JOIN room_guests g ON g.id = c."guestId"`;

function chatView(m: ChatRow): ChatView {
  const user = m.guestId
    ? { id: guestPresenceId(m.guestId), name: m.guestName ?? 'Guest', guest: true }
    : { id: m.userId ?? 'gone', name: m.userName ?? 'Anon' };
  return { id: m.id, content: m.content, createdAt: m.createdAt, user };
}

export function createStore(db: Db) {
  const one = async <T extends object>(sql: string, params: unknown[] = []) => ((await db.query<T>(sql, params)).rows[0] ?? null);
  const all = async <T extends object>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;

  const guests: GuestStore = {
    inviteByToken: async (token) => {
      const row = await one<{ id: string; roomId: string; token: string; expiresAt: Date; revokedAt: Date | null; passwordHash: string | null }>(
        `SELECT i.id, i."roomId", i.token, i."expiresAt", i."revokedAt", r."passwordHash"
           FROM room_invites i JOIN rooms r ON r.id = i."roomId" WHERE i.token = $1`,
        [token],
      );
      if (!row) return null;
      const { passwordHash, ...invite } = row;
      return { ...invite, room: { passwordHash } };
    },
    guestByTokenHash: async (hash) => {
      const row = await one<{ id: string; roomId: string; inviteId: string; name: string; tokenHash: string; expiresAt: Date; revokedAt: Date | null }>(
        `SELECT g.id, g."roomId", g."inviteId", g.name, g."tokenHash", g."expiresAt", i."revokedAt"
           FROM room_guests g JOIN room_invites i ON i.id = g."inviteId" WHERE g."tokenHash" = $1`,
        [hash],
      );
      if (!row) return null;
      const { revokedAt, ...guest } = row;
      return { ...guest, invite: { revokedAt } };
    },
    countLiveGuests: async (inviteId, now) =>
      (await one<{ n: number }>('SELECT count(*)::int AS n FROM room_guests WHERE "inviteId" = $1 AND "expiresAt" > $2', [inviteId, now]))!.n,
    createGuest: async (data) => {
      const id = newId();
      await db.query(
        'INSERT INTO room_guests (id, "roomId", "inviteId", name, "tokenHash", "expiresAt") VALUES ($1, $2, $3, $4, $5, $6)',
        [id, data.roomId, data.inviteId, data.name, data.tokenHash, data.expiresAt],
      );
      return { id, roomId: data.roomId, inviteId: data.inviteId, name: data.name, expiresAt: data.expiresAt };
    },
  };

  return {
    guests,

    ping: async () => (await db.query('SELECT 1')).rowCount === 1,

    openRooms: () => all<RoomSummary>(`${SUMMARY} WHERE r.visibility = 'PUBLIC' ORDER BY r."updatedAt" DESC LIMIT 60`),
    roomsOf: (userId: string) =>
      all<RoomSummary>(`${SUMMARY} WHERE EXISTS (SELECT 1 FROM room_members m WHERE m."roomId" = r.id AND m."userId" = $1) ORDER BY r."updatedAt" DESC`, [userId]),
    memberRoomIds: async (userId: string) =>
      (await all<{ roomId: string }>('SELECT "roomId" FROM room_members WHERE "userId" = $1', [userId])).map((r) => r.roomId),

    profileStats: (userId: string) =>
      one<{ messages: number; owned: number; since: Date | null }>(
        `SELECT (SELECT count(*)::int FROM chat_messages WHERE "userId" = $1) AS messages,
                (SELECT count(*)::int FROM rooms WHERE "createdById" = $1) AS owned,
                (SELECT created_at FROM users WHERE id = $1) AS since`,
        [userId],
      ),

    async createRoom(input: { name: string; visibility: Visibility; passwordHash: string | null; userId: string }) {
      const id = newId();
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `INSERT INTO rooms (id, name, visibility, "passwordHash", "createdById", "updatedAt") VALUES ($1, $2, $3, $4, $5, now())`,
          [id, input.name, input.visibility, input.passwordHash, input.userId],
        );
        await client.query('INSERT INTO room_members (id, "roomId", "userId") VALUES ($1, $2, $3)', [newId(), id, input.userId]);
        await client.query('INSERT INTO room_invites (id, "roomId", token, "createdById", "expiresAt") VALUES ($1, $2, $3, $4, $5)', [
          newId(),
          id,
          newSecret(),
          input.userId,
          inviteExpiry(null),
        ]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
      return id;
    },

    entryRoom: (roomId: string, userId: string) =>
      one<EntryRoom>(
        `SELECT r.id, r.name, r."videoUrl", r.visibility, r."passwordHash", r."createdById",
                EXISTS (SELECT 1 FROM room_members m WHERE m."roomId" = r.id AND m."userId" = $2) AS "isMember"
           FROM rooms r WHERE r.id = $1`,
        [roomId, userId],
      ),

    /** Racing tabs both joining is fine: the unique pair absorbs it. */
    async joinRoom(roomId: string, userId: string) {
      await db.query('INSERT INTO room_members (id, "roomId", "userId") VALUES ($1, $2, $3) ON CONFLICT ("roomId", "userId") DO NOTHING', [newId(), roomId, userId]);
    },

    /** Scoped by owner in the WHERE: someone else's room updates zero rows. */
    async updateAccess(roomId: string, ownerId: string, visibility: Visibility, passwordHash: string | null | undefined) {
      const res =
        passwordHash === undefined
          ? await db.query('UPDATE rooms SET visibility = $3, "updatedAt" = now() WHERE id = $1 AND "createdById" = $2', [roomId, ownerId, visibility])
          : await db.query('UPDATE rooms SET visibility = $3, "passwordHash" = $4, "updatedAt" = now() WHERE id = $1 AND "createdById" = $2', [
              roomId,
              ownerId,
              visibility,
              passwordHash,
            ]);
      return (res.rowCount ?? 0) > 0;
    },

    ownsRoom: async (roomId: string, userId: string) => !!(await one('SELECT 1 AS x FROM rooms WHERE id = $1 AND "createdById" = $2', [roomId, userId])),

    currentInvite: (roomId: string) =>
      one<{ id: string; token: string; expiresAt: Date }>(
        `SELECT id, token, "expiresAt" FROM room_invites WHERE "roomId" = $1 AND "revokedAt" IS NULL AND "expiresAt" > now()
          ORDER BY "createdAt" DESC LIMIT 1`,
        [roomId],
      ),

    /** The live link expires now (no new joins, its guests stay) and a fresh one is issued. */
    async replaceInvite(roomId: string, createdById: string, ttl: string | null) {
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        await client.query('UPDATE room_invites SET "expiresAt" = now() WHERE "roomId" = $1 AND "revokedAt" IS NULL AND "expiresAt" > now()', [roomId]);
        const invite = { id: newId(), token: newSecret(), expiresAt: inviteExpiry(ttl) };
        await client.query('INSERT INTO room_invites (id, "roomId", token, "createdById", "expiresAt") VALUES ($1, $2, $3, $4, $5)', [
          invite.id,
          roomId,
          invite.token,
          createdById,
          invite.expiresAt,
        ]);
        await client.query('COMMIT');
        return invite;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },

    /** Every link of the room stops working, and so do its guests. Returns the revoked ids. */
    revokeInvites: async (roomId: string) =>
      (await all<{ id: string }>('UPDATE room_invites SET "revokedAt" = now() WHERE "roomId" = $1 AND "revokedAt" IS NULL RETURNING id', [roomId])).map(
        (r) => r.id,
      ),

    endGuest: (tokenHash: string) => db.query('UPDATE room_guests SET "expiresAt" = now() WHERE "tokenHash" = $1', [tokenHash]),

    roomBasics: (roomId: string) =>
      one<{ id: string; name: string; videoUrl: string | null; position: number; owner: string | null; hasPassword: boolean }>(
        `SELECT r.id, r.name, r."videoUrl", r.position, u.name AS owner, r."passwordHash" IS NOT NULL AS "hasPassword"
           FROM rooms r JOIN users u ON u.id = r."createdById" WHERE r.id = $1`,
        [roomId],
      ),

    memberRoom: (roomId: string, userId: string) =>
      one<{ videoUrl: string | null; position: number }>(
        `SELECT r."videoUrl", r.position FROM rooms r
          WHERE r.id = $1 AND EXISTS (SELECT 1 FROM room_members m WHERE m."roomId" = r.id AND m."userId" = $2)`,
        [roomId, userId],
      ),

    savePosition: (roomId: string, position: number) => db.query('UPDATE rooms SET position = $2 WHERE id = $1', [roomId, position]),
    saveVideo: (roomId: string, url: string | null) => db.query('UPDATE rooms SET "videoUrl" = $2, position = 0, "updatedAt" = now() WHERE id = $1', [roomId, url]),

    /** Video URLs of every room this account is in, with the ids for the live state. */
    memberVideos: (userId: string) =>
      all<{ id: string; videoUrl: string | null }>(
        'SELECT r.id, r."videoUrl" FROM rooms r JOIN room_members m ON m."roomId" = r.id WHERE m."userId" = $1',
        [userId],
      ),

    recentChat: async (roomId: string) => (await all<ChatRow>(`${CHAT} WHERE c."roomId" = $1 ORDER BY c."createdAt" DESC LIMIT 50`, [roomId])).reverse().map(chatView),

    async addChat(roomId: string, author: { userId: string } | { guestId: string }, content: string) {
      const id = newId();
      await db.query('INSERT INTO chat_messages (id, "roomId", "userId", "guestId", content) VALUES ($1, $2, $3, $4, $5)', [
        id,
        roomId,
        'userId' in author ? author.userId : null,
        'guestId' in author ? author.guestId : null,
        content,
      ]);
      const row = await one<ChatRow>(`${CHAT} WHERE c.id = $1`, [id]);
      return chatView(row!);
    },

    adminRooms: () =>
      all<{ id: string; name: string; videoUrl: string | null; visibility: Visibility; hasPassword: boolean; owner: string | null; members: number; messages: number; createdAt: Date }>(
        `SELECT r.id, r.name, r."videoUrl", r.visibility, r."passwordHash" IS NOT NULL AS "hasPassword", u.name AS owner,
                (SELECT count(*)::int FROM room_members m WHERE m."roomId" = r.id) AS members,
                (SELECT count(*)::int FROM chat_messages c WHERE c."roomId" = r.id) AS messages, r."createdAt"
           FROM rooms r JOIN users u ON u.id = r."createdById" ORDER BY r."createdAt" DESC`,
      ),
    uploadUsage: async (userId: string) =>
      Number((await one<{ total: string }>('SELECT COALESCE(sum(bytes), 0)::text AS total FROM uploads WHERE user_id = $1', [userId]))?.total ?? 0),
    recordUpload: async (name: string, userId: string, bytes: number) => {
      await db.query('INSERT INTO uploads (filename, user_id, bytes) VALUES ($1, $2, $3)', [name, userId, bytes]);
    },
    uploadNames: async () => (await db.query<{ filename: string }>('SELECT filename FROM uploads')).rows.map((r) => r.filename),
    registerUpload: async (name: string, bytes: number, at: Date) => {
      await db.query('INSERT INTO uploads (filename, bytes, created_at, last_used_at) VALUES ($1, $2, $3, $3) ON CONFLICT DO NOTHING', [name, bytes, at]);
    },
    touchUsedUploads: async () => {
      await db.query(`UPDATE uploads u SET last_used_at = now()
        WHERE EXISTS (SELECT 1 FROM rooms r WHERE r."videoUrl" LIKE '%/uploads/' || u.filename || '%')`);
    },
    expiredUploads: async (cutoff: Date) =>
      (await db.query<{ filename: string }>('SELECT filename FROM uploads WHERE last_used_at < $1', [cutoff])).rows.map((r) => r.filename),
    forgetUpload: async (name: string) => {
      await db.query('DELETE FROM uploads WHERE filename = $1', [name]);
    },
    adminCounts: () =>
      one<{ accounts: number; messages: number }>('SELECT (SELECT count(*)::int FROM users) AS accounts, (SELECT count(*)::int FROM chat_messages) AS messages'),
    deleteRoom: async (roomId: string) => ((await db.query('DELETE FROM rooms WHERE id = $1', [roomId])).rowCount ?? 0) > 0,
  };
}

export type Store = ReturnType<typeof createStore>;
