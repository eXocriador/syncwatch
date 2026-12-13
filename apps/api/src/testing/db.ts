import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';

// Postgres tests run on a throwaway server (TEST_DATABASE_URL: `deploy.sh test` starts one, DB_TESTS in deploy.conf);
// the image build has none, so they skip there with a line saying why. Where CI is set (the gate's DB run, GitHub
// Actions) a missing URL is an error, not a skip. Each file gets a fresh database with every migration applied.

export const testDatabaseUrl = process.env.TEST_DATABASE_URL ?? null;
if (!testDatabaseUrl && process.env.CI) throw new Error('TEST_DATABASE_URL is not set, and CI is: the Postgres tests would skip silently');
if (!testDatabaseUrl) process.stdout.write('Postgres tests skipped: TEST_DATABASE_URL is not set\n');

const migrations = join(import.meta.dirname, '../../db/migrations');
const upOf = (file: string) => readFileSync(file, 'utf8').split('-- migrate:down')[0]!.replace('-- migrate:up', '');

export async function freshDatabase(): Promise<{ pool: pg.Pool; url: string; drop: () => Promise<void> }> {
  const admin = new pg.Client({ connectionString: testDatabaseUrl! });
  await admin.connect();
  const name = `syncwatch_test_${randomBytes(4).toString('hex')}`;
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(testDatabaseUrl!);
  url.pathname = `/${name}`;
  const pool = new pg.Pool({ connectionString: url.href, max: 4 });
  // DROP DATABASE … WITH (FORCE) ends the idle clients still closing; that error is the drop itself.
  pool.on('error', () => undefined);
  const files = readdirSync(migrations)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => join(migrations, f));
  for (const file of files) await pool.query(upOf(file));
  return {
    pool,
    url: url.href,
    drop: async () => {
      await pool.end();
      await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
      await admin.end();
    },
  };
}
