How to install Nightly with Docker Compose or directly on a host, put it behind nginx, do the first run and upgrade it.

## Docker Compose

```sh
cp .env.example .env
docker compose up -d --build
docker compose ps
docker compose logs panel      # prints the generated admin password once
```

The panel listens on port 3010.

| Variable | Use |
| --- | --- |
| `NIGHTLY_PORT`, `NIGHTLY_BIND` | where the panel listens |
| `NIGHTLY_ADMIN_USER`, `NIGHTLY_ADMIN_PASSWORD` | choose the first admin |
| `NIGHTLY_CLICKHOUSE_PORT`, `NIGHTLY_CLICKHOUSE_BIND` | default `127.0.0.1:8123` |
| `NIGHTLY_CLICKHOUSE_PASSWORD` | ClickHouse password |
| `COMPOSE_PROJECT_NAME`, `NIGHTLY_PANEL_CONTAINER`, `NIGHTLY_CLICKHOUSE_CONTAINER` | run a second copy |
| `NIGHTLY_CGROUP_PARENT` | set `system.slice` if a capped slice makes health checks fail |

| Volume | Holds |
| --- | --- |
| `panel-data` (`/data`) | the database and files |
| `clickhouse-data` | usage and code history |

`docker compose down` keeps both volumes; `down -v` deletes them.

## Bare host

Needs Node 22 or newer and git.

```sh
npm install
npm run db:push
NIGHTLY_ADMIN_USER=admin NIGHTLY_ADMIN_PASSWORD='choose-one' npm run bootstrap
npm run build
npm start
```

### Keep it running

[`deploy/nightly-panel.service`](../deploy/nightly-panel.service) is a systemd user unit. Set `WorkingDirectory` and the npm path in it first.

```sh
cp deploy/nightly-panel.service ~/.config/systemd/user/
systemctl --user daemon-reload && systemctl --user enable --now nightly-panel
loginctl enable-linger $USER   # keep it running when logged out
```

[`scripts/restart-panel.sh`](../scripts/restart-panel.sh) restarts the Docker panel when `docker-compose.host.yml` is present, otherwise it restarts `npm start` and logs to `data/panel.log`. `--stop` stops it.

## Behind nginx

[`deploy/nginx/x-nightly.conf`](../deploy/nginx/x-nightly.conf) proxies port 80 to `127.0.0.1:3010`, with websocket upgrade, a 512 MB upload limit and a long read timeout. Set `server_name`, copy it to `sites-available`, link it, then `nginx -t` and reload. Use HTTPS outside your own network.

## First run

A new database is empty and paused.

1. Open `/login` and sign in.
2. Add the runner: `bin/nightly prompt set run.sh --file scripts/run.sh`, and a prompt for the work.
3. Add a schedule, choosing its provider and model if not Claude Code.
4. Switch **Nightly run** on in Workspace settings.
5. Optional: `bin/nightly project seed`, `bin/nightly project map`.
6. Optional: [nodes](nodes.md), ClickHouse and [usage ingest](usage.md).

The agent CLI you schedule must be installed and signed in for the user that runs it; see [providers.md](providers.md).

## Upgrade

```sh
# Bare host
git pull --ff-only && npm install && npx prisma generate && npm run build && scripts/restart-panel.sh
# Docker
git pull && docker compose up -d --build
```

Schema changes are additive and applied on start. With the systemd unit, use `systemctl --user restart nightly-panel` instead of the script.

## Upgrading an old single-user panel

[`scripts/migrate-live.sh`](../scripts/migrate-live.sh) `[--dry-run] [--db FILE] [--roots a:b]` backs up the database to `backup/` next to it, checks the backup, adds the new tables and roles, keeps the old login, seeds projects and fails if any row count drops. It can be run again. To undo, copy the backup over the database and delete its `-wal` and `-shm` files.
