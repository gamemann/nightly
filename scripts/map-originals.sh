#!/usr/bin/env bash
# map-originals.sh: give every converted map its original (the source BSP with its own textures and models) in the Map Manager's Original tab.
# Run it on the host with the map checkouts, after the map scan is stored (rsi-audit.sh); only new or changed originals are built.
#   1 plan    here: which BSP each map on the board came from
#   2 ship    copy the BSPs the build host lacks, named by sha256, with the materials/ and models/ unpacked beside them (<sha256>/)
#   3 build   there: BSP -> <asset directory>/map-originals/<sha256>.glb (scripts/map-originals.mjs)
#   4 ingest  attach them to the map rows, then print the coverage: one FLAG line per map without a BSP, unbuilt, or missing materials or models
# The originals are other people's work, for reference behind the panel's login: they stay in the asset directory, never in a repo, a pack or a CDN.
#   map-originals.sh [--plan-only]
#   env, or a file named by MAP_ORIGINALS_CONF with the same names:
#     MAP_CONVERTER        the converter's bsp.py on the build host (required)
#     MAP_GAME_CONTENT     directory of the games' content on the build host, one folder per Steam app id (required for game textures)
#     MAP_ORIGINALS_WORK   work directory on the build host: bsp/, cache/ (required; not inside a git checkout)
#     MAP_ORIGINALS_STORE  <asset directory of the panel>/map-originals on the build host (required)
#     MAP_ORIGINALS_HOST   ssh destination of the build host (empty = this host); MAP_ORIGINALS_SSH: extra ssh options, such as -i KEY
#     MAP_ORIGINALS_REPO   nightly checkout on the build host (default: this checkout's path)
#     MAP_ORIGINALS_NICE   prefix of the build command there (default: nice -n 15), such as a slot or queue command
#     MAP_ORIGINALS_STATE  directory here for the hash cache and the last plan (default: ~/.cache/nightly-map-originals)
#     MAP_ORIGINAL_ROOTS   more directories with BSPs (colon list) besides the sources' mapOriginalRoots; and the settings of map-originals.mjs
# Exit 0 = every map that has a source has a complete original, 1 = gaps (FLAG lines), 2 = the job could not run.
set -uo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)
if [ -n "${MAP_ORIGINALS_CONF:-}" ]; then set -a; . "$MAP_ORIGINALS_CONF" || exit 2; set +a; fi
nightly=${NIGHTLY:-$here/bin/nightly}
node=${NIGHTLY_NODE:-$(command -v node)}
state=${MAP_ORIGINALS_STATE:-$HOME/.cache/nightly-map-originals}
host=${MAP_ORIGINALS_HOST:-}
repo=${MAP_ORIGINALS_REPO:-$here}
fail() { echo "FLAG originals-job: $*"; exit 2; }
mkdir -p "$state" || fail "cannot write $state"
exec 9>"$state/lock"; flock -n 9 || fail "another run is going on"
tmp=$(mktemp -d "$state/run.XXXXXX") || fail "cannot write $state"
trap 'rm -rf "$tmp"' EXIT

"$nightly" assets config --all --json >"$tmp/config.json" || fail "nightly assets config failed"
"$nightly" assets originals --json >"$tmp/board.json" || fail "nightly assets originals failed"
export MAP_ORIGINALS_HASHES=$state/hashes.json
"$node" --no-warnings "$here/scripts/map-originals.mjs" plan "$tmp/config.json" "$tmp/board.json" >"$tmp/plan.json" || fail "the plan failed"
cp "$tmp/plan.json" "$state/plan.json"
[ "${1:-}" = --plan-only ] && { echo "plan: $state/plan.json"; exit 0; }
for v in MAP_CONVERTER MAP_ORIGINALS_WORK MAP_ORIGINALS_STORE; do [ -n "${!v:-}" ] || fail "$v is not set"; done

read -r -a sshopt <<<"${MAP_ORIGINALS_SSH:-}"
there() { if [ -n "$host" ]; then ssh -o BatchMode=yes "${sshopt[@]}" "$host" "$1"; else bash -c "$1"; fi; }
q() { printf '%q ' "$@"; }
work=$MAP_ORIGINALS_WORK
vars=(env)
for v in MAP_CONVERTER MAP_GAME_CONTENT MAP_EXTRA_CONTENT MAP_ORIGINALS_WORK MAP_ORIGINALS_JOBS MAP_ORIGINALS_MEM_KB MAP_ORIGINALS_TEX_MAX MAP_ORIGINALS_TEX_BUDGET_MB; do [ -n "${!v:-}" ] && vars+=("$v=${!v}"); done
step() { q "${vars[@]}" node --no-warnings "$repo/scripts/map-originals.mjs" "$@"; }

there "umask 002; mkdir -p $(q "$work/bsp" "$MAP_ORIGINALS_STORE") && cat > $(q "$work/plan.json")" <"$tmp/plan.json" || fail "cannot reach the build host"
there "$(step todo "$work/plan.json" "$MAP_ORIGINALS_STORE")" >"$tmp/todo" || fail "the build host cannot list its originals"
if [ -s "$tmp/todo" ]; then
    # hash-named links to the files and their loose content, so the copy carries the name the store uses
    mkdir "$tmp/bsp"
    python3 -I - "$tmp" <<'PY' || fail "cannot prepare the copy"
import json, os, sys
t = sys.argv[1]; want = set(open(t + "/todo").read().split())
for e in json.load(open(t + "/plan.json"))["entries"]:
    p = "%s/bsp/%s.bsp" % (t, e.get("sha"))
    if e.get("sha") in want and not os.path.lexists(p): os.symlink(e["file"], p)
    if e.get("sha") in want and e.get("content") and not os.path.lexists(p[:-4]): os.symlink(e["content"]["dir"], p[:-4])
PY
    only=(--include='/*.bsp' --include='/*/' --include='/*/[Mm]aterials/***' --include='/*/[Mm]odels/***' --exclude='*')
    if [ -n "$host" ]; then rsync -rLt --size-only --partial "${only[@]}" -e "ssh -o BatchMode=yes ${MAP_ORIGINALS_SSH:-}" "$tmp/bsp/" "$host:$work/bsp/" || fail "copying the BSPs failed"
    else rsync -rLt --size-only "${only[@]}" "$tmp/bsp/" "$work/bsp/" || fail "copying the BSPs failed"; fi
    there "${MAP_ORIGINALS_NICE:-nice -n 15} $(step build "$work/plan.json" "$work/bsp" "$MAP_ORIGINALS_STORE")" || echo "map-originals: some originals failed; they are listed below" >&2
fi
"$nightly" assets originals-ingest - <"$tmp/plan.json" || fail "the ingest failed"
"$nightly" assets originals --check
