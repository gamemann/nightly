Usage shows where your tokens go across agent CLIs, how long tasks take and how much GitHub API budget is left.

![Usage](screenshots/usage.png)

## Pages

| Page | Shows |
| --- | --- |
| `/usage` | totals (today, 7d, 30d, all), a stacked chart over time, breakdowns, drill-down to sessions, and findings with suggestions |
| `/usage/tasks` | count, median and p90 active minutes per task type, and totals per map or item |
| `/usage/github` | GitHub API budget and calls |

Breakdowns are by project, session, agent type, provider, model, skill, branch and tool.

## Providers

`nightly usage ingest` reads each CLI's own files. A provider that does not report tokens is marked as unavailable, not zero.

| Provider | Default location |
| --- | --- |
| `claude-code` | `~/.claude/projects` |
| `openai` (Codex) | `~/.codex/sessions` |
| `gemini` | `~/.gemini/tmp` |
| `qwen` | `~/.qwen/tmp`, `~/.qwen/projects` |
| `opencode` | `~/.local/share/opencode` (`opencode.db` or older message files) |

Add directories with `usageDirs` as `provider=dir`.

## Ingest

| Way | How |
| --- | --- |
| Command | `bin/nightly usage ingest [--full] [--dir D]` |
| Panel | Ingest now |
| HTTP | `POST /api/usage/ingest`, with a session or `Authorization: Bearer $NIGHTLY_USAGE_TOKEN` |
| Schedule | `usageAutoIngestMinutes` (0 = off) |
| From another host | `scripts/usage-ship.sh` on an hourly cron; ships counted rows, no text |

Ingest is incremental and counts each message once.

## Prices

Costs are estimates, not a bill. Built-in list prices cover common models and `ollama/` models count as local. Override with `usagePrices`, keyed `provider:model-substring`, `provider/*`, `model-substring` or `*`. A model with no price is listed as unpriced.

## Task time

![Task times](screenshots/usage-tasks.png)

`bin/nightly usage tasks [--days N]` prints the same. Active time leaves out waits and gaps longer than `usageIdleGapMin`. After changing the typing rules run `usage ingest --full`.

## GitHub API budget

![GitHub usage](screenshots/usage-github.png)

`bin/nightly gh status`, `gh calls` and `gh sample` read and record it. Settings `ghWarnPct` (20) and `ghMinLeft` (100) set the warning and the floor.

## Privacy

Only counts, ids, tool names, model, branch and a project label are stored. No prompt, message, file or tool-result text is kept. `usageProjectMode` is `basename`, `hash` or `none`.

## ClickHouse (optional)

The SQLite tables work on their own. For large histories mirror them to ClickHouse:

```sh
# start the clickhouse compose service (see install.md), then set usageChEnabled=true
bin/nightly usage ch-setup
bin/nightly usage ingest --resync
```

Settings: `usageChUrl`, `usageChDb`, `usageChUser`, and `usageChPasswordEnv`, which names the variable holding the password. The panel falls back to SQLite when ClickHouse does not answer. The `usage_*` tables are outside the Prisma schema.

## Claude plan limits

Claude only. The runner calls this before each run.

```sh
scripts/claude-usage.sh             # 5-hour and weekly windows
scripts/claude-usage.sh --json
scripts/claude-usage.sh --check 80 90   # exit 1 over, 2 unknown
```

Each call costs one tiny request. Exit 2 means unknown, not fine.

## Other settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `usagePollMin` | 8 | a repeated check within this many minutes counts as polling |
| `usageBigResultTokens` | 8000 | what counts as a big tool result |
| `usageIdleGapMin` | 10 | idle cut-off for task time |
