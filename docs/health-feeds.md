Health feeds collect releases, crashes, web checks, playtests and content numbers; each has a panel page and a CLI, and a failing check raises a finding.

| Feed | Page | CLI | Filled by |
| --- | --- | --- | --- |
| Releases | `/automation/workflows` (with CI runs) | `releases` | `releases sync` and hand edits |
| Crashes | `/tools/crashes` | `crash` | `crash scan`, ingest |
| Web checks | `/admin/web` | `webcheck` or `web` | `webcheck probe` |
| Playtests | `/tools/playtest` | `playtest` | bot runs, people |
| Content | `/tools/content` | `content` | weapon pack scan |

The panel's Add, Edit and Delete buttons use the same functions as the CLI. Commands take `--json`. Scripts can post to `POST /api/ingest/<kind>` with a token from `nightly perf token add`, or run `nightly feed add <kind> -`.

## Releases

| Command | Does |
| --- | --- |
| `releases sync` | imports `v*.*.*` tags of the repositories under `releasesRoots`, with notes, rollback target and CI state (`gh`) |
| `releases add`, `set`, `rm` | creates, edits or deletes a record |
| `releases deploy`, `undeploy` | marks where a version runs |

A prerelease tag is channel `dev`, the rest `stable`. Nothing records a deploy except you.

## Crashes

![Crashes](screenshots/crashes.png)

| Command | Does |
| --- | --- |
| `crash add` | upserts by game and signature, counting up; a fixed group reopens when it recurs |
| `crash scan [--logs DIRS] [--since 90d]` | imports engine crash logs and journal out-of-memory kills as absolute counts |

Coredumps and other hosts' journals are not imported.

## Web checks

| Command | Does |
| --- | --- |
| `webcheck probe` | fetches every target in `webProbeTargets`; records failures and latency |
| `webcheck budget --game G --metric M --max N` | sets a budget (`--delete` removes it) |

```sh
bin/nightly set-setting webProbeTargets '[{"game":"site","url":"https://example.com/"}]'
```

`probe --frame` also checks an embed frame and needs Playwright.

## Playtests

![Playtests](screenshots/playtest.png)

| Command | Does |
| --- | --- |
| `playtest add` | a person's session: build, rating, tags, text |
| `playtest record` | one bot run, also from a soak log with `--from-soak` |
| `playtest import-perf` | backfills from stored perf runs that had bots |

A playtest job runs the project's `tools/playtest.sh [--map M] [--bots N] [--duration S]`; the project setting `playtestScript` changes the path. A `SOAK` line in its output becomes a bot playtest, and the job log keeps the tail of the output. A station that offers the `playtest` kind runs it, otherwise this machine does (see [nodes.md](nodes.md)).

## Content

`content scan` reads the weapon definitions of the packs in `contentWeaponPacks`; a value outside its band opens a finding. See [assets.md](assets.md#content-and-attachments).

## Gates

The perf, visual and network gates open one finding per failing check and close it when a later run passes.

## Schedules

The hourly and daily jobs behind these feeds (release sync, crash scan, web checks, bot playtest) are schedules like any other: see [automation.md](automation.md).
