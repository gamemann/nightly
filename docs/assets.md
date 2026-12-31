The asset tools list every model, texture, animation and sound in your games, audit their quality and track fixes until a later audit confirms them.

![Asset list](screenshots/assets-list.png)

## Point it at your game

Nothing about your games is built in: sources and kinds are database rows.

```sh
bin/nightly assets migrate                                        # creates the tables, backs up first
bin/nightly assets source add mygame --root /path/to/game --type game
bin/nightly assets scan
bin/nightly assets thumbs --missing
```

| Item | Detail |
| --- | --- |
| Sources | a directory scanned for models, textures and sounds; type `pack` or `game`; globs, excludes and a default kind |
| Kinds | seeded defaults (weapon, prop, avatar, pickup, grenade, vehicle, arms, building, other); each has a label, a match regex and audit budgets |
| In the panel | `/tools/assets/sources` edits both |
| Local setup | your own pack names belong in a seed script outside this repository |

## List page

| Tab | Lists |
| --- | --- |
| Entities | gameplay things: weapons, grenades, pickups, vehicles, viewmodels |
| Avatars | one row per avatar |
| Models | props, buildings and other plain models |
| Textures, Animations, Sounds | assets that have them |
| Maps, Libraries | one row per real map or library set |

| Behaviour | Detail |
| --- | --- |
| Duplicates | the same file and kind in several packs is one row, with every game listed |
| Map pieces | models embedded in maps are kept out of the model tabs; open them from the map row |
| Filters | search, pack, game, flag, score range; sort by column; paged on the server |
| Previews | rendered in the background after a scan or ingest; `NIGHTLY_NO_AUTO_THUMBS=1` turns that off |
| Freshness | "Last scanned" turns STALE when no audit arrived within `rsiAuditMaxHours` (0 = off) |

## Asset page

`/tools/assets/<id>` shows score, verdict, pack, file hash, geometry figures, textures, animations, sounds and flags.

![Asset detail](screenshots/asset-detail.png)

| Viewer control | Action |
| --- | --- |
| Left drag, right drag, wheel | orbit, pan, zoom |
| wireframe, lit, bbox, grid | display toggles |
| Lighting | studio, outdoor, dark rim, flat |
| Clip controls | play, scrub, speed and loop, when the file has clips |

![Orbiting a model](gifs/asset-orbit.gif)

## Audit

The panel does not judge assets by itself. It runs an audit script and ingests its report.

| Step | Command |
| --- | --- |
| Export what to check | `bin/nightly assets config > rsi-config.json` |
| Load a report (schema `rsi-assets/2`) | `bin/nightly assets ingest audit.json`, or `POST /api/assets/ingest` |
| Run the whole cycle | `bin/nightly assets refresh` |

The script is taken from the setting `rsiAuditScript`, then `NIGHTLY_RSI_AUDIT`, then the game framework's own audit tool; if none exists a `NO_AUDIT_TOOL` finding is raised. Output goes to `rsiAuditDir`, `NIGHTLY_ASSETS_DIR` or `data/rsi-assets` (the panel follows the variable only).

When the panel has no pack checkouts, `scripts/assets-snapshot.mjs` on the audit host also copies the recordings it lists to `data/rsi-assets/sounds/<source>/` on the panel host (`scripts/assets-sounds-sync.sh`), and the stock files a game's sound classes use to `event-stock/` in the game's folder, so they play on the asset pages.

## RSI: findings and fixes

RSI here means find, fix, remeasure. Each failing flag becomes a finding with its before score. When a later audit no longer raises it, it closes as remeasured with both scores.

![RSI findings](screenshots/rsi.png)

| Page or command | What it does |
| --- | --- |
| `/tools/rsi/overview` | counts per domain (performance, models, textures, animations, sounds, maps), worst assets, blockers |
| `/tools/rsi` | findings, grouped by cause, with per-asset drill-down |
| `bin/nightly rsi board` | the same on the command line |
| `bin/nightly rsi sync` | closes stale and duplicate agent items, flags blocked ones |
| `bin/nightly rsi reconcile` | closes findings whose target passes or is gone |
| `bin/nightly rsi flag set` | rules mapping a flag to a domain and next action |

The tick runs a refresh every `rsiRefreshHours` (default 6). Textures are judged per video tier (`rsiTiers`).

## Visual verdicts

```sh
bin/nightly assets verdict <id> --state good|wrong|clear --note "..."
bin/nightly assets verdicts sync     # pull verdicts from review items
```

An asset with no verdict is `unverified`. That is a status, not a finding.

## Reviews

For work a test cannot judge: does it look and sound right?

![Reviews and QA](screenshots/reviews.png)

| Media | Shown as |
| --- | --- |
| Clip | looping before and after video, side by side, frame stepping |
| Filmstrip | timing strip of frames |
| Image, screenshot | zoomable before and after |
| Audio | player, waveform, licence and source |

A person marks each entry Good or Still wrong with a note; the history is kept. Builders file media with `scripts/review-post.sh` and read the notes back with `bin/nightly review open KEY`. Files live under `NIGHTLY_REVIEWS` (default `data/reviews`).

QA results (fuzz, visual, suite) are posted with `scripts/qa-post.sh` to `POST /api/qa` and listed on the QA tab of the same page.

## Content and attachments

| Feature | Detail |
| --- | --- |
| Content | `/tools/content` counts weapon pack content (`contentWeaponPacks`); the panel re-reads changed files every `contentScanSeconds` (30; 0 = off); `bin/nightly content scan` re-reads everything |
| Attachments | scopes, grips and the like are assets of kind `attachment`, linked to a weapon with a slot and transform through `attach_links` in the ingest document |
| Originals | a converted map can carry its source map for comparison; see [map-converter.md](map-converter.md) |
| Uploads | `bin/nightly assets upload <file>`; size limit `uploadMaxMb` |

![Content](screenshots/content.png)

All commands are in [cli.md](cli.md#assets-and-rsi).
