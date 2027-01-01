<p align="center"><img src="docs/banner.png" alt="Nightly: a task board and control panel for coding agents" width="720"></p>

Nightly is a task board and control panel for coding agents from several providers: Claude Code, OpenAI Codex, Gemini CLI, Qwen Code, OpenCode and OpenAI-style APIs. It holds the work queue, starts agents on a schedule, chains different models into workflows and records what every run did and used. It began as one cron line for the [GameSpice](https://gamespice.net) game project, so it also carries tools for auditing assets, maps and performance.

![Workspace tour](docs/gifs/workspace-tour.gif)

## What it does

| Area | Highlights | Docs |
| --- | --- | --- |
| Work | Task board with review and attachments, project tree, lines of code | [tasks](docs/tasks.md), [projects](docs/projects.md) |
| Agents | Orchestra workflows, live agent board, conversations from five CLIs | [orchestra](docs/orchestra.md), [transcripts](docs/transcripts.md) |
| Automation | Cron schedules, run reports, standing checks, CI and releases, versioned prompts | [automation](docs/automation.md) |
| Usage | Tokens by provider, model, project and tool; task time; GitHub request budget | [usage](docs/usage.md) |
| Game tools | Asset audit, 3D viewers, map editor and converter, performance budgets, crashes, playtests | [assets](docs/assets.md), [maps](docs/map-manager.md), [perf](docs/perf.md) |
| Machines | Offload builds, test suites, GPU runs and conversions to other boxes and Windows PCs | [nodes](docs/nodes.md), [station](docs/station.md) |
| Access | Accounts, roles, per-project grants, sessions | [panel](docs/panel.md) |
| CLI | Everything above from a shell, with no server or build | [cli](docs/cli.md) |

All reference pages are listed in [docs/](docs/README.md).

## Providers

| Provider | Scheduled runs | Orchestra | Read conversations | Token usage |
| --- | --- | --- | --- | --- |
| Claude Code (default) | yes | yes | yes | yes |
| OpenAI Codex | yes | yes | yes | when the session logs it |
| Gemini CLI | yes | yes | yes | yes |
| Qwen Code | yes | no | yes | yes |
| OpenCode | yes | yes | JSONL exports | yes |
| OpenAI-style API, hosted or local | no | yes | no | per run |

Starting and resuming conversations from the panel, plan-limit checks and account switching are Claude Code only for now. Details and limits: [providers](docs/providers.md).

## Orchestra

Orchestra runs a workflow of steps where each agent picks its own runtime and model. A lead model can propose the plan, independent steps run in parallel on one or more workers, and a step can wait for your approval.

![Orchestra](docs/gifs/orchestra.gif)

| Runs and outputs | Workers and the models they offer |
| --- | --- |
| ![Orchestra run](docs/screenshots/orchestra-run.png) | ![Orchestra workers](docs/screenshots/orchestra-workers.png) |

## Screenshots

| | |
| --- | --- |
| ![Overview](docs/screenshots/home.png) Overview | ![Task queue](docs/screenshots/tasks-queue.png) Task queue |
| ![Review](docs/screenshots/tasks-review.png) Waiting for review | ![Task](docs/screenshots/task-item.png) One task |
| ![Project](docs/screenshots/project-overview.png) Project page | ![Agent board](docs/screenshots/agents.png) Agent board |
| ![Usage](docs/screenshots/usage.png) Usage | ![Task time](docs/screenshots/usage-tasks.png) Task time |
| ![Schedules](docs/screenshots/admin-schedules.png) Schedules | ![CI and releases](docs/screenshots/automation-workflows.png) CI and releases |

<details>
<summary><b>More: conversations, administration, mobile, command line</b></summary>

| | |
| --- | --- |
| ![Conversations](docs/screenshots/transcripts-list.png) Conversations (titles blurred on purpose) | ![New conversation](docs/screenshots/transcripts-new.png) New conversation |
| ![Projects](docs/screenshots/projects-list.png) Projects | ![Checks](docs/screenshots/automation-checks.png) Standing checks |
| ![Settings](docs/screenshots/admin-settings.png) Workspace settings | ![Nodes](docs/screenshots/admin-nodes.png) Nodes |
| ![Users](docs/screenshots/admin-users.png) Users | ![Roles](docs/screenshots/admin-roles.png) Roles |

<p><img src="docs/screenshots/mobile-nav.png" alt="Navigation on a phone" width="280"></p>

![Command line](docs/screenshots/cli.png)

</details>

## Game tools

Built for Godot game work, and optional: a workspace without games can ignore the whole section.

| Asset viewer | Map editor view |
| --- | --- |
| ![Orbiting a model](docs/gifs/asset-orbit.gif) | ![Moving through a map](docs/gifs/map-navigate.gif) |

| | |
| --- | --- |
| ![Assets](docs/screenshots/assets-list.png) Asset audit | ![Maps](docs/screenshots/maps-list.png) Maps |
| ![Converter](docs/screenshots/map-converter.png) Map converter | ![RSI](docs/screenshots/rsi.png) RSI findings |
| ![Performance](docs/screenshots/perf.png) Performance budgets | ![Crashes](docs/screenshots/crashes.png) Crashes |

Map mappings (Maps > Mappings): what every converted map replaced with what. Original game art is blurred here on purpose.

| Models | Textures |
| --- | --- |
| ![Model mappings, original and replacement](docs/screenshots/map-mappings.png) | ![Texture mappings, original and replacement](docs/screenshots/map-mapping-textures.png) |

![One mapping: both models side by side and the maps using it](docs/screenshots/map-mapping-detail.png)

The panel is built around a loop we call RSI (recursive self-improvement): **find, fix, remeasure**. An audit or benchmark records a problem as a finding, a fix goes into the queue for an agent, and the finding closes only when a later measurement shows it is gone.

## How it fits together

```mermaid
flowchart LR
  cron["cron: nightly tick"] --> CLI["bin/nightly"]
  CLI --> DB[("SQLite")]
  CLI --> Run["run.sh: agent CLI of the schedule's provider"]
  Run --> CLI
  Panel["Next.js panel :3010"] --> DB
  Panel --> CLI
  Panel --> CH[("ClickHouse, optional")]
  Workers["Orchestra workers"] --> DB
  Panel --> Nodes["stations and nodes: builds, tests, GPU jobs"]
```

Prompts, the runner script, schedules and settings live in the database, so the repository holds no workspace-specific data. More: [architecture](docs/architecture.md).

## Install

Docker Compose:

```sh
git clone https://github.com/gamemann/nightly && cd nightly
cp .env.example .env
docker compose up -d --build
docker compose logs panel      # prints the generated admin password once
```

Bare host, with Node 22 or newer and git:

```sh
npm install
npm run db:push
NIGHTLY_ADMIN_USER=admin NIGHTLY_ADMIN_PASSWORD='choose-one' npm run bootstrap
npm run build
npm start
```

The panel listens on port 3010. A new workspace starts paused: [install](docs/install.md) covers the first run, nginx and upgrades.

Agents run unattended with auto-approve on by default, and Orchestra access amounts to code execution. Use a machine and workspace where that is acceptable.

## Related

| Repository | Holds |
| --- | --- |
| [nightly-env](https://github.com/gamemann/nightly-env) | Homelab scripts, systemd units and agent instructions that run around Nightly |

## License

[MIT](LICENSE)
