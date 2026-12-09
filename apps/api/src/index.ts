import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as Sentry from '@sentry/node-core';
import { createAppAuth } from './auth.js';
import { createPool } from './db.js';
import { readEnv, type Env } from './env.js';
import { guestCookieName } from './guest.js';
import { createLogger } from './lib/log.js';
import { scrubEvent } from './lib/sentry.js';
import { registerRoutes } from './routes.js';
import { buildServer } from './server.js';
import { setupSocket } from './socket.js';
import { createStore } from './store.js';
import { sweepUploads } from './uploads.js';

function loadEnv(): Env {
  try {
    return readEnv();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(2);
  }
}

const env = loadEnv();
if (!env.webDist) env.webDist = resolve(dirname(fileURLToPath(import.meta.url)), '../../web/dist');
if (!env.databaseUrl) {
  process.stderr.write('DATABASE_URL is not set: the product does not start.\n');
  process.exit(2);
}

const { logInfo, logWarn, logError } = createLogger({ service: 'syncwatch', level: env.logLevel });
// Chat text, guest names and credentials pass through requests: scrubEvent drops bodies, cookies, query strings,
// credential headers and the user before an event leaves.
if (env.sentryDsn) {
  Sentry.init({ dsn: env.sentryDsn, release: env.version, environment: env.production ? 'production' : 'development', sendDefaultPii: false, beforeSend: scrubEvent });
}
const reportError = (error: unknown, context: Record<string, unknown>) => {
  logError(typeof context.event === 'string' ? context.event : 'error', error, context);
  if (env.sentryDsn) Sentry.captureException(error, { extra: context });
};

const db = createPool(env.databaseUrl);
const store = createStore(db);
const auth = createAppAuth(env, db, logWarn);
const guestCookie = guestCookieName(env.secureCookie);
const app = buildServer({ env, auth, store, guestCookie, reportError });
const live = setupSocket(app.server, { auth, store, siteHost: env.siteHost, siteOrigin: new URL(env.siteUrl).origin, guestCookie, turn: env.turn, reportError });
registerRoutes(app, {
  auth,
  store,
  live,
  siteHost: env.siteHost,
  guestCookie,
  secureCookie: env.secureCookie,
  uploadRoot: env.uploadRoot,
  diskMinFreeBytes: env.diskMinFreeBytes,
  libraryRoot: env.libraryRoot,
  reportError,
});

const sweep = () => sweepUploads(store, env.uploadRoot).then(
  ({ removed }) => removed && logInfo('uploads_swept', { removed }),
  (error) => reportError(error, { event: 'upload_sweep' }),
);
setTimeout(sweep, 60_000).unref();
setInterval(sweep, 24 * 3600_000).unref();

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void live
      .close()
      .then(() => app.close())
      .then(() => db.end())
      .finally(() => process.exit(0));
  });
}

try {
  await app.listen({ port: env.port, host: env.host });
  logInfo('listening', { version: env.version, auth: env.auth.mode, turn: !!env.turn, library: !!env.libraryRoot, extensions: !!env.extensionsDir });
} catch (error) {
  reportError(error, { event: 'listen_failed' });
  process.exit(1);
}
