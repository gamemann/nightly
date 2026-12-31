The web panel is the browser view of Nightly: tasks, runs, agents, projects and tools in one place, on desktop and phone. This page covers navigation, pages, sign-in, roles and permissions.

![Overview page](screenshots/home.png)

## Navigation

The sidebar shows only the entries your permissions allow. On narrow screens it becomes a drawer.

![Navigation on a phone](screenshots/mobile-nav.png)

| Group | Entries |
| --- | --- |
| Workspace | Overview, Projects, Tasks |
| Agents | Orchestra, Agent board, Conversations, Usage |
| Automation | Schedules, Runs & reports, Checks, CI & releases, Jobs & scripts, Prompts |
| Game tools | Assets & QA, Maps, Performance, Playtests |
| Infrastructure | Nodes, Builds, Databases, Connections, Web checks, Crashes, Workspace failures |
| Administration | Workspace settings, Users, Roles & permissions |

![Workspace tour](gifs/workspace-tour.gif)

## Pages

| Route | What it shows | Details |
| --- | --- | --- |
| `/` | Overview: counts, recent work, recent runs, shortcuts | |
| `/projects`, `/projects/<slug>/<tab>` | Folders, projects and their tabs | [projects.md](projects.md) |
| `/tasks/<status>`, `/item/<key>` | Queues and one item | [tasks.md](tasks.md) |
| `/automation/orchestra` | Agent teams and workflows | [orchestra.md](orchestra.md) |
| `/automation/checks`, `/automation/workflows` | Recurring checks, CI and releases | [automation.md](automation.md) |
| `/admin/schedules`, `/admin/runs`, `/admin/jobs`, `/admin/prompts` | What runs, when, and what it did | [automation.md](automation.md) |
| `/transcripts`, `/transcripts/agents` | Conversations and the agent board | [transcripts.md](transcripts.md) |
| `/usage`, `/usage/tasks`, `/usage/github` | Tokens, cost, task time, GitHub API budget | [usage.md](usage.md) |
| `/tools/assets`, `/tools/rsi`, `/tools/reviews`, `/tools/content` | Asset browser, findings, reviews, content | [assets.md](assets.md) |
| `/tools/maps`, `/tools/map-converter` | Map browser and converter | [map-manager.md](map-manager.md), [map-converter.md](map-converter.md) |
| `/tools/perf` | Performance runs and budgets | [perf.md](perf.md) |
| `/tools/playtest`, `/tools/crashes`, `/admin/web` | Playtests, crash reports, web checks | [health-feeds.md](health-feeds.md) |
| `/admin/nodes`, `/admin/builds` | Machines and builds | [nodes.md](nodes.md), [station.md](station.md) |
| `/admin/databases`, `/admin/communication` | Database and service connections | |
| `/admin/settings` | Workspace settings, including the run switch | [settings.md](settings.md) |

![Workspace settings](screenshots/admin-settings.png)

![Database connections](screenshots/admin-databases.png)

## Lists

Long lists are paged on the server. Page, size, sort, search and filters live in the URL, so a view can be bookmarked. Task lists have a quick-add bar: type a title and press Enter (Ctrl+Enter also opens the item), `c` focuses it, `/` focuses search.

## Sign-in

| Point | Detail |
| --- | --- |
| Who | every page, the API and file routes need a user |
| First admin | from `NIGHTLY_ADMIN_USER` and `NIGHTLY_ADMIN_PASSWORD`, or a random password printed once to the server log |
| Sessions | 90 days; a password change or disabling a user ends them |
| Scripts | routes that accept reports take a Bearer token |
| Locked out | `bin/nightly user set NAME --password-stdin` |
| Exposure | outside your own network, serve it over HTTPS |

![Users](screenshots/admin-users.png)

## Roles and permissions

Two roles exist from the start. You can add more, grant or deny single permissions per user, and limit access per project or folder. A deny wins over an allow.

| Role | Permissions |
| --- | --- |
| `admin` | everything |
| `user` | `tasks.view`, `tasks.edit`, `transcripts.view`, `transcripts.run`, `usage.view`, `automation.view`, `tools.view`, `tools.run`, `assets.upload`, `agents.view`, `account.edit` |

| Area | Permission names |
| --- | --- |
| Projects and tasks | `projects.view/create/edit/delete`, `tasks.view/edit` |
| Agents | `transcripts.view/viewAll/run`, `agents.view/edit`, `usage.view/viewAll` |
| Automation and tools | `automation.view/edit`, `tools.view/edit/run`, `assets.upload`, `playtest.trigger` |
| Infrastructure | `nodes.view/use`, `account.edit` |
| Administration | `admin.users/roles/nodes/comm/databases/builds/schedules/prompts/orchestra/jobs/runs/web/crashlog/settings` |

![Roles and permissions](screenshots/admin-roles.png)

```sh
bin/nightly user add NAME --roles user --password-stdin
bin/nightly role list
bin/nightly access grant user:NAME project:SLUG --perms projects.view
```

## Developing the panel

| Command | What it does |
| --- | --- |
| `npm run dev` | hot reload on port 3010 |
| `npm run build && npm start` | production on port 3010 |
| `npm run typecheck && npm test` | checks |

Set `NIGHTLY_DEV_ORIGINS` to the host name you open the dev server by, or the page will not hydrate.

| To add | Do this |
| --- | --- |
| a page | add it under `src/app`, call `guard('<permission>')` first, add the sidebar entry in `src/lib/nav.ts` |
| a permission | add it to `PERMISSIONS` in `lib/permissions.mjs` |
| a router | register it in `src/server/api.ts` with its base permission in `ROUTER_PERMS`, or guard each procedure |
| a project tab | add a row to `TABS` in `src/app/projects/[slug]/[[...tab]]/page.tsx` |
