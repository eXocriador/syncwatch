# Contributing

Thanks for looking. Small, focused pull requests are the easiest to review; for anything larger, open an issue first
so we can agree on the shape. Security problems go through `SECURITY.md`, not an issue.

## Set up

Node 24 and pnpm through corepack; Docker for the images, the e2e run and a local Postgres.

```bash
corepack enable
pnpm install
npm ci --prefix e2e
```

`AGENTS.md` has the code map, where new work starts from, and the invariants a change must keep.

## Before you push

```bash
pnpm lint                                        # oxlint on every package, --deny-warnings
pnpm typecheck && npm run --prefix e2e typecheck
pnpm test
pnpm build
```

The database tests skip without Postgres. To run them, start a throwaway one and point `TEST_DATABASE_URL` at it;
each suite creates and drops its own database:

```bash
docker run -d --rm --name syncwatch-test-pg -e POSTGRES_PASSWORD=test -p 127.0.0.1:5432:5432 postgres:17-alpine
TEST_DATABASE_URL=postgresql://postgres:test@localhost:5432/postgres pnpm test
docker stop syncwatch-test-pg
```

A change to a screen or to sync also runs the e2e suite against a built image (`e2e/run.sh`, usage in its header):
token sign-in, a room with the sample clip, a guest following play, pause and seek, sockets. CI runs lint,
typecheck, the tests with Postgres, the build, a dependency audit, both image builds and the e2e suite on every
pull request.

## Style

- TypeScript `strict` everywhere; no `any` or `@ts-ignore`. A lint disable names its rule and says why on the line
  above.
- Settings only through `apps/api/src/env.ts`; no default that names a real host or provider.
- A socket event's shape lives in `packages/shared`, used by both the server and the room page.
- Tests describe behaviour (`refuses a guest outside its room`), one file next to the module it covers.
- Comments say why. English everywhere; example hosts are `example.com` or the `.example` TLD.
- A migration is a new file in `apps/api/db/migrations`; an applied one is never edited or renamed.
- New dependencies are rare and justified in the pull request: pnpm installs only versions public for 7 days and
  runs no install scripts except esbuild's (`pnpm-workspace.yaml`).

## Commits

One line, imperative, in English, no prefix: `Drop a guest whose link was turned off`. One logical change per
commit; the tree is green after each.

## Licence

By contributing you agree that your contribution is licensed under the MIT licence of this repository.
