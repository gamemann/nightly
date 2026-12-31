#!/usr/bin/env bash
# Audit host: copy the recordings a root snapshot lists to the panel host, which has no pack checkouts, so the asset pages can play them.
#   scripts/assets-sounds-sync.sh <config.json> <snapshots.json>
# <config.json> is `nightly assets config --all --json` (source name -> root), <snapshots.json> the output of scripts/assets-snapshot.mjs.
# Each file lands in data/rsi-assets/sounds/<source>/<path relative to the source root>, where `assets snapshot` points the rows
# (snapshotSounds in lib/assets.mjs); the shared stock files a game's sound classes resolve to land in sounds/<game>/event-stock/
# (withEvents in lib/assets-events.mjs). Only changed files travel; nothing is deleted. Without a remote panel there is nothing to do.
# NIGHTLY_SOUNDS_DEST overrides the destination (a local directory, for a trial).
set -euo pipefail
config=${1:?usage: assets-sounds-sync.sh <config.json> <snapshots.json>}
snaps=${2:?usage: assets-sounds-sync.sh <config.json> <snapshots.json>}
conf=${NIGHTLY_REMOTE_FILE:-/etc/nightly/remote.env}
# shellcheck disable=SC1090
[ -r "$conf" ] && . "$conf"
dest=${NIGHTLY_SOUNDS_DEST:-}
ssh=()
if [ -z "$dest" ]; then
    [ -n "${NIGHTLY_REMOTE_HOST:-}" ] || { echo "sounds: the panel runs here, nothing to copy"; exit 0; }
    dest="$NIGHTLY_REMOTE_HOST:${NIGHTLY_REMOTE_ROOT:-/home/core/projects/nightly}/data/rsi-assets/sounds"
    ssh=(-e "ssh -i ${NIGHTLY_REMOTE_KEY:-/home/core/.ssh/ph} -o BatchMode=yes -o StrictHostKeyChecking=accept-new")
fi
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
# one NUL-separated file list per copy, and an index "<list> TAB <root> TAB <count> TAB <folder under the destination>"
node --no-warnings --input-type=module - "$config" "$snaps" "$work" > "$work/index" <<'JS'
import { readFileSync, writeFileSync } from 'node:fs'
const [config, snaps, work] = process.argv.slice(2)
const roots = new Map(JSON.parse(readFileSync(config, 'utf8')).sources.map((s) => [s.name, s.root]))
for (const [name, snap] of Object.entries(JSON.parse(readFileSync(snaps, 'utf8')))) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) throw new Error(`sounds: bad source name ${name}`)
    const add = (list, root, rels, to) => {
        if (!rels.length) return
        if (!root || rels.some((r) => r.startsWith('/') || r.split('/').includes('..'))) throw new Error(`sounds: bad root or path in ${name}`)
        writeFileSync(`${work}/${list}.list`, rels.join('\0') + '\0')
        console.log([list, root, rels.length, to].join('\t'))
    }
    add(name, roots.get(name), [...new Set(Object.values(snap.sounds ?? {}).flat().map((s) => s.rel))], name)
    const st = snap.events?.fallback?.stockIdx
    add(`${name}@stock`, st?.dir, st?.files ?? [], `${name}/event-stock`)
}
JS
while IFS=$'\t' read -r name root count to <&3; do
    rsync -tL --mkpath --from0 --files-from="$work/$name.list" "${ssh[@]}" "$root/" "$dest/$to/" || { echo "sounds: copying $name failed" >&2; exit 1; }
    echo "sounds: $name, $count recordings in place"
done 3< "$work/index"
