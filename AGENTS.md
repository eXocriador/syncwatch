# syncwatch — guide for agents and contributors

Watching videos together in sync: rooms with a server-authoritative playhead, chat, presence, reactions, voice
(WebRTC mesh with an optional coturn relay) and guests by invite link. One Node process (Fastify + Socket.IO) serves
the API, the sockets and a React SPA; Postgres holds the rows; nginx in front serves media files after asking the app.
Read `README.md` for what it does and the security model; this file is how to work in the code.

## Code map

| path | what |
|---|---|
| `apps/api/src/index.ts` | boot: env, database pool, auth, live state, HTTP server and Socket.IO on it |
| `apps/api/src/env.ts` | every setting, read only here (`lib/env.ts` is the schema reader); `.env.example` lists the common ones |
| `apps/api/src/server.ts` | Fastify: health, Origin check on state-changing `/api/*`, error handler, `/api/account/me`, the pages (`/` is the static landing without a session or seat; every other page is `index.html` with the boot data injected) |
| `apps/api/src/security-headers.ts` | CSP and the other headers on every answer; `extensions.ts` the optional `EXTENSIONS_DIR` hook |
| `apps/api/src/auth/` | sign-in: `token.ts` (admin token), `oidc.ts` (generic OIDC, PKCE, back-channel logout, refresh), `jwt.ts` (ID-token checks), `sessions.ts` and `store.ts` (server-side sessions), `account.ts` (provider-signed erase/export), `crypto.ts` (cookies, safe redirect paths, AES-GCM) |
| `apps/api/src/auth.ts` | the app's principal from a session (`id` = `users.id`; admin and library follow the level) |
| `apps/api/src/routes.ts` | the HTTP API: rooms, invites, guests (`/api/join/:token`), `/api/media/auth` (nginx `auth_request`), `/api/upload`, `/api/library`, `/api/admin` |
| `apps/api/src/socket.ts` | Socket.IO: anchor-based playback, presence, chat, buffering readiness; `live.ts` reactions, voice signalling and `voice-turn` (`turn.ts`) |
| `apps/api/src/store.ts` | all SQL. Room tables keep camelCase columns and `timestamp(3)` holding UTC (`db.ts` pins the parsers) |
| `apps/api/src/guest.ts`, `library.ts`, `room-access.ts`, `password.ts`, `uploads.ts` | pure rules with tests: guest seats and media paths, the library folder, who may enter a room, room passwords (scrypt), upload size, quota and cleanup |
| `apps/api/src/account-data.ts` | erase and export of one account's rows and uploads |
| `apps/api/src/lib/` | env reader, health checks, logger, optional Sentry, trust-proxy option |
| `apps/api/src/testing/` | test helpers: throwaway database, test OIDC issuer, an app with auth, guest seats |
| `apps/api/db/migrations/` | dbmate SQL migrations, applied before the app starts (compose `migrate`) |
| `packages/shared` | what the socket server and the room page share: reaction set, voice cap, signal shapes |
| `apps/web/src/` | Vite + React 19 + Tailwind 4. `router.tsx` and `screens.ts` (each screen a lazy chunk, shown once loaded), `pages/` (`Entry.tsx` sign-in, join, guest room; `Home.tsx`; `Admin.tsx`), `room/` (player on Vidstack + hls.js, `useWatchSync`, `useVoice`), `ui/` the UI parts, `strings.ts` every text, `styles.css` the token sheet (light and dark by `[data-theme]`) |
| `apps/web/welcome.html` | the static landing |
| `nginx/default.conf` | the front of the quick start: proxy to the app, media with `auth_request` |
| `turn/` | the coturn image (compose profile `voice`) |
| `e2e/` | Playwright against a built image: `room.spec.ts` (room, sample clip, a guest in sync), `signin.spec.ts` (sockets, wrong token, 429); `run.sh` runs them in containers, `stand.ts` the helpers |
| `scripts/notices.mjs` | third-party licence texts of the web app, into the image |

New work, start from the closest existing one and follow its shape:

| new | start from |
|---|---|
| a socket event | `apps/api/src/live.ts` + `live.test.ts`, its shape in `packages/shared/src/index.ts`, the client in `apps/web/src/room/useVoice.ts` |
| an API route | `apps/api/src/routes.ts` + `routes.test.ts`, SQL in `store.ts` |
| a page | `apps/web/src/pages/Admin.tsx`, its route in `router.tsx` and `screens.ts`, strings in `strings.ts` |
| a pure rule | `apps/api/src/guest.ts` + `guest.test.ts` |
| a migration | `apps/api/db/migrations/20261121000000_uploads.sql` (additive; dbmate `-- migrate:up` / `-- migrate:down`) |
| a setting | a line in `apps/api/src/env.ts` (with `describe`), mapped in `readEnv`, listed in `.env.example` if common |

## Commands

Node 24, pnpm through corepack, Docker for the images and e2e.

```bash
corepack enable && pnpm install         # the workspace (apps/*, packages/*)
npm ci --prefix e2e                     # the e2e runner, its own lockfile
pnpm lint                               # oxlint on every package (.oxlintrc.json, jsx-a11y as errors)
pnpm typecheck && npm run --prefix e2e typecheck
pnpm test                               # Postgres tests skip without TEST_DATABASE_URL
TEST_DATABASE_URL=postgresql://postgres:test@localhost:5432/postgres pnpm test
pnpm build                              # api bundle (esbuild) + web (vite, with an entry-size budget)
docker build -t syncwatch . && docker build -t syncwatch-turn turn
DB_NETWORK=<net> e2e/run.sh syncwatch <env file with DATABASE_URL of an empty database>   # see the file's header
pnpm dev:api / pnpm dev:web             # local run; dev:web proxies the API
```

CI (`.github/workflows/ci.yml`) runs lint, typecheck, test with Postgres, build, the dependency audit, both image
builds and e2e. The image build runs typecheck, lint and the tests again, so a red check never ships.

## Conventions

- TypeScript `strict` with `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`; no `any`, no `@ts-ignore`.
  A lint disable is `oxlint-disable-next-line <rule>` with its reason on the line above.
- Every setting comes from `env.ts`; nothing else reads `process.env` (outside tests: `testing/db.ts` reads
  `TEST_DATABASE_URL`). No default names a real host or provider:
  deployment-specific values live in the deployment's own config or in `EXTENSIONS_DIR`.
- Errors to clients are `{ detail: { code, params, source: 'syncwatch' } }` (`refuse` in `routes.ts`); a 5xx is
  code `server` and never carries the error's text. Socket errors are short codes or texts the room page shows.
- UI controls come from `apps/web/src/ui/` (no `window.confirm`, native `<select>` or bare checkbox in screens);
  every text is in `strings.ts`.
- Room state lives in process memory (one process); position and video are written through to `rooms`.
- Tests are named by behaviour; DB tests use `testing/db.ts` (a fresh database per suite), never a shared one.
- English everywhere. Comments say why, not what changed. Example hosts are `example.com` or the `.example` TLD.
- Commits: one line in the imperative, English, no prefix.

## Security invariants (do not weaken)

- **Sessions and seats.** `/api/*` needs a session or, for its own room only, a guest seat; non-GET `/api/*` must
  carry the app's own `Origin` (`server.ts` hook, judged by the matched route: the router decodes `/%61pi/`). `AUTH_MODE` is `token` or `oidc`, never off; in OIDC mode a
  missing or unknown level claim is a refusal. Session cookies are issued only by `auth/sessions.ts`.
- **Sockets.** The handshake refuses an `Origin` other than the app's own (`allowRequest`); chat and room events are
  limited per person. Every handler checks the socket joined that room (`joinedRooms`); `join-room` checks membership (or
  the guest's own room) and re-reads the session or seat from the handshake cookie, so a signed-out socket is
  dropped. A guest cannot `set-video`. Every payload is shape-checked.
- **Media.** `/api/media/auth` and the guest rules read paths strictly (no dot segments, no backslashes, no other
  host) and never resolve them. A library file enters a room only from a library member (`mayPlaceInRoom`); a
  guest fetches only what its room plays. Uploads are mp4 or webm only.
- **Headers.** `security-headers.ts` sets CSP, frame, nosniff, referrer and permissions on every answer; extra
  sources only from `CSP_SCRIPT_SRC` / `CSP_FRAME_SRC`, https hosts only.
- **Secrets** come only from the environment and are never logged. `SESSION_SECRET` and `ADMIN_TOKEN` are at least
  32 characters and not placeholders (`env.ts` refuses to boot otherwise).
- **TURN.** Credentials only to a socket in that room's voice; coturn relays UDP to public addresses only
  (`turn/turnserver.conf`), and `turn/entrypoint.sh` refuses a weak secret or a value that could inject config.

## What not to break

- The socket events and HTTP routes the room page uses: add, do not rename.
- Migrations are append-only: never edit or rename an applied migration, add a new one.
- Cookie names, the session table and the HKDF labels: changing them signs everyone out. The guest cookie
  `syncwatch_guest` is independent of them.
- The images run as non-root users with every capability dropped; keep it that way.
