# syncwatch-turn: coturn for room voice (compose profile `voice`). Runs as nobody; host network, so
# turnserver.conf binds the public address only.
# 4.19.0: 4.18.0-trixie carried 118 fixable HIGH/CRITICAL Debian packages (libevent, libpq, perl), 4.19.0 none.
FROM coturn/coturn:4.19.2-trixie@sha256:ccdbc51e6f072130b0fc9eebda21f8d026d0a25581746c52557e887818011a3f
# The binary carries cap_net_bind_service as a file capability; exec under cap_drop ALL and
# no-new-privileges refuses it. 3478 needs no privilege, so a plain copy without xattrs.
USER root
# Debian fixes newer than the base tag.
RUN apt-get update && apt-get upgrade -y --no-install-recommends && rm -rf /var/lib/apt/lists/*
RUN cp /usr/bin/turnserver /usr/local/bin/turnserver.plain && mv /usr/local/bin/turnserver.plain /usr/bin/turnserver
COPY --chmod=444 turnserver.conf /etc/coturn/turnserver.conf
COPY --chmod=555 entrypoint.sh /usr/local/bin/syncwatch-turn
# No /health route here; a build may pass its commit as APP_VERSION, so `docker inspect` tells which build runs.
# Last layers: the ones above stay cached.
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION
USER nobody:nogroup
HEALTHCHECK --interval=30s --timeout=5s --retries=5 --start-period=10s --start-interval=2s \
  CMD turnutils_stunclient -p 3478 "$TURN_PUBLIC_IP" >/dev/null || exit 1
ENTRYPOINT ["/usr/local/bin/syncwatch-turn"]
