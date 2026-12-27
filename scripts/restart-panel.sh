#!/usr/bin/env bash
# Restart the web panel after a deploy (git merge, `npx prisma generate`, `npm run build`).
# The panel has no systemd unit on this box: it is `npm start` (next start, port 3010) owned by the user that checked the repo out
# (core). This script stops whatever listens on the port and starts a fresh `npm start` detached, logging to data/panel.log.
# Docker deploy (PH): scheduled runs live inside the panel container, so recreating it kills them; this refuses while one is running.
# Host deploy: runs are detached processes and keep going. Always deploy through this script, never `docker compose up` by hand.
#   scripts/restart-panel.sh            restart
#   scripts/restart-panel.sh --stop     stop only
# Env: NIGHTLY_PORT (default 3010), NIGHTLY_DOCKER=none (force the host path). Run it as the owner of the checkout; from another user it re-executes itself via sudo -u <owner>.
set -euo pipefail
cd "$(dirname "$0")/.."
PORT="${NIGHTLY_PORT:-3010}"
OWNER_USER="$(stat -c %U .)"
if [ "$(id -un)" != "$OWNER_USER" ]; then exec sudo -u "$OWNER_USER" "$0" "$@"; fi

# Docker is the default deploy path (docker-compose.host.yml present). The checkout owner is usually not in the docker group
# (core on PH), so the rebuild goes through `sudo -n docker`. Never fall through to the host `npm start` branch below on
# a Docker box: it kills the container's next-server, finds no build, and Docker restarts the OLD image, so the deploy
# silently ships nothing (2026-11-30). NIGHTLY_DOCKER=none forces the host path on a box without Docker.
DOCKER=()
if [ "${NIGHTLY_DOCKER:-}" != "none" ] && command -v docker >/dev/null 2>&1; then
    if docker info >/dev/null 2>&1; then DOCKER=(docker)
    elif sudo -n docker info >/dev/null 2>&1; then DOCKER=(sudo -n docker); fi
fi
if [ "${NIGHTLY_DOCKER:-}" != "none" ] && [ -f docker-compose.host.yml ] && [ "${#DOCKER[@]}" -eq 0 ]; then
    echo "restart-panel: this checkout deploys through Docker (docker-compose.host.yml) but neither 'docker' nor 'sudo -n docker' works for $(id -un). Refusing to fall back to npm start: it would leave the OLD image running. Give $(id -un) docker access (sudo), or set NIGHTLY_DOCKER=none." >&2
    exit 1
fi
if [ "${#DOCKER[@]}" -gt 0 ] && "${DOCKER[@]}" inspect nightly-panel >/dev/null 2>&1; then
    COMPOSE=("${DOCKER[@]}" compose -f docker-compose.yml -f docker-compose.host.yml)
    # The Windows station listener (docs/station.md) is part of the deploy once .env configures it.
    services=(panel)
    grep -qs '^NIGHTLY_STATION_BIND=.' .env && services+=(station)
    if [ "${1:-}" = "--stop" ]; then "${COMPOSE[@]}" stop "${services[@]}"; exit 0; fi
    # Recreating the container kills every run the panel spawned (they show as "Runner process died", 2026-12-01: 7 jobs).
    # Refuse while a run is in progress; RESTART_FORCE=1 overrides.
    if [ "${RESTART_FORCE:-0}" != 1 ] && [ "${1:-}" != "--stop" ] && bin/nightly run list 2>/dev/null | grep ' running ' >/dev/null; then
        echo "restart-panel: scheduled runs are in progress (nightly run list); a restart would kill them. Wait, or RESTART_FORCE=1." >&2; exit 1
    fi
    before="$("${DOCKER[@]}" inspect -f '{{.Image}}' nightly-panel)"
    "${COMPOSE[@]}" up -d --build --no-deps "${services[@]}" || { echo "restart-panel: docker compose build/up FAILED; the old panel is still running" >&2; exit 1; }
    after="$("${DOCKER[@]}" inspect -f '{{.Image}}' nightly-panel)"
    if [ "$before" != "$after" ]; then echo "new image ${after:0:19}"; else echo "image unchanged (no source change since the last build)"; fi
    for _ in $(seq 1 120); do
        if curl -fsS -o /dev/null "http://127.0.0.1:${NIGHTLY_PORT:-3010}/login"; then echo "panel (docker) up on :${NIGHTLY_PORT:-3010}"; exit 0; fi
        sleep 2
    done
    echo "panel container did not answer; docker logs nightly-panel" >&2; exit 1
fi

pid="$(ss -ltnpH "sport = :$PORT" 2>/dev/null | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2 || true)"
if [ -n "$pid" ]; then
    echo "stopping panel pid $pid"
    kill "$pid"
    for _ in $(seq 1 30); do kill -0 "$pid" 2>/dev/null || break; sleep 1; done
    kill -0 "$pid" 2>/dev/null && { echo "pid $pid ignored SIGTERM, killing"; kill -9 "$pid"; sleep 1; }
fi
[ "${1:-}" = "--stop" ] && exit 0

mkdir -p data
nohup setsid npm start >> data/panel.log 2>&1 < /dev/null &
for _ in $(seq 1 30); do
    if curl -fsS -o /dev/null "http://127.0.0.1:$PORT/"; then echo "panel up on :$PORT (log data/panel.log)"; exit 0; fi
    sleep 1
done
echo "panel did not answer on :$PORT within 30 s; see data/panel.log" >&2
exit 1
