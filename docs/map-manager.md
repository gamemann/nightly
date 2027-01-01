Every converted map per pack, with a fly-camera viewer, a full map editor view, original-versus-converted comparison and quality flags. Converting and uploading are covered in [map-converter](map-converter.md); this page is the reference for the manager itself.

## Map list

The list is at `/tools/maps`.

![Map list](screenshots/maps-list.png)

| Control | What it does |
| --- | --- |
| Search maps | Filter by map name. |
| Pack select | Show one pack's maps. |
| Columns Map, Pack, Tris, Surfaces, Spawns, Original, Score, Flags | Click a header to sort. Original says whether the source BSP was found and built (see [originals](map-converter.md#originals)); flags such as `MAP_UNTEXTURED` come from the audit. |
| Convert a map | Opens the converter form (see [map-converter](map-converter.md)). |
| Upload map | Adds a manifest, BSP, VMF, Quake `.map`, glb or obj file; it is converted and scanned. |

## Map page

`/tools/maps/<id>` shows the score, a Converted and Original tab, and two modes: Editor and Compare / Fly.

![Map page](screenshots/map-detail.png)

## Editor mode

| Control | What it does |
| --- | --- |
| View: 3D lit, 3D unlit, wireframe, flat colour | Shading of the geometry. |
| Show: everything, brushes only, entities only | What is drawn. |
| Layout: 3D, 3D + top/front/side | One viewport or a four-pane layout. |
| grid, axes | Toggle the floor grid and axes. |
| Kind strip | Counts per kind (solid brushes, hull:solid, hull:glass, hull:sky, hull:clip, triggers, spawns, entities, brush triangles). |
| Outliner | Tick groups (World geometry, Collision hulls, Triggers, Spawn points, Entities) to show them; expand for visgroups; the search box filters items. |
| Inspector | Properties of the item selected in the outliner or by clicking it in the viewport. |
| Materials, Props panels | Materials used and placed props. |
| Mouse | Drag orbits, right drag pans, wheel zooms, WASD/C/Space fly, click selects. |

![Map navigation and layers](gifs/map-navigate.gif)

## Compare / Fly mode

The viewer toolbar has fly or orbit navigation, toggles for collision, triggers and spawns, a jump-to-spawn select, and converted, original and split views, so a conversion can be checked against the source map side by side.

## Mapping to projects and packs

A map belongs to the pack (source) it was scanned from. `nightly project map` links packs and their maps to projects; the list and CLI can be filtered by pack.

## Mappings

Maps > Mappings (`/tools/maps/mappings`) lists every texture, material, model, sound, sky and entity of the converted maps with what replaced it, and shows, plays or turns the two side by side; textures and models have a small picture of each side in the list. Mappings added there go to the `map_mapping` table, which the converter reads (`--mappings-db`); the order is map, game, global, then the converter's JSON rules. The next conversion uses them.

The original game art is blurred on purpose in these shots.

![Model mappings, original and replacement](screenshots/map-mappings.png)

![Texture mappings, original and replacement](screenshots/map-mapping-textures.png)

![One mapping: both models side by side and the maps using it](screenshots/map-mapping-detail.png)

The list comes from the converter's reports. Make a bundle on the machine that has the maps, copy it to the machine with the database, and load it:

```
node --no-warnings bin/nightly.mjs map-mappings reports <maps repo...> --out DIR --converter DIR --original-roots D,.. --basegame DIR
node --no-warnings bin/nightly.mjs map-mappings ingest DIR
```

`reports` writes the reports, the original sounds (from the BSP pakfiles and the game archives) and the stand-in sounds and models, and lists in `bundle.json` what it could not find. `ingest` refuses an incomplete copy, can be run again, and leaves the mappings added in the panel alone. The bundle holds original game content: keep it out of git and off public hosts. The panel serves it to signed-in viewers with `tools.view` only.

## RSI findings

Map audits raise flags (for example `MAP_UNTEXTURED`, `MAP_NO_COLLISION`, `MAP_HULLS_ONLY`) that become findings in the `models`/maps domain of the [RSI board](assets.md#rsi-findings-and-fixes); they close as remeasured once a later audit no longer raises them.

## CLI

| Command | Purpose |
| --- | --- |
| `nightly maps list [--pack P] [--q TEXT]` | Converted maps. |
| `nightly maps upload FILE [--bin FILE] [--pack P] [--name N] [--note T] [--by USER]` | Add and convert a map. |
| `nightly map-convert ...` | Conversion jobs, see [map-converter](map-converter.md). |
| `nightly project map` | Link packs and maps to projects. |

## Freshness

The list page carries the same "Last scanned" / STALE line as the asset list (see [assets.md](assets.md#list-page)). A map missing from the list means the audit job has not run since it was added: check that line, then `nightly start "RSI audit"`.
