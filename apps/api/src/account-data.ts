import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pool } from 'pg';

/**
 * The identity provider's erase and export calls (auth/account.ts). The person is `users.id`. Deleting the user row
 * cascades its sessions, memberships and invites; `rooms` and `chat_messages` point at it with RESTRICT, so those are
 * handled first. A room the person hosts that has other members passes to the earliest of them, the others' chat kept;
 * a room with nobody else is deleted. The person's own messages go everywhere. Uploaded videos are
 * removed from the volume, and a handed-over room playing one is cleared. Nothing is kept by law.
 */
const STORED = /^[0-9a-f-]{36}\.(mp4|webm)$/;

export function createAccountData(pool: Pool, uploadRoot: string) {
  return {
    /** Idempotent: `userId` null (nothing here) is done. Rows in one transaction, then the files. */
    async erase(_sub: string, { userId }: { userId: string | null }) {
      if (!userId) return;
      const client = await pool.connect();
      let names: string[] = [];
      try {
        await client.query('BEGIN');
        await client.query('DELETE FROM chat_messages WHERE "userId" = $1', [userId]);
        await client.query(
          `UPDATE rooms r SET "createdById" = m."userId", "updatedAt" = now()
             FROM (SELECT DISTINCT ON ("roomId") "roomId", "userId" FROM room_members
                    WHERE "userId" <> $1 ORDER BY "roomId", "createdAt", id) m
            WHERE r.id = m."roomId" AND r."createdById" = $1`,
          [userId],
        );
        await client.query('DELETE FROM rooms WHERE "createdById" = $1', [userId]);
        names = (await client.query<{ filename: string }>('DELETE FROM uploads WHERE user_id = $1 RETURNING filename', [userId])).rows.map((r) => r.filename);
        if (names.length)
          await client.query(`UPDATE rooms SET "videoUrl" = NULL, position = 0, "updatedAt" = now() WHERE "videoUrl" LIKE ANY($1)`, [names.filter((n) => STORED.test(n)).map((n) => `%/uploads/${n}`)]);
        await client.query('DELETE FROM users WHERE id = $1', [userId]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
      for (const name of names) if (STORED.test(name)) await rm(join(uploadRoot, name), { force: true });
    },

    /** The person's rows as JSON. No room password hash, no invite token; uploads as metadata, not bytes. */
    async export(_sub: string, { userId }: { userId: string | null }) {
      if (!userId) return { product: 'syncwatch', user: null };
      const q = async (sql: string) => (await pool.query(sql, [userId])).rows;
      const [user] = await q('SELECT id, email, name, created_at FROM users WHERE id = $1');
      if (!user) return { product: 'syncwatch', user: null };
      return {
        product: 'syncwatch',
        user,
        rooms: await q(`SELECT id, name, visibility, "createdAt", ("passwordHash" IS NOT NULL) AS "hasPassword" FROM rooms WHERE "createdById" = $1 ORDER BY "createdAt"`),
        memberships: await q(`SELECT "roomId", "createdAt" FROM room_members WHERE "userId" = $1 ORDER BY "createdAt"`),
        invites: await q(`SELECT id, "roomId", "expiresAt", "revokedAt", "createdAt" FROM room_invites WHERE "createdById" = $1 ORDER BY "createdAt"`),
        messages: await q(`SELECT id, "roomId", content, "createdAt" FROM chat_messages WHERE "userId" = $1 ORDER BY "createdAt"`),
        uploads: await q('SELECT filename, bytes, created_at, last_used_at FROM uploads WHERE user_id = $1 ORDER BY created_at'),
      };
    },
  };
}
