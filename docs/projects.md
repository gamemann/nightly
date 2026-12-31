Projects group everything about one repository or product: its tasks, performance, assets, maps and builds. Folders group projects.

![Projects](screenshots/projects-list.png)

## Projects and folders

| Field | Meaning |
| --- | --- |
| Slug, name | how it is addressed |
| Type | `website`, `game`, `game-addon` |
| Repo path, repo URL | where the code is |
| Folder | folders nest; access to a folder covers its subfolders |
| Icon | PNG, JPEG, GIF or WebP, up to 512 KB, uploaded in the project's settings |

```sh
bin/nightly folder add Games
bin/nightly project add my-game --type game --folder Games --repo-path /path/to/repo
bin/nightly project seed     # projects from repositories under projectRoots
bin/nightly project map      # link tasks, asset packs and maps to projects
```

## Project pages

`/projects/<slug>/<tab>`. A tab shows only if your permissions allow it and the project type has it.

![Project overview](screenshots/project-overview.png)

| Tabs |
| --- |
| overview, tasks, perf, playtest, crashes, assets, maps, workflows, builds |

## Access

```sh
bin/nightly access grant user:NAME project:SLUG --perms projects.view
bin/nightly access grant role:user folder:ID --perms projects.view,projects.edit
bin/nightly access list
```

## Lines of code

Projects and folders show code, comment and blank lines, counted by [scc](https://github.com/boyter/scc). `node_modules`, `vendor`, `.godot`, `.git`, minified files and lock files are left out.

| Point | Detail |
| --- | --- |
| Scan | `bin/nightly loc [PROJECT \| --all] [--force]`; the panel's Rescan button does the same |
| Rescan rule | only when the git HEAD changed; uncommitted edits need `--force` |
| Finding scc | `sccPath`, `NIGHTLY_SCC`, `PATH`, `~/bin/scc`, `/usr/local/bin/scc`; missing scc is an error, never zeros |
| Schedule | the tick rescans every `locRefreshHours` (24; 0 = by hand) |
| History | ClickHouse `loc_history` if enabled; the project sparkline needs only the database |
