// Run: node --test lib/assets-mapscan.test.mjs
// Converted maps by convention: worlds/<s>/<s>.json is found with no hand-written `maps` glob, noise beside it is skipped, an old
// maps/<s>/ definition of a world is not listed twice, and a panel without the checkout stores the audit host's scan.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import os from 'node:os'
import path from 'node:path'
import * as AS from './assets.mjs'
import * as K from './assets-kinds.mjs'
import * as S from './assets-sources.mjs'
import { conventionMaps, MAP_NOISE } from './assets-mapprops.mjs'
import { scan } from './assets-scan.mjs'

process.env.NIGHTLY_ASSETS_DIR = mkdtempSync(path.join(os.tmpdir(), 'mapscan-audit-'))
// A one-quad map in the tier layout (a manifest + bin pair); `dir` is the folder holding <id>.json.
function world(dir, id) {
    mkdirSync(dir, { recursive: true })
    const verts = new Float32Array(4 * 10)
    ;[[0, 0], [1, 0], [1, 1], [0, 1]].forEach(([a, b], i) => verts.set([a * 100, 0, b * 100, 0, 1, 0, a, b, 0, 0], i * 10))
    writeFileSync(path.join(dir, `${id}.bin`), Buffer.concat([Buffer.from(verts.buffer), Buffer.from(new Uint32Array([0, 1, 2, 0, 2, 3]).buffer)]))
    writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ surfaces: [{ material: 'a/b', vertex_offset: 0, vertex_count: 4, index_offset: 160, index_count: 6, colour: [1, 0, 0] }], collision: { hull_offset: 184, hull_count: 0 } }))
}
function pack() {
    const root = mkdtempSync(path.join(os.tmpdir(), 'mapscan-pack-'))
    world(path.join(root, 'worlds', 'alpha'), 'alpha')
    world(path.join(root, 'worlds', 'beta'), 'beta')
    for (const n of ['alpha.doc.json', 'alpha.coverage.json', 'credits.json']) writeFileSync(path.join(root, 'worlds', 'alpha', n), '{}')
    mkdirSync(path.join(root, 'maps', 'alpha'), { recursive: true })
    writeFileSync(path.join(root, 'maps', 'alpha', 'alpha.json'), JSON.stringify({ id: 'alpha', world: { pack: 'alpha' } }))
    world(path.join(root, 'maps', 'gamma'), 'gamma')
    return root
}
const fresh = () => { const db = new DatabaseSync(':memory:'); AS.migrate(db); return db }

test('convention finds worlds/ and maps/ manifests; a pack with neither gets nothing; mapsAuto:false turns it off', () => {
    const root = pack()
    assert.deepEqual(conventionMaps(root), ['worlds/*/*.json', 'maps/*/*.json'])
    assert.deepEqual(conventionMaps(mkdtempSync(path.join(os.tmpdir(), 'empty-'))), [])
    assert.deepEqual(conventionMaps('/nonexistent'), [])
    assert.deepEqual(S.effective({}, [], root).maps, ['worlds/*/*.json', 'maps/*/*.json'])
    assert.deepEqual(S.effective({ maps: ['x/*.json'] }, [], root).maps, ['x/*.json', 'worlds/*/*.json', 'maps/*/*.json'])
    assert.equal(S.effective({ mapsAuto: false }, [], root).maps, undefined)
    assert.deepEqual(S.effective({ rootSnapshot: { maps: ['worlds/*/*.json'] } }, [], '/nonexistent').maps, ['worlds/*/*.json'])   // the panel: the snapshot stands in
    assert.ok(S.effective({}, [], root).kindRules.some((r) => r.derived === 'map-props'), 'a map pack derives its prop rules')
})
test('noise files beside a world are no map', () => {
    for (const f of ['worlds/a/a.doc.json', 'worlds/a/a.coverage.json', 'worlds/a/credits.json', 'worlds/a/CREDITS.json']) assert.ok(MAP_NOISE.test(f), f)
    for (const f of ['worlds/a/a.json', 'maps/a/a.json', 'worlds/a/docs.json']) assert.ok(!MAP_NOISE.test(f), f)
})
test('scan: worlds listed once each, the old definition of a world is skipped, a map with no world stays', () => {
    const root = pack(), db = fresh(), logs = []
    S.add(db, { name: 'p-maps', root })
    const items = scan(AS.context(db), { mapsOnly: true, onLog: (m) => logs.push(m) })
    assert.deepEqual(items.map((e) => e.rec.weapon_id).sort(), ['alpha', 'beta', 'gamma'], logs.join('\n'))
    const by = Object.fromEntries(items.map((e) => [e.rec.weapon_id, e.rec.model.glb]))
    assert.deepEqual(by, { alpha: 'worlds/alpha/alpha.json', beta: 'worlds/beta/beta.json', gamma: 'maps/gamma/gamma.json' })
    assert.ok(items.every((e) => e.kind === 'map'))
})
test('a root missing on this host is not scanned and its scan rows are not pruned', () => {
    const root = pack(), db = fresh()
    S.add(db, { name: 'p-maps', root })
    assert.equal(AS.scanInto(db, {}).added, 3)
    S.set(db, 'p-maps', { root: '/nonexistent/p-maps' })
    const r = AS.scanInto(db, {})
    assert.equal(db.prepare("SELECT COUNT(*) n FROM AssetWeapon WHERE pack = 'p-maps'").get().n, 3, JSON.stringify(r))
})
test('ingestScan stores the exported entries, rebases @audit paths, prunes a deleted world', () => {
    const root = pack(), src = fresh()
    S.add(src, { name: 'p-maps', root })
    const items = scan(AS.context(src), { mapsOnly: true })
    const doc = { schema: 'rsi-scan/1', packs: ['p-maps'], entries: items.map((e) => ({ rec: e.rec, kind: e.kind, files: { ...e.files, glb: e.files.glb.replace(process.env.NIGHTLY_ASSETS_DIR, '@audit') } })) }
    const db = fresh()
    S.add(db, { name: 'p-maps', root: '/nonexistent/p-maps' })
    const r = AS.ingestScan(db, doc, { auditDir: '/panel/rsi-assets' })
    assert.equal(r.added, 3)
    const row = AS.show(db, 'p-maps/alpha')
    assert.equal(row.kind, 'map'); assert.equal(row.source, 'scan')
    assert.ok(row.data._files.glb.startsWith('/panel/rsi-assets/map-glb/p-maps/'), row.data._files.glb)
    assert.equal(AS.ingestScan(db, doc, { auditDir: '/panel/rsi-assets' }).updated, 3)
    doc.entries = doc.entries.filter((e) => e.rec.weapon_id !== 'beta')
    assert.equal(AS.ingestScan(db, doc, { auditDir: '/panel/rsi-assets' }).pruned, 1)
    assert.equal(db.prepare("SELECT COUNT(*) n FROM AssetWeapon WHERE pack = 'p-maps'").get().n, 2)
    assert.throws(() => AS.ingestScan(db, { entries: [] }), /not a scan export/)
})
test('chk-maps-in-nightly: flags a repo whose maps are not all on the board, clean when they are', async () => {
    const { spawnSync } = await import('node:child_process')
    const { chmodSync } = await import('node:fs')
    const games = mkdtempSync(path.join(os.tmpdir(), 'chk-games-'))
    for (const s of ['alpha', 'beta']) world(path.join(games, 'x-maps', 'worlds', s), s)
    const fake = path.join(games, 'nightly'), rows = (ids) => JSON.stringify(ids.map((weaponId) => ({ weaponId })))
    const run = (ids) => { writeFileSync(fake, `#!/bin/sh\necho '${rows(ids)}'\n`); chmodSync(fake, 0o755); return spawnSync('bash', [path.join(import.meta.dirname, '../scripts/chk-maps-in-nightly.sh')], { env: { ...process.env, GAMES_ROOT: games, NIGHTLY: fake }, encoding: 'utf8' }) }
    const gap = run(['alpha']), none = run([]), ok = run(['alpha', 'beta'])
    assert.equal(gap.status, 1); assert.match(gap.stdout, /FLAG maps-missing: x-maps 1 of 2 .*beta/)
    assert.equal(none.status, 1); assert.match(none.stdout, /FLAG maps-pack-missing: x-maps has 2/)
    assert.equal(ok.status, 0, ok.stdout)
})
