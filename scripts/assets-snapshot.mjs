#!/usr/bin/env node
// Audit-host side of the root snapshot: reads the `nightly assets config --all --json` file given as the first argument, snapshots every
// source root that exists on THIS host (body rules, licence entries, icon stems) and prints {name: rsi-root/1} as JSON. No database.
// The panel stores it with `nightly assets snapshot -` so its reclassify/coverage work without the checkouts (job rsi-audit.sh).
import { existsSync, readFileSync } from 'node:fs'
import { snapshotRoot } from '../lib/asset-coverage.mjs'
const cfg = JSON.parse(readFileSync(process.argv[2] ?? '/dev/stdin', 'utf8'))
const out = {}
for (const s of cfg.sources ?? []) if (s.root && existsSync(s.root)) out[s.name] = snapshotRoot(s.name, s.root, s)
process.stdout.write(JSON.stringify(out))
