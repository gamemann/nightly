Tasks are the shared work list for people and agents. Each item says what to do, where, and how to tell it is done.

## Items

| Field | Meaning |
| --- | --- |
| Kind | `task`, `issue`, `check` (recurring, with a cadence), `study` |
| Status | `queue`, `in_progress`, `review`, `blocked`, `done`, `wontfix` |
| Priority | order within the queue |
| Done when | a checkable finish line; required for tasks and issues |
| Projects, repos | one item can belong to several projects |
| Body, notes, attachments | Markdown body, a note thread, screenshots |

Items are never deleted: close them as `done` or `wontfix`.

## Views

| Tab | Route |
| --- | --- |
| Queue, In progress, Review, Blocked, Issues, Done, All items | `/tasks/<status>` |
| One item | `/item/<key>` |

![Task queue](screenshots/tasks-queue.png)

![Items in review](screenshots/tasks-review.png)

![One item](screenshots/task-item.png)

The item page edits every field in place and holds the note thread. Press `c` on a list to quick-add, `/` to search, and use a row's hover buttons to reorder.

## From the command line

```sh
bin/nightly add --title "..." --done-when "..." --project SLUG --top
bin/nightly list
bin/nightly show <key>
bin/nightly set <key> --status in_progress
bin/nightly note <key> "where it stopped"
```

An item that cannot be finished in one run stays `in_progress` with a note saying where it stopped, so the next agent or person can pick it up cold.

## Attachments and 3D pins

```sh
bin/nightly attach <key> shot.png --note "after the fix"
bin/nightly attachments --item <key>
```

| Point | Detail |
| --- | --- |
| Stored | `NIGHTLY_ATTACH` (default `data/attachments/<key>/`), served at `/attachments/...` |
| Limits | scaled to 1280 px wide, under 2 MB, last 20 per item |
| Links | built from `NIGHTLY_PUBLIC_URL` |
| 3D | a `.glb` or `.gltf` with the same base name as the picture opens in an orbit viewer |
| Pins | click the model or picture to leave a note at that point |

## Reviews

A review item (kind `review`) collects media for a person to judge. See [assets.md](assets.md#reviews).
