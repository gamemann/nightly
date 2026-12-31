Nightly is a web panel, a command line and a runner around one database, with optional nodes, stations and ClickHouse.

## Parts

| Part | What it does | Code |
| --- | --- | --- |
| Panel | Next.js App Router, tRPC, Tailwind | `src/` |
| Command line | Node scripts on `node:sqlite` | `bin/nightly`, `lib/` |
| Scheduler and runner | starts due schedules and records runs | `src/server/scheduler.ts`, `lib/runner.mjs`, `scripts/run.sh` |
| Orchestra | agent teams, coordinator and workers | `lib/orchestra*.mjs`, `bin/orchestra*.mjs` |
| Node daemon | runs jobs on other machines | `lib/node-*.mjs`, see [nodes.md](nodes.md) |
| Station listener | accepts machines that dial in | `lib/station-*.mjs`, see [station.md](station.md) |
| Database | SQLite, schema in `prisma/schema.prisma` | `data/nightly.db` |
| ClickHouse | optional usage and code history | `deploy/clickhouse/schema.sql` |

```
browser ── panel (tRPC, Prisma) ──┐
nightly CLI ──────────────────────┼── SQLite ── ClickHouse (optional)
scheduler / cron ── runner ── agent CLI
                      └── nodes and stations
```

## Data access

| Rule | Detail |
| --- | --- |
| The panel | uses Prisma |
| The CLI | uses `node:sqlite` in `lib/` |
| Runs | started by the scheduler or CLI through `lib/runner.mjs` |
| Usage tables | `usage_*` are created outside the Prisma schema |
| Schema changes | additive, applied on start by `lib/bootstrap.mjs` |
| Secrets | database connections store a `secretRef`; node tokens are stored as SHA-256 |

## Main tables

| Area | Tables |
| --- | --- |
| Work | Item, Note, ItemProject, Release |
| Automation | Run, Schedule, Prompt, PromptVersion, Setting |
| Agents | Agent, Claim, Message, Transcript, TranscriptMessage, TranscriptRun |
| Orchestra | OrchestraRun, OrchestraTemplate, OrchestraWorker |
| Projects | Project, Folder, ProjectAccess, ProjectPack, LocStat |
| Users | User, Role, UserRole, PermissionGrant, Session |
| Infrastructure | Node, NodeUser, NodeLink, NodeJob, BuildConfig, DbConnection |
| Game tools | `Asset*`, `Rsi*`, `Perf*`, CrashGroup, `Web*`, Playtest, ContentStat, QaRun, Annotation |

## Layout

| Path | Contents |
| --- | --- |
| `bin/` | command line and service entry points |
| `lib/` | shared logic and its tests (`*.test.mjs`) |
| `src/app/` | pages and API routes |
| `src/server/` | tRPC routers and server-only code |
| `src/components/` | UI |
| `scripts/` | runner, helpers, check and report scripts |
| `deploy/`, `install/` | service units, nginx, ClickHouse, node installer |
| `data/` | database and files (not in git) |

## Checks

Type check, production build and tests are the `typecheck`, `build` and `test` scripts in `package.json`. Run `npx prisma generate` after a schema change.
