# Security

## Reporting a vulnerability

Please report it privately through GitHub: **Security → Report a vulnerability** on this repository (private
vulnerability reporting). Do not open a public issue for it. Say what an attacker can do, from where, and how to
reproduce it; a proof of concept against your own deployment is welcome, never against someone else's.

You get an answer within a week. Fixes land on `main`; there are no maintained release branches.

## What syncwatch trusts and what it does not

| | trusted | not trusted |
|---|---|---|
| **People** | the admin (token mode) or whoever the OIDC provider lets in; `owner` / `admin` see every room and the library | guests (one room, by a link), every socket event, everyone without a session |
| **Machines** | the Postgres server; the OIDC provider's signed tokens; nginx in front (its `X-Original-URI` and, under `TRUST_PROXY`, `X-Forwarded-For`) | video URLs people paste, uploaded files, the pages of YouTube and Vimeo embeds, voice peers |
| **Network** | the internal network between app and Postgres | the public internet, including STUN and TURN traffic |

## What the design guarantees

- `/api/*` needs a server-side session (cookie `__Host-` prefixed, `HttpOnly`, `SameSite=Lax`, `Secure` unless
  `SECURE_COOKIE=false`) or, for a few routes, a guest seat; state-changing requests must carry the app's own
  `Origin` (judged by the route that matched, so a percent-encoded path is no way around it). A guest seat (cookie `syncwatch_guest`) is a random secret stored as a hash, valid for one room; it
  reaches that room's socket, `/api/account/me` and the files that room plays, and nothing else.
- Socket.IO refuses a handshake without a session or a seat, and one whose `Origin` is not the app's own. Every
  event is shape-checked and tied to a room the socket joined; chat is limited to 10 messages and every other room
  event to 60 per person in 10 seconds; `join-room` re-reads the session or seat, so a signed-out socket is dropped. A guest cannot change
  the room's video.
- Media (`/uploads/*`, `/media/library/*`) is served by nginx only after `/api/media/auth` says yes: uploads to any
  account and to a guest only what its room plays; a library file to a library member, or to someone in a room that
  plays it. A library file enters a room only from a library member. Paths are read strictly (no dot segments, no
  backslashes, no other hosts) and never resolved on disk. Uploads are mp4 or webm, streamed to disk with the size
  counted as it arrives (500 MB per file, 5 GB per account), and served with `nosniff` and a sandbox CSP.
- `SESSION_SECRET` and `ADMIN_TOKEN` must be at least 32 characters and not a placeholder, or the app does not
  start; OIDC mode refuses to start without issuer, client id and secret, or without a way to decide who gets in.
  Token sign-in allows five wrong tries a minute per client address.
- OIDC: authorization code flow with PKCE, state and nonce; ID tokens verified (EdDSA, RS256, ES256) against the
  provider's discovered keys, issuer and audience; a missing or unknown level claim is a refusal. Refresh tokens
  are encrypted at rest (AES-256-GCM). Provider-signed erase and export requests are off unless
  `OIDC_ACCOUNT_EVENTS` is set, and then need a single-use token signed with the provider's ID-token keys.
- Room passwords are hashed with scrypt; eight wrong tries per person and room in five minutes lock that pair out
  for a while, and guest joins are limited to twenty an hour per address.
- Secrets come only from the environment and are never logged. A 5xx answer carries a code, never the error text.
- Every response of the app carries a Content-Security-Policy (`default-src 'self'`, `object-src 'none'`,
  `frame-ancestors 'none'`, `form-action 'self'` and the OIDC issuer), `X-Frame-Options: DENY`,
  `X-Content-Type-Options: nosniff`, a referrer policy and a permissions policy (microphone for this origin only).
- TURN credentials are short-lived HMACs of `TURN_SECRET`, handed only to a socket in the room's voice. coturn
  relays UDP only, to public addresses only, with per-user and total quotas and a bandwidth cap.
- Images run as non-root users; compose drops every capability and sets `no-new-privileges`; base images are pinned
  by digest.

## Known limits

- **A pasted video URL is fetched by every viewer's browser.** The room's people see each other's choice of URL; a
  link to a tracking server reveals their addresses to it. Only members and guests of the room are affected, and the
  CSP keeps the page itself from loading scripts from there.
- **Voice is peer to peer.** Without TURN, peers see each other's IP addresses, and the public STUN servers
  (Cloudflare, Google; `apps/web/src/room/useVoice.ts`) see every participant's. With the `voice` profile, a relay
  on your host can be preferred, but the browser still tries direct paths.
- **Room state is in one process.** Playback, presence and the rate limits live in memory: a restart resets the
  limits, and the app is not meant to run as several replicas.
- **The token sign-in limit is per address.** Behind a proxy, set `TRUST_PROXY` to exactly the proxies in front;
  too high a value lets a client choose its own address through `X-Forwarded-For`.
- **Uploads are private data.** They are stored unencrypted on the uploads volume; any signed-in account may fetch
  any upload whose name it knows (names are random UUIDs).
- **`EXTENSIONS_DIR/head.html` runs as the app.** Whatever you put there is inserted into every app page; treat it
  as code you deploy.
