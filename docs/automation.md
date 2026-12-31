Automation is what runs without you: schedules, agent runs, script jobs, checks and CI. This page covers how a run starts, what the runner does and how agents share repositories.

## Schedules

| Point | Detail |
| --- | --- |
| Fields | cron expression (local time), prompt, extra instructions, provider, model, max turns, overlap |
| Ticker | the running panel checks every minute; `bin/nightly tick` from cron does the same, alone or alongside |
| Double starts | each due schedule is claimed atomically, so two tickers do not both fire it |
| Pause | the "Nightly run" switch (`doRun`) in Workspace settings; **Run now** ignores it |
| Overlap off | a schedule due while its run is alive records a `skipped` run |

![Schedules](screenshots/admin-schedules.png)

```sh
# Optional, instead of or beside the panel's scheduler
* * * * * /path/to/nightly/bin/nightly tick >> /path/to/nightly/data/tick.log 2>&1
# Crontab only: set NIGHTLY_SCHEDULER=off in .env
```

## Prompts and jobs

| Kind | What it is | Page |
| --- | --- | --- |
| Prompt | text an agent is given; every saved version is kept | `/admin/prompts` |
| Job | a script whose first line starts with `#!`; runs with no agent and no plan check | `/admin/jobs` |

| Job exit code | Run status |
| --- | --- |
| `0` | `ok` |
| `1` | `findings` (it ran and found problems) |
| `75`, or `heavy` gave up (`124`) | `skipped` |
| anything else | `failed` |

![Prompts](screenshots/admin-prompts.png)

## The runner

A run executes the runner: the setting `runner`, the variable `NIGHTLY_RUNNER`, or the stored prompt `run.sh`. [`scripts/run.sh`](../scripts/run.sh) is a complete one.

| Step | What it does |
| --- | --- |
| Plan check | Claude Code only: skips the run past `usageMaxFiveHour` (80) or `usageMaxWeekly` (90) |
| Repositories | dirty and quiet ones are handed to the agent to commit first; busy ones are left alone |
| Prompt | adds the run id, agent board instructions and the schedule's instructions |
| Start | the CLI of the schedule's provider, unattended; see [providers.md](providers.md) |
| Result | turns, minutes and cost are read back where the CLI reports them |

`scripts/agent-launch.sh` holds the per-provider flags. A customised runner keeps its own gates and pipes the full prompt into it; `agent-launch.sh --check` says whether the provider can start on that box.

```sh
bin/nightly prompt set run.sh --file scripts/run.sh   # store it, edit in the panel
bin/nightly set-setting runner scripts/run.sh         # or run the file in place
```

> [!WARNING]
> By default the runner skips the agent CLI's approval prompts, so the agent can run any command as your user. Point it only at repositories and machines where that is acceptable. See `NIGHTLY_SKIP_PERMISSIONS` in [providers.md](providers.md).

The runner gets `NIGHTLY_RUN_ID`, `NIGHTLY_ROOT`, `NIGHTLY_SCHEDULE_ID`, `NIGHTLY_SCHEDULE_NAME`, `NIGHTLY_PROMPT`, `NIGHTLY_INSTRUCTIONS`, `NIGHTLY_PROVIDER`, `NIGHTLY_MODEL`, `NIGHTLY_MAX_TURNS`, `NIGHTLY_TRIGGER` and `HEAVY_MAX_WAIT`. Its other variables are in [settings.md](settings.md#runner-environment).

## Runs

Every run keeps its status, summary, report, log, turns, minutes and cost. The log updates while it runs, and **Stop** ends the process group. A line `::nightly-meta {"turns":1,"minutes":2,"costUsd":0.1}` in the output fills those columns.

![Runs and reports](screenshots/admin-runs.png)

## Running the panel and the agents on different machines

| Script | Use |
| --- | --- |
| `scripts/remote-runner.sh` | set `NIGHTLY_RUNNER` to it; runs execute on `NIGHTLY_RUNNER_HOST` over ssh, with the provider, model and `NIGHTLY_CMD_*` / `NIGHTLY_<CLI>_*` values |
| `scripts/remote-cli.sh` | makes `bin/nightly` on a work machine use the panel's database over ssh |

## Agent board

Agents of any provider register here, claim the paths they will change and leave messages.

![Agent board](screenshots/agents.png)

```sh
RUN=$(bin/nightly run start)
bin/nightly agent join nightly-$RUN --kind nightly --run $RUN --task "what I am doing"
bin/nightly agent claim nightly-$RUN <repo>     # exit 3: held by a live agent; exit 4: relaunch guard, give --why
bin/nightly brief                               # the queue, short
bin/nightly set <key> --status in_progress
bin/nightly note <key> --run $RUN "where it stopped"
bin/nightly checks --due
bin/nightly checked <key> --run $RUN
bin/nightly run finish $RUN --status ok --summary "one line"
bin/nightly agent leave nightly-$RUN
```

| State | When |
| --- | --- |
| Live | heartbeat within 60 minutes; claims block others |
| Quiet | the tick ends agents silent for 6 hours and releases their claims |
| Left | `agent leave`, or `agent sweep` after `agentLeftHours` (12) |

Runners that do not use the CLI can post to `POST /api/agents/heartbeat` with a token. Agents that never registered are listed from `agentSourceCmd` or `agentSourceFile`.

## Checks

| Kind | How |
| --- | --- |
| Recurring items | items of kind `check` with a cadence; `bin/nightly checks --due` |
| Check scripts | `bin/nightly check add <name> --script chk-x.sh --interval MIN`; results on the Checks page |

![Checks](screenshots/automation-checks.png)

## CI and releases

The page `/automation/workflows` shows CI workflows and release records.

```sh
bin/nightly ci sync            # Forgejo first, GitHub rate limited
bin/nightly ci list --status failure
bin/nightly releases sync      # v*.*.* tags of repositories under releasesRoots
bin/nightly releases list
```

With the setting `ciAutoSync` on (Settings, default off), the scheduler tick syncs CI by itself.

![CI and releases](screenshots/automation-workflows.png)

For agent teams with a plan and steps, see [orchestra.md](orchestra.md).
