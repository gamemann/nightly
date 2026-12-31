#!/usr/bin/env node
// Audit-host side of the root snapshot: reads the `nightly assets config --all --json` file given as the first argument, snapshots every
// source root that exists on THIS host (body rules, licence entries, icon stems, weapon sound classes, recordings in a folder named after a model) and prints {name: rsi-root/1} as JSON. No database.
// The panel stores it with `nightly assets snapshot -` so its reclassify/coverage work without the checkouts (job rsi-audit.sh).
// With a remote panel it first copies the listed recordings there (scripts/assets-sounds-sync.sh, log on stderr), so no row points at a file
// the panel lacks; a failed copy exits 1 and prints nothing. NIGHTLY_NO_SOUNDS_SYNC=1 skips the copy.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { snapshotRoot } from '../lib/asset-coverage.mjs'
import { eventGames, snapshotEvents } from '../lib/assets-events.mjs'
import { folderSounds } from '../lib/assets-scan.mjs'
const cfg = JSON.parse(readFileSync(process.argv[2] ?? '/dev/stdin', 'utf8'))
const out = {}
for (const s of cfg.sources ?? []) if (s.root && existsSync(s.root)) out[s.name] = snapshotRoot(s.name, s.root, s)
const here = (cfg.sources ?? []).filter((s) => out[s.name]).map((s) => ({ name: s.name, root: s.root, config: s }))
for (const g of eventGames(here)) out[g.game].events = snapshotEvents(g)
for (const s of here) if (s.config.soundMatch !== 'none') { const f = folderSounds(s.root, s.config); if (Object.keys(f).length) out[s.name].sounds = f }
if (process.env.NIGHTLY_NO_SOUNDS_SYNC !== '1') {
    const dir = mkdtempSync(path.join(tmpdir(), 'assets-snapshot-')), [c, o] = ['config.json', 'snapshots.json'].map((f) => path.join(dir, f))
    try {
        writeFileSync(c, JSON.stringify(cfg)); writeFileSync(o, JSON.stringify(out))
        const r = spawnSync('bash', [path.join(import.meta.dirname, 'assets-sounds-sync.sh'), c, o], { stdio: ['ignore', 2, 2] })
        if (r.status !== 0) { console.error('the recordings did not reach the panel'); process.exitCode = 1 }
    } finally { rmSync(dir, { recursive: true, force: true }) }
}
if (!process.exitCode) process.stdout.write(JSON.stringify(out))
