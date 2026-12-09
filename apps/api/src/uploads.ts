import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

export const MAX_UPLOAD = 500 * 1024 * 1024;
export const UPLOAD_QUOTA = 5 * 1024 ** 3;
export const UPLOAD_RETENTION_DAYS = 30;
// m3u8 is not uploadable: a playlist makes every viewer's player fetch whatever URLs it names.
export const UPLOAD_EXT = /^\.(mp4|webm)$/;
const STORED = /^[0-9a-f-]{36}\.(mp4|webm|m3u8)$/;

export interface UploadStore {
  uploadNames(): Promise<string[]>;
  registerUpload(name: string, bytes: number, at: Date): Promise<void>;
  touchUsedUploads(): Promise<void>;
  expiredUploads(cutoff: Date): Promise<string[]>;
  forgetUpload(name: string): Promise<void>;
}

/** Bytes each account may still add: the stored total plus uploads still streaming. */
export function createQuota(usage: (userId: string) => Promise<number>, limit = UPLOAD_QUOTA) {
  const pending = new Map<string, number>();
  return {
    /** Reserves `declared` bytes, or returns the figures of the refusal. The release function must run once. */
    async reserve(userId: string, declared: number): Promise<{ release: () => void } | { used: number; limit: number }> {
      const held = pending.get(userId) ?? 0;
      const used = (await usage(userId)) + held;
      if (used + declared > limit) return { used, limit };
      pending.set(userId, held + declared);
      return {
        release: () => {
          const left = (pending.get(userId) ?? 0) - declared;
          if (left > 0) pending.set(userId, left);
          else pending.delete(userId);
        },
      };
    },
  };
}

/** Files in the volume are registered, rooms' files are marked used, files unused for the retention window are removed. */
export async function sweepUploads(
  store: UploadStore,
  root: string,
  now = new Date(),
  days = UPLOAD_RETENTION_DAYS,
): Promise<{ removed: number }> {
  const known = new Set(await store.uploadNames());
  for (const name of await readdir(root).catch(() => [] as string[])) {
    if (!STORED.test(name) || known.has(name)) continue;
    const info = await stat(join(root, name)).catch(() => null);
    if (info?.isFile()) await store.registerUpload(name, info.size, info.mtime);
  }
  await store.touchUsedUploads();
  let removed = 0;
  for (const name of await store.expiredUploads(new Date(now.getTime() - days * 86_400_000))) {
    if (!STORED.test(name)) continue;
    await rm(join(root, name), { force: true });
    await store.forgetUpload(name);
    removed += 1;
  }
  return { removed };
}
