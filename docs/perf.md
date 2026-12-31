Performance keeps each game's benchmark runs and profiler reports, checks them against budgets and regressions, files queue items and remeasures the fix.

![Performance](screenshots/perf.png)

## Pages

| Page | Shows |
| --- | --- |
| `/tools/perf` | games, findings, ingest tokens, "Register a game" |
| `/tools/perf/<game>` | status cards, worst offenders, frame time p50/p95/p99 with budget lines, metric heatmap, distribution, two-run compare |
| `/tools/perf/<game>/run/<id>` | call trace flame graph, function table, hitch timeline, screenshots; `?vs=<id>` compares two runs |

![Perf run](screenshots/perf-run.png)

## Register and ingest

```sh
bin/nightly perf migrate                 # creates the tables, writes a backup first
bin/nightly perf game add --id mygame --name "My Game" --repo mygame-repo --engine godot \
  --platforms native,web --budget 'fps>=60@platform=native,role=client' \
  --routing '{"native/client":{"map":"arena","bots":4}}'
bin/nightly perf ingest report.json --game mygame --commit "$SHA"
```

| Input | Notes |
| --- | --- |
| `gamespice.perf-report` v1 | stacks inline (`folded`) or with `--folded` |
| `profile-*.json`, `.folded`, `.txt` | legacy and stack formats |
| HTTP | `POST /api/perf/ingest?game=&commit=`; raw body, multipart `report` + `folded`, or a JSON envelope |
| Tokens | `perf token add --name runner-a [--game mygame]`; printed once, stored hashed; sent as `Authorization: Bearer`; the CLI reads `NIGHTLY_PERF_TOKEN` |

While no token exists, ingest needs only the panel's own access; once one does, a token or session is required. `perfRequireToken=1` demands a token from the start. Raw files are kept under `data/perf/`.

## Run the benchmark

| Command or setting | Behaviour |
| --- | --- |
| `perf run --game X [--dry-run]` | runs the game repository's `tools/perf.sh` once per routing entry and ingests the report |
| Routing `host` | runs over ssh; without it, locally |
| Routing `runAs` | runs as that user through `sudo -n` |
| `perf nightly` | every enabled game; the tick starts it once a day after `perfNightlyAt` (`03:40`; empty = off) |

Host names live in the routing JSON in the database, not in this repository.

## Judging a run

| Check | Rule | Item filed |
| --- | --- | --- |
| Budget | on every ingest; a pass resolves the finding | `perf-<game>-<metric>` |
| Regression | against the median of the last `perfRegressionRuns` (5) comparable runs, beyond the larger of `perfRegressionNoisePct` and `perfRegressionSigma` x 1.4826 x MAD; needs `perfRegressionMinRuns` (3) | `perf-<game>-regress-<metric>` |
| Top offenders | top `perfOffenderTop` (3) functions by self time above `perfOffenderMinMs` | `perf-<game>-fn-<name>` |

Comparable means the same game, platform, role, map and bot count. Items are deduplicated. `perfBreachItems`, `perfRegression` and `perfOffenderItems` set to 0 turn each off.

A finding goes found, then fixed when its item is done, then remeasured by the next run of the same scope. `perf rsi` lists them.

## Gate in CI

```sh
bin/nightly perf ingest report.json --game mygame --commit "$SHA" &&
  bin/nightly perf gate --game mygame --run "$SHA"
curl -s -H "Authorization: Bearer $NIGHTLY_PERF_TOKEN" "$NIGHTLY/api/perf/gate?game=mygame&run=$SHA"
```

| Result | CLI exit | HTTP status |
| --- | --- | --- |
| Pass | 0 | 200 |
| Fail | 1 | 422 |
| No such run | 2 | 404 |

## Screenshots and reports

| What | Command |
| --- | --- |
| Attach a frame to a run | `perf shot add --run ID frame.png`, or `POST /api/perf/shot?run=ID` |
| Markdown, SVG or PNG report | `perf report ID [--png]`; served at `/api/perf/report/ID?format=md\|svg\|png` |
| Difference of two runs | `perf diff A B [--png]` |

## Settings

`0` means unlimited; a bad value fails loudly.

| Setting | Default |
| --- | --- |
| `perfMaxArtifactBytes` | 50000000 |
| `perfMaxShotBytes` | 5000000 |
| `perfMaxShotsPerRun` | 30 |
| `perfRetentionDays`, `perfRetentionRuns` | 0 |
| `perfMaxFunctions` | 0 (all) |

All commands are in [cli.md](cli.md#performance).
