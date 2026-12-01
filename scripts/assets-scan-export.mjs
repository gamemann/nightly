#!/usr/bin/env node
// Audit-host side of the map scan: reads the `nightly assets config --all --json` file (argv[2]), scans the converted maps of every source whose
// root exists on THIS host (worlds/<s>/<s>.json and maps/<s>/<s>.json by convention, plus the hand-written `maps` globs) and prints an rsi-scan/1
// document on stdout: {schema, packs, entries: [{rec, files, kind}]}. The viewer GLBs are written under argv[3] (map-glb/<pack>/<id>.glb, plus the
// texture cache) and referenced as `@audit/...`; the job syncs that folder to the panel's data/rsi-assets and stores the document with
// `nightly assets scan-ingest -`. No database. The panel has no checkouts, so it cannot scan for itself (job rsi-audit.sh).
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
const cfg = JSON.parse(readFileSync(process.argv[2] ?? '/dev/stdin', 'utf8'))
const dir = path.resolve(process.argv[3] ?? '.')
mkdirSync(dir, { recursive: true })
process.env.NIGHTLY_ASSETS_DIR = dir
const { scan } = await import('../lib/assets-scan.mjs')
const sources = (cfg.sources ?? []).filter((s) => s.root && existsSync(s.root)).map(({ name, type, root, ...config }) => ({ name, type, root, enabled: true, config }))
const kinds = (cfg.kinds ?? []).map((k) => ({ ...k }))
const items = scan({ sources, kinds }, { mapsOnly: true, onLog: (m) => process.stderr.write(`scan: ${m}\n`) })
const prefix = dir + path.sep
const fix = (o) => (Array.isArray(o) ? o.map(fix) : o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, fix(v)])) : typeof o === 'string' && o.startsWith(prefix) ? `@audit/${o.slice(prefix.length)}` : o)
process.stdout.write(JSON.stringify({ schema: 'rsi-scan/1', packs: sources.map((s) => s.name), entries: items.map((e) => ({ rec: e.rec, files: fix(e.files), kind: e.kind })) }))
