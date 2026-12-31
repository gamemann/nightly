The `nightly` command line reads and writes the same database as the panel. This page lists every command, taken from `bin/nightly help`.

## Basics

| Point | Detail |
| --- | --- |
| Run it | `bin/nightly <command>` from any directory |
| Machine output | every command takes `--json` |
| Database | `NIGHTLY_DB`, or the default under `data/`; `help` prints the path on its first line |
| Remote database | when `/etc/nightly/remote.env` exists, commands run on that host over ssh; `NIGHTLY_LOCAL=1` forces local |
| Time limit | calls are stopped after 60 s; scans, audits and file jobs get up to an hour |

![The command line](screenshots/cli.png)

## Items

Queue items, notes, attachments, reviews and recurring checks. `--done-when` is required for tasks and issues.

```text
list [--status a,b] [--kind a,b] [--all]      open items (or --all), by status then priority
show <key>                                    full body + notes
add --title T [--key K] [--kind task|issue|check|study] [--body B | --body-file F | stdin]
    [--repos a,b | --project slug,slug] --done-when .. (required for task, issue) [--status S] [--cadence C]
    [--priority N | --top | --after KEY] [--by <owner>|nightly|session (owner = NIGHTLY_OWNER)]
set <key> [--status S] [--priority N | --top | --after KEY] [--title ..] [--body B | --body-file F]
    [--repos .. | --project slug,slug (one or more projects)] [--done-when ..] [--kind ..] [--cadence ..]
attach <key> <file.png|jpg> [--note ..] [--by ..]   store a screenshot on the item (max 1280 px wide, 2 MB, last 20 kept)
attachments [--item KEY] [--json]            every screenshot on every item, newest first
review new "TITLE" [--key K] | list | show KEY | open KEY | media KEY WEAPON FILE --slot filmstrip|clip|audio|image|screenshot [--variant before|after] [--label L] [--licence ..] [--source URL] [--title T] [--waveform W.png] [--look TEXT] [--metrics JSON] | verdict KEY WEAPON good|wrong [--note ..]
    a review item (kind review): per-weapon filmstrips/clips/audio and the verdict; open lists the weapons not yet good, with notes (--json)
note <key> [--run ID] [--by nightly] <text | --file F | stdin>
checks [--due]                                recurring checks (and which are due)
checked <key> [--note ..] [--run ID]          stamp a check's lastRunAt
```

## Runs

```text
run start | run finish <id> --status ok|failed|skipped --summary S [--report-file F] [--turns N] [--minutes N]
run list | run show <id> | run stop <id>
run close-stale --status ok|failed [--report-file F]   close runs still 'running' whose process is gone
```

## Prompts and schedules

```text
prompt list | show <name> | history <name>    the agent's prompts and the runner script (show prints the body)
prompt set <name> [--file F | stdin] [--note N] [--by B] [--kind prompt|script]
prompt rename <old> <new> [--kind script]     keep history and schedule links; a script is a job (no agent)
schedule list                                 when the runner starts
schedule add <name> --cron "m h d M w" --prompt <name> [--disable]   create or update a schedule (a job is a script prompt)
tick [--dry-run]                              crontab, every minute: fire the schedules due now
start <schedule-id|name>                      fire one schedule now (ignores doRun); prints the run id
```

## Agent board

Claims on repositories and messages between agents. See [automation.md](automation.md#agent-board).

```text
agent join <name> [--task T] [--repos a,b] [--kind session|nightly] [--run ID]
agent claim <name> <scope...> [--note N] [--force] [--item KEY] [--why W]
    exit 3 if a live agent holds an overlapping scope.
    scope = path, or <repo-claim>:<path-or-glob> (myhost:org/repo:scripts/**); a bare repo = whole repo
    Relaunch guard, on an agent's first claim: its item (--item, or an item key in its task) must not have another
    live agent, and the last agent on it must have left a commit sha (messages, leave note or item notes); else exit 4
    with that agent's stop note, unless --why says what changed (posted to the board).
agent release <name> [<scope...>]              (no path = all of them)
agent say <name> [--to AGENT] <text | stdin>
agent inbox <name> [--peek]                   messages for you since you last looked
agent board                                   who is live, what they hold, recent messages
agent leave <name> [--note N]                 releases everything
agent heartbeat <name> [--task T] [--kind K] [--repos a,b] [--leave]   register-or-refresh from any runner (HTTP: POST /api/agents/heartbeat)
agent sweep | running                         retire agents silent past the agentLeftHours setting (12h) | list running agents that never registered
                                              (settings agentSourceCmd = a command, or agentSourceFile = a file; JSON array or "name task" lines)
```

## Conversations

Start, send and stop run Claude Code only. See [providers.md](providers.md).

```text
transcript list [--q S] [--limit N] [--all] [--as USER]   Claude Code conversations, newest first (--all adds subagent threads)
transcript show <id|session> [--tail N] [--full] [--json]   print a conversation (default: the last 20 entries)
transcript start --prompt P [--cwd DIR] [--model M] [--effort E] [--mode default|acceptEdits|plan|auto|bypass] [--resume ID] [--fork] [--as USER] [--wait] [--user-id N]
                                              start claude (subscription login, sudo -u USER when it is not you); --wait prints the answer
transcript send <id|session> <text|-> [--wait]   continue a conversation: into its live run, else a new --resume run
transcript stop <id|run> [--interrupt]        stop the run (or only interrupt the current turn)
transcript runs [--all]                       claude processes started from here
transcript agents [--json]                    subagent threads with their parent and tool/token totals
transcript ingest [--dir D]                   refresh the index from the session files (read-only; tick does this too)
```

## Usage

See [usage.md](usage.md).

```text
usage ingest [--full] [--dir D] [--no-ch] [--resync]   read Claude Code transcripts (usageDirs setting, default ~/.claude/projects) into the usage tables; pushes to ClickHouse when enabled
usage export [--since ISO|VER]                rows (no text) as JSON lines, last line is the watermark   usage import [--no-ch]   upsert such lines from stdin
usage summary [--days N] [--source ch]        tokens and estimated cost today/7d/30d/all
usage top <project|session|agent_type|model|skill|tool|branch> [--days N] [--limit N] [--source ch]   biggest consumers
usage cost [--days N]                         estimated cost by model     usage insights [--days N]   where the tokens go, with suggestions
usage status | usage ch-setup                 what is configured / create the ClickHouse database and tables (never prints the password)
```

## Assets and RSI

See [assets.md](assets.md).

```text
assets event-attach                           re-resolve every audited row's event sounds (event tables, class tables, stock folder) without a new audit
assets anim-attach                            fill baked animation rows from each model's .anim.json sidecar
assets migrate                                create the assets (RSI) table (backs up the database to data/backup/ first)
assets source add <name> --root DIR [--type pack|game] [--models GLOBS] [--textures GLOBS] [--sounds GLOBS] [--exclude DIRS] [--default-kind K] [--sound-kinds K,K] [--sound-match id-prefix|all|none] [--config JSON]
assets source list|show <name>|set <name> [same flags, --disable|--enable]|rm <name> [--purge]|scan [name...]   asset sources (packs, games), stored in the database
assets kind list|set <key> [--label L] [--sort N] [--match REGEX] [--budget JSON]|rm <key>   asset kinds and their audit budgets
assets config [--all]                         (--all keeps sources whose root is missing on this host) print the rsi-config/1 JSON (sources, kinds, tiers) the audit tool reads
assets scan-ingest <file|->                   store the map entries scripts/assets-scan-export.mjs scanned on the audit host (job rsi-audit.sh)
assets originals [pack..] [--check]           maps with their original (source BSP), and the materials and models each still misses (--check: exit 1 on a gap)
assets originals-ingest <plan|->              attach the originals scripts/map-originals.sh built to their maps
assets scan [name...]                         list every asset of the enabled sources by scanning their directories (never overwrites audited rows)
assets coverage [pack...] [--reclassify] [--json]   (--reclassify first applies the sources' kindRules to existing rows) recompute and show, per pack and kind, which of model/texture/sound/anim/icon/licence is ok, placeholder, stale or missing
assets rate <ref> <1-100> [--note TEXT]       the owner's score for one asset (kept as history)
assets ratings [ref]                          one asset's rating history, or every rated asset, worst first
assets captures [list|plan <game>|attach]     in-game view model captures: counts per pack, weapons to (re)capture, attach the capture folders; scripts/assets-captures.sh records them from a checkout, scripts/assets-captures-release.sh from a game's latest release (its header lists the settings)
assets ingest <audit.json|-> [--require-token|--token-only]   load rsi_asset_audit.py output (schema rsi-assets/2); token = NIGHTLY_PERF_TOKEN
assets list [--pack P] [--kind K] [--game G] [--flag CODE] [--min-score N] [--max-score N] [--verdict good|wrong|unverified] [--q TEXT] [--json]
assets verdict ID|pack/asset --file verdict.json | --state good|wrong|clear [--note T]   (or --file alone: the file names its asset/assets/map/maps [+pack])  record a visual-judge verdict (wrong: score 0; none: unverified)
assets verdicts sync                     pull the newest review-item verdicts (nightly review verdict) into the asset rows
assets show <id|pack/weapon_id|weapon_id> [--json]     model, textures, animations, sounds, flags, score
rsi ingest <audit.json|-> --tier T [--last]   one tier of an audit run made on another host (job rsi-audit.sh); --last ingests the rows and files the fix items
assets snapshot <file|->                      store the root snapshots scripts/assets-snapshot.mjs made on the audit host (body rules, licences, icons, weapon sounds); the panel has no checkouts
assets refresh                                run rsi_asset_audit.py for every texture tier (setting rsiTiers), ingest and sync findings (tick does this every rsiRefreshHours)
rsi board [--domain D --code C --pack P --tier T --limit N] [--assets|--flat]   the RSI board grouped by root cause (domain, flag, pack) with asset counts; --assets lists the findings behind them; --flat = raw counts
rsi reconcile [--dry-run]                     close findings whose asset, map or perf metric now passes or is gone (history kept)
rsi sync|refresh                              sync = stale/duplicate/blocked pass (auto-closes non-owner stale items); refresh = audit + sync
rsi flag list|set <match> [--domain D] [--action TEXT] [--label TEXT] [--sort N]|rm <match>   audit flag rules (regex over the flag code): board domain and next action
assets thumbs [id...] [--force] [--missing] [--limit N] [--wait]   (re)generate the 128x96 webp thumbnails (textures downscaled, models rendered in software, cached beside the audit data, regenerated when the file hash changes); runs detached unless --wait
assets history [--pack P] [--limit N] [--json]   audit trend: one row per pack per ingest (oldest first; the history keeps counts and average score per pack, not per kind)
assets summary                                per-pack counts and average score
assets upload <file> [--type model|texture|sound|animation|map|other] [--pack P] [--name N] [--note T] [--project SLUG] [--by USER] [--no-scan]   store an asset (validated, size limits from settings uploadMaxMb[.type], 0 = unlimited), convert if needed, scan
assets uploads [--pack P] [--type T]          list uploaded files
```

## Maps

See [map-converter.md](map-converter.md).

```text
maps list [--pack P] [--q TEXT]               converted maps (name, pack, triangles, spawns)
maps upload <file> [--bin FILE] [--pack P] [--name N] [--note T] [--by USER]   add a map: GameSpice manifest .json (+ --bin), BSP, VMF, Quake .map, glb, obj; converted to a GameSpice map and scanned
map-convert <file> --to <fmt> [--bin FILE] [--project SLUG] [--by USER] [--wait] [--json]   convert a map (bsp, vmf, quake-map, gs-map, glb, obj, ...) as a job; prints the job id (--wait runs it here; --bin: a gs-map manifest's geometry when not beside it)
map-convert --jobs [--project SLUG] | --job <id> | --formats | --run-job <id>   list jobs, show one, list the registered converters and what is unavailable, or run a queued job (the panel does this detached)
```

## Performance

See [perf.md](perf.md).

```text
perf migrate                                  create/upgrade the perf tables (backs up the database to data/backup/ first)
perf token add --name N [--game G]            ingest token for one runner/game; the secret is printed once, only its hash is kept
perf token list | perf token revoke NAME      (HTTP ingest needs "Authorization: Bearer <token>" once a token exists)
perf gate --game X [--run ID|latest|COMMIT] [--no-budgets] [--no-baseline] [--noise-pct N]   pass/fail vs budgets and the noise-aware baseline; exit 0 pass, 1 fail, 2 no run
perf report <runId> [--out DIR] [--png]       per-run perf report: markdown + svg (+ png via headless chromium) for READMEs/PRs
perf diff <runA> <runB> [--out DIR] [--png]   differential flame graph (red = slower in B, green = faster) + the biggest changes
perf shot add --run ID FILE.png [--name N] | perf shot list --run ID    screenshots attached to a run
perf rsi [--game X]                           findings with state found -> fixed -> remeasured and the before/after delta
perf game add --id X --name N [--repo R] [--repo-path DIR] [--engine godot] [--platforms native,web] [--owner O]
    [--budget "frame_ms_p95<=33@platform=native,role=client,map=arena,bots=4"]... [--routing JSON] [--addons JSON]
perf game set --id X [same flags; --budgets JSON replaces the list] | perf game list | perf game show X
perf ingest <report.json|.folded|.txt|-> --game X [--platform native|web] [--role client|server] [--map M] [--bots N]
    [--commit SHA] [--gpu S] [--resolution WxH] [--label L] [--register] [--no-findings] [--folded FILE]   (a v1 report plus its .folded gives the icicle view)
perf run --game X [--platform native|web] [--role client|server] [--map M] [--bots N] [--dry-run]   runs tools/perf.sh, ingests
perf nightly [--game X] [--dry-run]            the scheduled run: every routing entry of every enabled game
perf runs [--game X] [--limit N] | perf compare <runA> <runB> | perf findings [--game X]
perf finding add --game X --metric M [--item KEY | --title T]   link a perf finding to a queue item
```

## Health feeds

See [health-feeds.md](health-feeds.md).

```text
crash list|add|edit|delete|summary|set|scan [--from FILE|-] [--game G] [--signature S] [--version V] [--platform P] [--count N] [--status open|fixed|ignored]
crash scan [--logs DIR,DIR] [--no-journal] [--since 90d]   import engine crash dumps and OOM kills as absolute counts (idempotent; run as the user owning the logs)
web (alias webcheck) list|add|edit|delete|budget|probe|summary --game G --metric M [--value N] [--max N --unit U] [--url U] [--commit C]     bundle size, web vitals, uptime as budgeted series
playtest record --game G --from-soak <file|-> [--mode M] [--build B] [--strict: exit 1 fail or crash, 2 no report] | --map M --bots N --duration_s S --result pass|fail --crashes N --avg_fps F   post one unattended bot run (tester bots); idempotent
playtest import-perf                          every perf run with bots becomes a bot playtest (history; idempotent)
playtest list|add|edit|delete|summary --game G [--build B] [--tester T] [--rating 1-5] [--tags a,b] [--text T]
content scan [--packs game=dir,...]            read the weapon definitions of each game's weapon pack (setting contentWeaponPacks) into stats: damage, max_range, spread, magazine, fire_rate_rpm; bands are never invented
content list|add|edit|delete|summary --game G --name N --metric M --value V [--category C] [--min N] [--max N]     balance stats; outside [min,max] opens a finding
feed add <kind> <file|->                      ingest one JSON record or an array (HTTP: POST /api/ingest/<kind> with Authorization: Bearer <perf token>)
gates sync --kind perf|visual|netchaos --game G [--file qa.json|-]    open/close one RSI finding per failing check of a gate result
```

## Releases, CI and GitHub

```text
releases list|add|deploy [--repo R] [--version V] [--channel C] [--ci passing|failing|pending] [--to ENV] [--changelog T] [--rollback V] [--game G]
releases set --repo R --version V [--channel C] [--changelog T] [--ci S] [--rollback V] [--game G] [--commit SHA] [--at DATE]   edit a release (the panel's Edit)
releases undeploy --repo R --version V --from ENV    remove an environment from a release     releases rm --repo R --version V [--channel C]   delete a record
releases sync [--no-ci]                       import v*.*.* tags of every repo under setting releasesRoots (default gamedev ~/godot and core ~/projects) and fill CI from GitHub; idempotent, never touches deployedTo (the Releases schedule runs it hourly)
<kind> edit <id> [--field value ...]           change fields of one row (ids come from list); <kind> delete <id>   remove it. Same functions as the panel's Edit / Delete.
gh status | calls [--limit N] | sample                 GitHub API budget: remaining per bucket (core/search/graphql), reset times, the recorded calls; sample stores a point (tick does hourly)
ci sync [--repo owner/name] [--force] | list [--repo R] [--status S] | rerun|cancel <owner/name> <run_id>   CI workflows/runs: Forgejo first, GitHub (rate-limited via the gh wrapper) otherwise; cached (setting ciTtlMin)
```

## Checks

```text
check scripts | add|edit <name> [--script chk-x.sh] [--args A] [--interval MIN] [--disable] [--item KEY] [--note T] | rm <name> | run <name> | runs [name] | due <item-key>   scripts/chk-*.sh checks with schedule; due = run an item check now
```

## Users, roles and projects

```text
user list | show U | add U [--name N] [--roles a,b] [--password-stdin | --password P] | set U [--name N] [--roles a,b] [--password-stdin | --password P] [--disable | --enable] | rm U
    panel logins (scrypt); no password given = a random one printed once; disabling or a new password ends the user's sessions; the last enabled admin cannot be removed
user perms U                                  the user's effective permissions (role grants + user allow/deny)
role list | add NAME [--description D] [--grants a,b] | rm NAME | grant role:NAME|user:U PERM [allow|deny|revoke] | perms
    roles admin (everything) and user are builtin; PERM is a key from `role perms` or a wildcard like tools.* (deny wins; roles only allow)
folder list | add NAME [--parent ID|PATH] [--sort N] | set ID|PATH [--name N] [--parent ID|PATH|-] [--sort N] | rm ID|PATH
project list [--type website|game|game-addon] [--folder ID|PATH] [--q TEXT] | show SLUG | add SLUG [--name N] [--type T] [--folder F] [--repo-path P] [--repo-url U]
project set SLUG [--name ..] [--type ..] [--folder F|-] [--repo-path ..] [--repo-url ..] [--settings JSON] [--archive | --unarchive] | rm SLUG
project map [--dry-run] [--json] [--remap-tasks]   link tasks (Item.repos -> ItemProject, many per task), asset packs and maps to projects; idempotent. --remap-tasks re-resolves every task, not only unlinked ones
project seed [--roots a:b] [--dry-run]         create projects from the repos under setting projectRoots (and those the DB knows); idempotent
access list | grant user:U|role:R project:SLUG|folder:ID|PATH [--perms projects.view,projects.edit] | revoke ID     folder access covers subfolders
loc [PROJECT | --all] [--folder F] [--force] [--no-ch] [--json]   lines of code (scc): scan the project path(s), cache in the database (rescans only when the git HEAD changed, or --force),
    mirror to ClickHouse loc_history; with no project, print the cached overview with folder roll-ups. scc: setting sccPath | env NIGHTLY_SCC | PATH | ~/bin/scc; tick rescans every locRefreshHours (default 24, 0 = never)
```

## Nodes, builds and stations

```text
node list | show N | add NAME [--type planet|station] [--host H] [--port 4001] [--tls] [--specs JSON] [--notes T] | set N [..] | rm N
node token N                                  rotate the node token (printed once; stored as sha256)
node probe [N] | planet                       probe this machine's cpu/ram/gpu/disks into N (default: the planet) | create the planet if missing
node import-ssh ALIAS [--name N] [--config FILE]   a station from an ssh config Host (host/user/port only; no credentials read)
node users N | node user-add N U [--os-user X] | node user-rm N U | node links | node link FROM TO OS_USER [--auth ssh-key|password] | node unlink ID
dbconn list | add NAME [--kind clickhouse|postgres|mysql|sqlite] [--host H] [--port P] [--database D] [--username U] [--secret-ref ENV_NAME] | rm NAME
build list [--project SLUG] | set SLUG NAME --command C [--heavy] [--node-kinds build,gpu] [--timeout S (0 = unlimited)] [--disable | --enable] | rm SLUG NAME
offload run <id> | list [--kind K] [--project P] | show <id> | start playtest --project P [--target planet|station] [--map M] [--bots N] [--duration S] [--by WHO] [--node NAME] | mark <id> running|error [--node N] [--message M] | finish <id> --code N (log on stdin)   offload seam (playtest); run is the detached child, --node/mark/finish are the panel's node scheduler
station enrol-code <name> [--ttl MIN]                  one-time code (default 10 min) plus the certificate fingerprint for a Windows station
station list | revoke <name>                           stations and the programs each offers; revoke kills its token and open jobs
station run <station> <program> [--file LOCAL[=NAME]].. [--out FILE|DIR/].. [--timeout SEC] [-- args..]   queue a job (a program name and arguments, never a shell)
station jobs [--station N] [--limit N] | show <id> | log <id> [--stderr] | cancel <id>
station fetch <id> [--dir DIR]                         download a job's output files (default ./station-<id>)
    docs/station.md
```

## Accounts and settings

```text
account status | pick | env | add <name>      which Claude account a run or session uses (scripts/claude-acct); set up in .env
    [--strict] [--exclude a,b]                pick/env only: exit 1 if no account is under its limits / leave these out
get <setting>            (get doRun prints exactly true/false)
set-setting <key> <value>
brief                                         compact digest for the nightly prompt
```
