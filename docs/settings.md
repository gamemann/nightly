Settings come from two places: environment variables in `.env`, read by the CLI and panel, and database settings changed on the Settings page or with `nightly set-setting KEY VALUE`.

Read one with `nightly get KEY`. `0` means unlimited, a bad value fails loudly, and host names belong in the database, not the repository.

![Settings](screenshots/admin-settings.png)

## Runner environment

The unattended runner (`scripts/run.sh`) reads these.

| Variable | Default | What it does |
| --- | --- | --- |
| `NIGHTLY_WORKSPACE` | parent of this repository | directory of Git repositories the runs work in |
| `NIGHTLY_REQUIRED_TOOLS` | `git node npm` | warn in the run log when missing |
| `NIGHTLY_IDLE_MINUTES` | `90` | leave a repository edited this recently alone |
| `NIGHTLY_REPO_DEPTH` | `3` | how deep to look for repositories |
| `NIGHTLY_USAGE_SCRIPT` | `scripts/claude-usage.sh` | plan usage check (Claude only); `off` disables |
| `NIGHTLY_SCOPE_HOOK` | none | executable whose output is added to every prompt |
| `NIGHTLY_<CLI>_BIN`, `NIGHTLY_<CLI>_ARGS` | the CLI's name, none | binary and extra arguments per agent CLI, see [providers.md](providers.md) |
| `NIGHTLY_CMD_<PROVIDER>` | none | replace a provider's command line |
| `NIGHTLY_SKIP_PERMISSIONS` | `1` | `0` keeps the CLI's permission prompts, which an unattended run cannot answer |
| `CLAUDE_ACCOUNTS`, `CLAUDE_ACCOUNT` | none | Claude multi-account selection (`nightly account`) |
| `NIGHTLY_OFFLOAD_HOST`, `NIGHTLY_OFFLOAD_KEY` | none | machine touched over ssh before and after a run |

> [!WARNING]
> By default the runner skips the agent CLI's permission prompts, so the agent can run any command as your user in the workspace. Only point it at repositories and machines you are willing to let an agent change.

## Panel and CLI environment

| Variable | Default | What it does |
| --- | --- | --- |
| `NIGHTLY_DB` | `data/nightly.db` | the SQLite file |
| `NIGHTLY_SCHEDULER` | on | `off` disables the panel's scheduler (use cron) |
| `NIGHTLY_DEV_ORIGINS` | none | host names you open the dev panel from |
| `NIGHTLY_OWNER` | `owner` | your name on the board; set before building the panel |
| `NIGHTLY_PUBLIC_URL` | `http://<hostname>:3010` | base URL printed for attachments |
| `NIGHTLY_ADMIN_USER`, `NIGHTLY_ADMIN_PASSWORD` | `admin`, generated | first admin on a fresh database |
| `NIGHTLY_MEDIA` | `archive/screenshots` | screenshots, served at `/media/` |
| `NIGHTLY_ATTACH` | `data/attachments` | item attachments and QA images |
| `NIGHTLY_REVIEWS` | `data/reviews` | review media |
| `NIGHTLY_ICON_DIR` | `data/icons` | project icons |
| `NIGHTLY_ASSETS_DIR` | `data/rsi-assets` | asset audit output; overrides `rsiAuditDir` |
| `NIGHTLY_RSI_AUDIT` | none | audit script; the setting `rsiAuditScript` wins |
| `NIGHTLY_NO_AUTO_THUMBS` | unset | `1` stops automatic thumbnails |
| `NIGHTLY_SCC` | none | path of `scc` for lines of code |
| `NIGHTLY_PERF_TOKEN`, `NIGHTLY_USAGE_TOKEN` | none | ingest tokens |
| `NIGHTLY_USAGE_DIRS`, `NIGHTLY_USAGE_HOSTS` | see [usage.md](usage.md) | transcript directories and other machines to scan |
| `NIGHTLY_CLICKHOUSE_PASSWORD` | dev default | ClickHouse password |
| `QA_URL`, `QA_USER`, `QA_PASSWORD` | none | used by `scripts/qa-post.sh` and `scripts/review-post.sh` |
| `HEAVY_SSH_KEY`, `HEAVY_BUDGETS` | see `scripts/heavy/README.md` | the heavy job queue |
| `DOCS_CLAIMS_DIR`, `DOCS_CLAIMS_REMOTE_PREFIX`, `DOCS_CLAIMS_REMOTE_HOST` | `~/docs-site`, none | `bin/docs-claims`, for an external docs site |

Docker-only variables are in [install.md](install.md#docker-compose); station variables are in [station.md](station.md#the-listener).

## Database settings

### Scheduler, runner and accounts

| Setting | Default | Meaning |
| --- | --- | --- |
| `doRun` | false | master switch for schedules; Run now ignores it |
| `runner` | none | runner script when a schedule is not the `run.sh` prompt |
| `usageMaxFiveHour`, `usageMaxWeekly` | 80, 90 | stop starting runs above this plan usage percent (Claude) |
| `accountMaxFiveHour`, `accountMaxWeekly` | 90, 98 | skip a Claude account above this percent |
| `spillMaxRestarts` | 3 | restarts after hitting a limit |
| `jobMaxWaitS` | 1200 | seconds a job may queue for a `heavy` slot |

### Queue

| Setting | Default | Meaning |
| --- | --- | --- |
| `filerMaxItemsPerRun` | 5 | new items one automated filer may add per run |
| `reviewAgeDays` | 7 | `nightly brief` lists older untouched reviews first |
| `captureCloseKeys` | `(^\|-)footage-` | items matching need capture and pack note lines before `done`; `off` disables |

### Feature areas

| Settings | Documented in |
| --- | --- |
| `perf*` | [perf.md](perf.md#settings) |
| `rsiRefreshHours`, `rsiAudit*`, `rsiTiers`, `rsiStaleDays`, `rsiCensusDir`, `rsiMeshBudget`, `rsiAlphaBoxBudget` | [assets.md](assets.md#audit) |
| `usageDirs`, `usageProjectMode`, `usageAutoIngestMinutes`, `usagePrices`, `usageCh*` and others | [usage.md](usage.md) |
| `transcriptDirs`, `transcriptsIdleMinutes`, `transcriptsDefaultUser` | [transcripts.md](transcripts.md) |
| `mapConverterPath`, `mapCompiler`, `mapOriginalRoots` | [map-converter.md](map-converter.md#settings) |

### Other

| Setting | Default | Meaning |
| --- | --- | --- |
| `projectRoots` | none | colon-separated repository roots for `project seed` |
| `sccPath`, `locRefreshHours` | none, 24 | lines-of-code counter and refresh |
| `releasesRoots` | none | repositories whose tags `releases sync` imports |
| `webProbeTargets` | none | web check targets |
| `contentWeaponPacks`, `contentScanSeconds` | none, 30 | weapon packs and scan interval |
| `agentLeftHours`, `agentSourceCmd`, `agentSourceFile` | 12, none, none | stale agents and the unregistered-agent source |
| `uploadMaxMb`, `uploadMaxMb.<type>` | see Settings page | upload size limits |
| `ciTtlMin` | 10 | cache time for CI runs |
