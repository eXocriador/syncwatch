# syncwatch

[![ci](https://github.com/eXocriador/syncwatch/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/eXocriador/syncwatch/actions/workflows/ci.yml)
[![licence: MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE)

Watch videos together, in sync, on your own server. A room has one shared playhead: whoever presses play, pause or
seeks, everyone in the room follows within a second. Around it: chat, presence, reactions, voice in the room, and
guests who come in by an invite link without an account.

![A room: the shared player with the sample clip, chat and the people in the room](docs/screenshot.webp)

## What it does

- **Rooms** with a server-authoritative playhead (Socket.IO): play, pause, seek and rate go through the server, each
  client steers towards the server's position and only seeks when it drifts too far. A viewer who buffers holds the
  room for a moment instead of falling behind.
- **Sources**: a video uploaded to the instance (mp4 or webm, up to 500 MB, 5 GB per account, kept 30 days after its
  last use), any http(s) video or HLS URL, YouTube and Vimeo links, the bundled sample clip, and an optional
  library folder of films on the server.
- **Guests by invite link**: a room's link seats a guest in that one room under a name, no account; the owner turns
  the link off or makes a new one, and a room password adds a second gate for everyone.
- **Chat, presence, reactions, voice**: voice is a WebRTC mesh for up to 6 people per room, with an optional TURN
  relay (coturn, bundled) for networks where peers cannot reach each other directly.
- **Sign-in**: one admin with a token (default), or any OpenID Connect provider for more accounts.

## Why, next to the tools you know

- **Teleparty, Discord screen share and similar services** run on someone else's servers and accounts, and usually
  tie you to a streaming site or stream your screen at their quality. syncwatch runs on your server, plays the file
  itself in each browser at its own quality, and nobody needs an account to join.
- **[Syncplay](https://syncplay.pl/)** syncs local media players (mpv, VLC) and expects everyone to have the file.
  syncwatch is in the browser: the file is uploaded once or comes from a URL, and a link is all a guest needs.
- **[WatchParty](https://github.com/howardchung/watchparty)** and similar web apps cover much of the same ground,
  with virtual browsers and screen sharing. syncwatch is smaller on purpose: one Node process, Postgres, one nginx,
  no third-party services, a strict CSP, and media that is only ever served to the people of the room playing it.

## Quick start

Docker with Compose v2.

```bash
cp .env.example .env
# Fill POSTGRES_PASSWORD, SESSION_SECRET and ADMIN_TOKEN (the commands are in .env.example).
docker compose up --build
```

Open http://localhost:3000 (exactly the address in `SITE_URL`: a sign-in from `127.0.0.1` is refused as another
origin) and sign in with `ADMIN_TOKEN`. Create a room, press **Sample clip**, then **Room access** → copy the invite
link and open it in another browser: both play in sync.

Every setting is described in `apps/api/src/env.ts`; `.env.example` lists the common ones. The app refuses to start
with a missing, short (under 32 characters) or placeholder `SESSION_SECRET` or `ADMIN_TOKEN`, and names the variable.

### What runs

| service | what |
|---|---|
| `postgres` | rooms, members, invites, guests, sessions, uploads (internal network only) |
| `migrate` | applies `apps/api/db/migrations` with dbmate, then exits |
| `app` | the API, Socket.IO and the web app (one Node process, non-root) |
| `front` | nginx on `127.0.0.1:3000`: proxies the app and serves `/uploads/*` and `/media/library/*` with Range, each file only after the app says yes (`nginx/default.conf`) |
| `turn` | coturn, only with `--profile voice` |

On a server, put your TLS proxy in front of `front`, then set `SITE_URL=https://…`, `SECURE_COOKIE=true` and
`TRUST_PROXY=2` (your proxy and `front`).

### Sign-in

- `AUTH_MODE=token` (default): one admin who knows `ADMIN_TOKEN`. Five wrong tries in a minute from one address get
  `429`. The address is the socket peer unless `TRUST_PROXY` names the proxies in front (a hop count or CIDRs). A
  new `ADMIN_TOKEN` or `SESSION_SECRET` ends every session.
- `AUTH_MODE=oidc`: any OpenID Connect provider (code flow with PKCE, state and nonce; ID tokens signed EdDSA,
  RS256 or ES256; endpoints from discovery). Register `<SITE_URL>/api/account/callback/<OIDC_NAME>` as the redirect
  URI; the button says "Continue with `<OIDC_LABEL>`". Either `OIDC_ADMIN_EMAILS` (these addresses get in as owner,
  nobody else does) or `OIDC_LEVEL_CLAIM` (the provider decides; the claim holds `owner`, `admin` or `member`, and a
  token without one of those is refused). With `offline_access` in `OIDC_SCOPES` the session is re-checked with the
  provider every 10 minutes; back-channel logout is at `/api/account/<OIDC_NAME>/logout`.
- **Guests** need no sign-in: an invite link seats them in one room only.

Levels: everyone signed in creates rooms and uploads; `owner` and `admin` also see the admin page (every room) and
the library.

### Voice relay

Voice works peer to peer, with Cloudflare's and Google's public STUN servers to find each peer's address
(`apps/web/src/room/useVoice.ts`). Between two strict NATs (many mobile networks) it needs a TURN relay:

```bash
# .env: DOMAIN, TURN_PUBLIC_IP (this host's public IPv4), TURN_SECRET (openssl rand -base64 32), TURN_URLS
docker compose --profile voice up -d
```

coturn runs on the host network, listens on 3478 (udp and tcp) and relays on udp 49160–49359; open those in your
firewall. It relays to public addresses only (`turn/turnserver.conf` denies private, loopback, link-local and
reserved ranges) and hands out credentials that expire (`voice-turn`, HMAC of `TURN_SECRET`).

### Library

Optional: a folder of films on the host, `LIBRARY_DIR=/path/to/films` in `.env`. The admin sees ready films in a
room's **Library** dialog; the room then plays it, and only the people of that room may fetch it.

```
films/
  big-buck-bunny/        # folder name: letters, digits, . _ - (no ..)
    video.mp4            # or video.webm
    poster.jpg           # optional
    film.en.vtt          # optional subtitles, .vtt or .srt; the last dotted part is the label (en)
    meta.json            # written last: a folder without it is not listed
```

`meta.json`: `{"title": "Big Buck Bunny", "durationSec": 596, "codecs": ["h264", "aac"], "source": "…", "deliveredAt": "2026-01-01T00:00:00Z"}`;
only `title` is required.

### Extensions

`EXTENSIONS_DIR` (optional) is a folder for what belongs to your deployment and not to the app: `head.html` is
inserted before `</head>` of the app page (an analytics or help widget), and files under `public/` are served at the
site root (a `robots.txt`, `sitemap.xml`, `/.well-known/…`); they fill paths the app does not have, and may replace
only `robots.txt` and `sitemap.xml`. A widget's script origin goes into `CSP_SCRIPT_SRC`, an iframe's into
`CSP_FRAME_SRC`.

## Security model

- **Everything behind a session.** `/api/*` answers `401` without a session or a guest seat; Socket.IO refuses the
  handshake. A guest reaches its own room only: its socket, `/api/account/me` and the files that room plays.
- **Media goes to the room only.** nginx asks the app (`/api/media/auth`) before every `/uploads/*` and
  `/media/library/*` file: an account may fetch uploads, a guest only what its room plays, a library file only a
  library member or someone in a room playing it. Paths are read strictly (no dot segments, no backslashes) and never
  resolved. Uploads are mp4 or webm only (a playlist would make every viewer fetch whatever it names) and are served
  with `nosniff` and a sandbox CSP.
- **Every socket event is untrusted**: the handshake must come from the app's own origin; events are rate-limited,
  shape-checked, tied to a room the socket joined, and the session is re-read
  on every `join-room`, so a signed-out socket is dropped.
- **Headers on every answer**: CSP (`default-src 'self'`, `frame-ancestors 'none'`, `form-action 'self'` and the
  OIDC issuer; media and connect for http(s) sources, frames for YouTube and Vimeo), `X-Frame-Options: DENY`,
  `nosniff`, a referrer policy, and a permissions policy that allows the microphone to this origin only.
  State-changing requests must carry the app's own `Origin`.
- **Secrets** come only from the environment (`apps/api/src/env.ts`) and are never logged; refresh tokens are
  encrypted at rest; a 5xx answer never carries the error text. Room passwords are hashed with scrypt; a guest seat
  is a random secret stored as a hash.
- **Containers** run as non-root users with every capability dropped and `no-new-privileges`; images are pinned by
  digest.

Reporting a vulnerability, the trust table and the known limits: [SECURITY.md](SECURITY.md).

## Development

Node 24, pnpm (via corepack), Docker. Setup, checks and the database tests: [CONTRIBUTING.md](CONTRIBUTING.md). The
code map, where new work starts and the invariants a change must keep: [AGENTS.md](AGENTS.md).

```bash
corepack enable && pnpm install
pnpm lint && pnpm typecheck && pnpm test && pnpm build
pnpm dev:api   # :3000, needs DATABASE_URL, SESSION_SECRET, ADMIN_TOKEN (and SECURE_COOKIE=false)
pnpm dev:web   # Vite on :5173, proxying the API
```

## Licence

MIT, see [LICENSE](LICENSE). Third-party notices: [NOTICE](NOTICE).
