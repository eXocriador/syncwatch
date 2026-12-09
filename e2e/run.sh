#!/usr/bin/env bash
# Playwright e2e against a stand of the BUILT image, signed in with a throwaway admin token, over plain http.
# Containers only, never against a production database.
#
#   DB_NETWORK=<docker network> e2e/run.sh <image> <env file with DATABASE_URL>
#
# DATABASE_URL points at an empty throwaway database that resolves on DB_NETWORK (the image's dbmate migrates it
# first; the stand creates users and sessions). For example:
#   docker network create e2e-db
#   docker run -d --name e2e-pg --network e2e-db -e POSTGRES_PASSWORD=test -e POSTGRES_DB=syncwatch_e2e postgres:17-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73
#   echo 'DATABASE_URL=postgresql://postgres:test@e2e-pg:5432/syncwatch_e2e?sslmode=disable' > /tmp/e2e.env
#   DB_NETWORK=e2e-db e2e/run.sh syncwatch /tmp/e2e.env
# KEEP=1 leaves the stand up (names printed) for manual cases. SHOTS_DIR=<dir> saves the screens of room.spec.ts there.
# RESULTS_DIR=<dir> receives Playwright's test-results (traces and page snapshots of failed tests).
#
# The browser joins the product container's network namespace (`--network container:`), so no proxy, DNS or
# host port.
set -euo pipefail

IMAGE="${1:?image, e.g. syncwatch}"
ENV_FILE="${2:?env file with DATABASE_URL (a database copy)}"
# Image version = @playwright/test in e2e/package.json, else the browsers do not match the library.
PLAYWRIGHT="mcr.microsoft.com/playwright:v1.64.0-noble"
HERE="$(cd "$(dirname "$0")" && pwd)"
TAG="syncwatch-e2e-$$"
# The docker network where the host of DATABASE_URL resolves.
DB_NETWORK="${DB_NETWORK:?DB_NETWORK: the docker network of the database}"
TOKEN="$(openssl rand -hex 24)"

db="$(sed -n 's/^DATABASE_URL=//p' "$ENV_FILE" | tail -1 | tr -d "\"'" | sed 's/?.*//; s|.*/||')"
[ -n "$db" ] || { echo "e2e/run.sh: no DATABASE_URL in $ENV_FILE" >&2; exit 2; }
[ "$db" != "syncwatch" ] || { echo "e2e/run.sh: $db looks like the production database — point DATABASE_URL at a copy" >&2; exit 2; }

cleanup() {
  [ "${KEEP:-0}" = 1 ] && { echo "stand kept: $TAG-web network $TAG"; return; }
  docker rm -f "$TAG-web" >/dev/null 2>&1 || true
  docker network rm "$TAG" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker run --rm --network "$DB_NETWORK" --env-file "$ENV_FILE" "$IMAGE" \
  dbmate --no-dump-schema -d db/migrations up >/dev/null

docker network create "$TAG" >/dev/null
docker run -d --name "$TAG-web" --network "$TAG" --env-file "$ENV_FILE" \
  -e AUTH_MODE=token -e ADMIN_TOKEN="$TOKEN" \
  -e SESSION_SECRET="$(openssl rand -base64 48)" -e SITE_URL=http://127.0.0.1:3000 -e SECURE_COOKIE=false \
  --tmpfs /app/uploads:uid=1000 "$IMAGE" >/dev/null
docker network connect "$DB_NETWORK" "$TAG-web"

for _ in $(seq 60); do
  docker exec "$TAG-web" node -e "fetch('http://127.0.0.1:3000/health/live').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))" 2>/dev/null && break
  sleep 1
done

docker run --rm --init --ipc=host \
  --network "container:$TAG-web" \
  -e BASE_URL=http://127.0.0.1:3000 -e ADMIN_TOKEN="$TOKEN" -e CI=1 ${SHOTS_DIR:+-e SHOTS_DIR=/shots -v "$SHOTS_DIR":/shots} \
  ${RESULTS_DIR:+-v "$RESULTS_DIR":/results} \
  -v "$HERE":/src:ro \
  "$PLAYWRIGHT" \
  bash -c 'cp -r /src /tmp/e2e && cd /tmp/e2e && npm ci --no-audit --no-fund || exit 1
    rc=0; npx playwright test || rc=$?
    if [ -d /results ] && [ -d test-results ]; then cp -r test-results/. /results/; fi
    exit $rc'
