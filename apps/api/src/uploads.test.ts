import { existsSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createQuota, sweepUploads, UPLOAD_EXT, UPLOAD_QUOTA, type UploadStore } from './uploads.js';

describe('upload types', () => {
  it('mp4 and webm only; a playlist is refused', () => {
    expect(UPLOAD_EXT.test('.mp4')).toBe(true);
    expect(UPLOAD_EXT.test('.webm')).toBe(true);
    expect(UPLOAD_EXT.test('.m3u8')).toBe(false);
  });
});

describe('quota', () => {
  it('lets bytes up to the limit and refuses what would cross it', async () => {
    const q = createQuota(async () => 100, 1000);
    const ok = await q.reserve('a', 900);
    expect('release' in ok).toBe(true);
    expect(await q.reserve('a', 1)).toEqual({ used: 1000, limit: 1000 });
    if ('release' in ok) ok.release();
    expect('release' in (await q.reserve('a', 900))).toBe(true);
  });
  it('counts per account and defaults to 5 GB', async () => {
    const q = createQuota(async (id) => (id === 'full' ? UPLOAD_QUOTA : 0));
    expect('release' in (await q.reserve('full', 1))).toBe(false);
    expect('release' in (await q.reserve('other', 500 * 1024 ** 2))).toBe(true);
  });
});

describe('retention sweep', () => {
  const OLD = '11111111-1111-4111-8111-111111111111.mp4';
  const USED = '22222222-2222-4222-8222-222222222222.mp4';
  const STRAY = '33333333-3333-4333-8333-333333333333.webm';
  it('removes files unused for 30 days, keeps used and fresh ones, registers strays', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sw-sweep-'));
    for (const n of [OLD, USED, STRAY]) writeFileSync(join(root, n), 'x');
    const now = new Date('2026-12-31T00:00:00Z');
    const rows = new Map<string, Date>([[OLD, new Date('2026-11-01T00:00:00Z')], [USED, new Date('2026-11-01T00:00:00Z')]]);
    const stray = new Date('2026-12-30T00:00:00Z');
    utimesSync(join(root, STRAY), stray, stray);
    const store: UploadStore = {
      uploadNames: async () => [...rows.keys()],
      registerUpload: async (n, _b, at) => void rows.set(n, at),
      touchUsedUploads: async () => void rows.set(USED, now),
      expiredUploads: async (cutoff) => [...rows].filter(([, at]) => at < cutoff).map(([n]) => n),
      forgetUpload: async (n) => void rows.delete(n),
    };
    expect(await sweepUploads(store, root, now)).toEqual({ removed: 1 });
    expect(existsSync(join(root, OLD))).toBe(false);
    expect(existsSync(join(root, USED))).toBe(true);
    expect(existsSync(join(root, STRAY))).toBe(true);
    expect([...rows.keys()].sort()).toEqual([USED, STRAY].sort());
  });
  it('never removes a name that is not a stored upload', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sw-sweep-'));
    writeFileSync(join(root, 'keep.mp4'), 'x');
    const store: UploadStore = {
      uploadNames: async () => [],
      registerUpload: async () => {},
      touchUsedUploads: async () => {},
      expiredUploads: async () => ['keep.mp4', '../x.mp4'],
      forgetUpload: async () => {},
    };
    expect(await sweepUploads(store, root)).toEqual({ removed: 0 });
    expect(existsSync(join(root, 'keep.mp4'))).toBe(true);
  });
});
