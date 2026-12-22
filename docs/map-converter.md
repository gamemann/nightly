# Map converter and map manager

![Map converter](screenshots/tool-map-converter.png)

Convert maps between engine formats as queued jobs. Jobs live in the table `map_convert_job`; the panel starts them detached, a node with the `map-convert` kind can run them, and the CLI can run one in the foreground.

## Formats

| From | To | Needs |
| --- | --- | --- |
| `bsp` | `gs-map` | The `gs-map-convert` checkout (`bsp.py`). Not bundled: set `mapConverterPath`, `$GS_MAP_CONVERT_PATH` or `$GSBSP_PATH`. |
| `gs-map` | `glb`, `vmf`, `quake-map` | Nothing extra. |
| `vmf`, `quake-map`, `obj`, `glb` | `gs-map` | Nothing extra. |
| `fbx`, `dae` | `glb` | Nothing extra. |
| `gs-map` | `bsp` | A compiler: set `mapCompiler` (argv template with `{input}`, `{outDir}`, `{name}`). Without one the result is the `.vmf` only, with a warning. |

`nightly map-convert --formats` lists what is registered and what is unavailable on this machine, and why.

## CLI

| What | Command | Notes |
| --- | --- | --- |
| Convert | `nightly map-convert FILE --to FMT [--bin FILE] [--project SLUG] [--by USER] [--wait] [--json]` | Prints the job id; `--wait` runs it here. |
| List jobs | `nightly map-convert --jobs [--project SLUG]` | |
| Show one | `nightly map-convert --job ID` | |
| Run a queued job | `nightly map-convert --run-job ID` | What the panel does detached. |
| Formats | `nightly map-convert --formats` | |
| List maps | `nightly maps list [--pack P] [--q TEXT]` | Converted maps: name, pack, triangles, spawns. |
| Upload | `nightly maps upload FILE [--bin FILE] [--pack P] [--name N] [--note T] [--by USER]` | GameSpice manifest `.json` (+ `--bin`), BSP, VMF, Quake `.map`, glb, obj; converted and scanned. |

## Settings

The `mapOriginal*` keys are per-source config of an asset source (`nightly assets source set NAME ...`, see [assets](assets.md)); the rest are panel settings.

| Setting | Default | Meaning |
| --- | --- | --- |
| `mapConverterPath` | empty | Directory of the `bsp.py` converter checkout. |
| `mapCompiler` | none | Argv template that compiles a VMF to BSP. |
| `mapOriginalRoots` | none | Directories with the maps' source BSPs. Every source's directories are searched for every map. |
| `mapModelRoots`, `mapPbrRoots`, `mapCompanions` | none | Where models, PBR textures and companion files are found. |

## Originals

`scripts/map-originals.sh` gives each converted map its original: the source BSP with the textures and models packed in it, unpacked beside it (an addon's `materials/` and `models/`), or shipped with its game. Run it on the host with the map checkouts after the map scan is stored. It builds only new or changed originals, so it can follow every scan.

| Step | What it does |
| --- | --- |
| Plan | Finds each map's BSP: the sha256 in its manifest or coverage report, a `SOURCE.txt` beside a BSP (`used by: PACK:MAP`), its credits (`converted from NAME.bsp`), its Workshop or GameBanana page, then a file of its name. |
| Ship | Copies the BSPs the build host lacks, named by sha256. |
| Build | Runs the converter's `bsp.py original` and writes one GLB and one record per BSP to `map-originals/` in the panel's asset directory. |
| Ingest | Attaches them to the map rows (`nightly assets originals-ingest PLAN`). |
| Check | Prints the coverage (`nightly assets originals --check`): one `FLAG` line per map without a BSP, not built, or missing materials or models. Exit 0 = no gaps, 1 = gaps, 2 = the job could not run. |

The settings are environment variables, or a file named by `MAP_ORIGINALS_CONF`; the head of the script lists them. The game content is a directory with one folder per Steam app id, as the dedicated servers install it.

Originals contain other people's textures and models. They are for reference behind the panel's login: never commit them, publish them or put them in a pack.

## Map manager

![Map manager](screenshots/tool-map-manager.png)

Lists converted maps per project with triangle and spawn counts and opens them in a viewer; it reads the same tables `nightly maps list` prints. Full reference: [map-manager](map-manager.md).
