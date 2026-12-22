// Run: node --test lib/map-originals.test.mjs
// The originals job: which BSP a map came from, one GLB per BSP with a record, attached to the map rows and kept over a rescan, and the gaps listed.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import os from 'node:os'
import path from 'node:path'
import * as AS from './assets.mjs'
import * as S from './assets-sources.mjs'
import { PLAN_SCHEMA, buildOriginal, coverageText, ingestOriginals, isCurrent, makeIndex, missingModule, originalsCoverage, planOriginals, resolveOriginal } from './map-originals.mjs'
import { readModel } from './glb.mjs'
import { validateConfig } from './assets-sources.mjs'

const tmp = (n) => mkdtempSync(path.join(os.tmpdir(), `orig-${n}-`))
const sha = (s) => createHash('sha256').update(s).digest('hex')
const put = (f, text) => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, typeof text === 'string' ? text : JSON.stringify(text)); return f }

function library() {
    const d = tmp('lib')
    put(path.join(d, 'store', sha('one'), 'anything.bsp'), 'one')
    put(path.join(d, 'raw/deep/de_two.bsp'), 'two')
    put(path.join(d, 'raw/other/de_two.BSP'), 'two, and a longer build')
    put(path.join(d, 'raw/empty.bsp'), '')
    put(path.join(d, 'kept/dm_three/dm_three.bsp'), 'three')
    put(path.join(d, 'kept/dm_three/SOURCE.txt'), 'map: dm_three\nsource: /x\npage: https://steamcommunity.com/sharedfiles/filedetails/?id=1234567\nused by: a-maps:three, b-maps:drei\n')
    symlinkSync(path.join(d, 'kept'), path.join(d, 'raw/linked'))
    return d
}
const resolver = (d) => { const index = makeIndex([d]), m = tmp('man'); let n = 0; return (json, over = {}) => { const r = resolveOriginal({ pack: 'p-maps', id: 'zz', manifest: put(path.join(m, String(n++), `${over.stem ?? 'zz'}.json`), json), ...over }, index); return r.file ? [r.how, path.basename(r.file), r.sha] : r } }

test('resolve: the recorded hash first, then notes, credits, page and name; the largest build of a name wins', () => {
    const at = resolver(library())
    assert.deepEqual(at({ source: { sha256: sha('one') } }), ['sha', 'anything.bsp', sha('one')])
    assert.deepEqual(at({ source_frame: { sha256: sha('three') } }), ['sha', 'dm_three.bsp', sha('three')])
    assert.deepEqual(at({}, { pack: 'a-maps', id: 'three' }), ['used-by', 'dm_three.bsp', sha('three')])
    assert.deepEqual(at({ attribution: 'Converted from de_two.bsp by X' }), ['credits', 'de_two.BSP', sha('two, and a longer build')])
    assert.deepEqual(at({ licence: { url: 'https://steamcommunity.com/sharedfiles/filedetails/?id=1234567' } }), ['page', 'dm_three.bsp', sha('three')])
    assert.deepEqual(at({ source: 'dm_three.bsp' }), ['name', 'dm_three.bsp', sha('three')])
    assert.equal(at({}, { stem: 'de_two' })[0], 'name')
})
test('resolve: a map without a file says why, and one made by hand is told apart from one that lost its source', () => {
    const at = resolver(library())
    assert.equal(at({}).handmade, true)
    assert.match(at({ source: { file: 'gone.bsp' } }).reason, /gone\.bsp.*none of the searched/)
    assert.equal(at({ source: { file: 'gone.bsp' } }).handmade, undefined)
    assert.match(at({ source: 'x.vpk' }).reason, /not a Source 1 BSP/)
    assert.match(at({}, { stem: 'empty' }).reason, /made by hand/)   // an empty file is no map
})
test('resolve: hashes are remembered by size and time', () => {
    const d = library(), f = path.join(d, 'raw/deep/de_two.bsp'), hashes = {}
    makeIndex([d], { hashes }).bySha(sha('two'), ['de_two'])
    assert.equal(hashes[f][2], sha('two'))
    hashes[f][2] = 'f'.repeat(64)
    assert.equal(makeIndex([d], { hashes }).bySha('f'.repeat(64), ['de_two']).file, f)
})

test('plan: the materials and models unpacked beside a copy of the BSP go with it, and their key follows the files', () => {
    const d = library(), m = put(path.join(tmp('pl'), 'zz.json'), { source: { sha256: sha('two') } })
    const plan = () => planOriginals([{ pack: 'p', id: 'zz', manifest: m }], makeIndex([d])).entries[0]
    assert.equal(plan().content, undefined)
    put(path.join(d, 'addon/maps/two_b.bsp'), 'two'); put(path.join(d, 'addon/materials/x/a.vmt'), 'a'); put(path.join(d, 'addon/sound/s.wav'), 's')
    const a = plan()
    assert.equal(a.content.dir, path.join(d, 'addon'))
    put(path.join(d, 'addon/models/b.mdl'), 'b')
    assert.notEqual(plan().content.key, a.content.key)
    put(path.join(d, 'other/maps/six.bsp'), 'six'); put(path.join(d, 'other/materials/y.vmt'), 'y')   // same size, another map
    assert.equal(plan().content.dir, path.join(d, 'addon'))
})

// stands in for the converter's `original` command: a one-quad map with one textured, one missing and one plain-colour material
const FAKE = (texture) => (_cmd, argv) => {
    const out = argv[argv.indexOf('--out') + 1]
    const pos = new Float32Array([0, 0, 0, 10, 0, 0, 10, 0, 10, 0, 0, 10]), nor = new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), uv = new Float32Array(8)
    writeFileSync(out + '.bin', Buffer.concat([pos, nor, uv, new Uint32Array([0, 1, 2, 0, 2, 3])].map((a) => Buffer.from(a.buffer))))
    const surface = (material, more) => ({ material, vertex_count: 4, position_offset: 0, normal_offset: 48, uv_offset: 96, index_offset: 128, index_count: 6, ...more })
    writeFileSync(out + '.json', JSON.stringify({ format: 'gs-bsp-mesh', surfaces: [surface('a/lost'), surface('a/water', { colour: [0, 0, 1] }), ...(texture ? [surface('a/b', { orig: texture })] : [])],
        original: { game: 'cstrike', materials: 3, textured: 1, missing_textures: { 'a/lost': 'no such file' }, no_texture: { 'a/water': 'water' }, models: 2, placements: 5, missing_models: { 'models/x.mdl': 'not found' } } }))
}
const converter = () => { const d = tmp('conv'); put(path.join(d, 'gsbsp/original.py'), 'FORMAT = 3\n'); return put(path.join(d, 'bsp.py'), '') }
const opts = (d, run) => ({ bspPy: converter(), workDir: path.join(d, 'work'), cacheDir: path.join(d, 'cache'), run })

test('build: one GLB and one record per BSP, with what is still missing; the scratch folder is gone after', () => {
    const d = tmp('build'), store = path.join(d, 'store'), id = sha('one')
    const r = buildOriginal(id, 'x.bsp', store, opts(d, FAKE()))
    assert.equal(r.error, undefined)
    assert.equal(r.format, 3); assert.equal(r.tris, 4); assert.equal(r.game, 'cstrike'); assert.equal(r.materials, 2)
    assert.deepEqual([r.noTextureCount, r.noTexture, r.missingModelCount, r.missingModels], [1, ['a/lost: no such file'], 1, ['models/x.mdl: not found']])
    assert.ok(readModel(path.join(store, `${id}.glb`)).json.meshes.length >= 1)
    assert.deepEqual(JSON.parse(readFileSync(path.join(store, `${id}.json`), 'utf8')), r)
    assert.deepEqual(readdirSync(path.join(d, 'work')), [])
})
test('build: a failure is recorded, a missing Python module by name', () => {
    const d = tmp('bad'), store = path.join(d, 'store'), fail = (stderr) => () => { throw Object.assign(new Error('x'), { stderr }) }
    assert.match(buildOriginal(sha('a'), 'x.bsp', store, opts(d, fail('boom\nbad bsp'))).error, /converter failed: bad bsp/)
    assert.match(buildOriginal(sha('a'), 'x.bsp', store, opts(d, fail("ModuleNotFoundError: No module named 'numpy'"))).error, /'numpy'.*pip install numpy/)
    assert.ok(existsSync(path.join(store, `${sha('a')}.json`)) && !existsSync(path.join(store, `${sha('a')}.glb`)))
    assert.equal(missingModule('fine'), '')
})
test('a record is built again for a new converter format, and for new game content only when it missed something', () => {
    const now = { format: 3, content: 'b' }, rec = { version: 1, format: 3, content: 'a' }
    assert.equal(isCurrent(rec, now), true)
    assert.equal(isCurrent({ ...rec, noTextureCount: 2 }, now), false)
    assert.equal(isCurrent({ ...rec, noTextureCount: 2, content: 'b' }, now), true)
    assert.equal(isCurrent({ ...rec, format: 2 }, now), false)
    assert.equal(isCurrent({ ...rec, error: 'permission denied' }, now), false)
    assert.equal(isCurrent(null, now), false)
})

function board() {
    const db = new DatabaseSync(':memory:'); AS.migrate(db)
    S.add(db, { name: 'p-maps', root: '/nonexistent/p-maps' })
    const entry = (id) => ({ kind: 'map', rec: { pack: 'p-maps', weapon_id: id, model: { glb: `worlds/${id}/${id}.json`, tris: 2 }, textures: [], animations: [], sounds: [], map: { layout: 'mesh', tris: 2 } }, files: { glb: `@audit/map-glb/p-maps/${id}.glb`, textures: [], sounds: [] } })
    const doc = { schema: 'rsi-scan/1', packs: ['p-maps'], entries: ['full', 'part', 'gone', 'hand', 'late'].map(entry) }
    const auditDir = tmp('audit'), store = path.join(auditDir, 'map-originals')
    AS.ingestScan(db, doc, { auditDir })
    for (const [n, rec] of [['full', { tris: 9 }], ['part', { tris: 9, noTextureCount: 1, noTexture: ['a/lost: gone'], missingModelCount: 0 }]]) { put(path.join(store, `${sha(n)}.json`), rec); put(path.join(store, `${sha(n)}.glb`), 'glb') }
    const plan = { schema: PLAN_SCHEMA, entries: [
        ...['full', 'part', 'late'].map((id) => ({ pack: 'p-maps', id, sha: sha(id), source: `${id}.bsp`, how: 'sha', file: `/secret/${id}.bsp` })),
        { pack: 'p-maps', id: 'gone', reason: 'its BSP is gone' }, { pack: 'p-maps', id: 'hand', reason: 'made by hand', handmade: true }, { pack: 'p-maps', id: 'nope', reason: 'x' }] }
    return { db, doc, auditDir, store, plan }
}
test('ingest attaches originals, a rescan keeps them, and the coverage flags only gaps someone can close', () => {
    const { db, doc, auditDir, store, plan } = board()
    assert.equal(originalsCoverage(db).flags.length, 5)
    assert.deepEqual(ingestOriginals(db, plan, { auditDir }), { updated: 5, withOriginal: 2, without: 3, notBuilt: 1, noRow: 1 })
    const row = (id) => AS.show(db, `p-maps/${id}`).data
    assert.equal(row('full')._files.original, path.join(store, `${sha('full')}.glb`))
    assert.equal(row('full').map.original.source, 'full.bsp')
    assert.ok(!JSON.stringify(row('full')).includes('/secret/'), 'the plan host path stays out of the database')
    assert.equal(row('gone')._files.original, undefined)
    AS.ingestScan(db, doc, { auditDir })
    assert.equal(row('full').map.original.tris, 9)
    assert.equal(row('full')._files.original, path.join(store, `${sha('full')}.glb`))
    assert.equal(ingestOriginals(db, plan, { auditDir }).updated, 0)
    const c = originalsCoverage(db)
    assert.deepEqual(c.packs['p-maps'], { maps: 5, original: 2, complete: 1, handmade: 1, missing: 2 })
    assert.deepEqual(c.flags.map((f) => [f.id, f.code]), [['gone', 'original-no-bsp'], ['late', 'original-not-built'], ['part', 'original-incomplete']])
    assert.match(coverageText(c), /FLAG original-incomplete: p-maps\/part misses 1 material\(s\): a\/lost/)
    assert.deepEqual(c.maps.find((m) => m.id === 'full'), { pack: 'p-maps', id: 'full', rel: 'worlds/full/full.json' })
    assert.throws(() => ingestOriginals(db, {}, { auditDir }), /not an originals plan/)
})
test('an original stored before this job (borrowed textures) counts as a gap', () => {
    const { db } = board(), r = db.prepare("SELECT id, data FROM AssetWeapon WHERE weaponId = 'full'").get(), data = JSON.parse(r.data)
    data.map.original = { source: 'full.bsp', tris: 3 }
    db.prepare('UPDATE AssetWeapon SET data = ? WHERE id = ?').run(JSON.stringify(data), r.id)
    assert.match(originalsCoverage(db).flags.find((f) => f.id === 'full').msg, /old export/)
})

test('map-originals.sh: plan, ship, build, ingest and check in one run; the second run builds nothing', () => {
    const d = tmp('job'), lib = library(), root = path.join(d, 'p-maps'), calls = path.join(d, 'calls')
    put(path.join(root, 'worlds/three/three.json'), { source: { sha256: sha('three') } })
    put(path.join(lib, 'kept/dm_three/materials/a/w.vmt'), 'w')
    const py = converter()
    // a converter that writes a valid one-quad map, in place of bsp.py
    put(py, `import json, struct, sys
out = sys.argv[sys.argv.index("--out") + 1]
open(${JSON.stringify(calls)}, "a").write("x")
loose = sys.argv[sys.argv.index("--content") + 1]
assert open(loose + "/materials/a/w.vmt").read() == "w"
open(out + ".bin", "wb").write(struct.pack("<12f", 0,0,0, 10,0,0, 10,0,10, 0,0,10) + struct.pack("<12f", *([0,1,0] * 4)) + bytes(32) + struct.pack("<6I", 0,1,2,0,2,3))
json.dump({"format": "gs-bsp-mesh", "surfaces": [{"material": "a/w", "colour": [0,0,1], "vertex_count": 4, "position_offset": 0, "normal_offset": 48, "uv_offset": 96, "index_offset": 128, "index_count": 6}], "original": {"materials": 1, "no_texture": {"a/w": "water"}}}, open(out + ".json", "w"))
`)
    const cli = path.join(d, 'nightly')
    writeFileSync(cli, `#!/bin/sh
case "$2" in
config) echo '${JSON.stringify({ sources: [{ name: 'p-maps', root, mapOriginalRoots: [lib] }] })}' ;;
originals) [ "$3" = --json ] && echo '{"maps":[{"pack":"p-maps","id":"three","rel":"worlds/three/three.json"}]}' || echo checked ;;
originals-ingest) cat > ${d}/ingested ;;
esac
`); chmodSync(cli, 0o755)
    const store = path.join(d, 'assets/map-originals')
    const run = () => spawnSync('bash', [path.join(import.meta.dirname, '../scripts/map-originals.sh')], { encoding: 'utf8', env: { ...process.env, NIGHTLY: cli, NIGHTLY_NODE: process.execPath, PATH: `${path.dirname(process.execPath)}:${process.env.PATH}`, MAP_ORIGINALS_CONF: '', MAP_ORIGINALS_HOST: '', MAP_ORIGINALS_STATE: path.join(d, 'state'), MAP_ORIGINALS_WORK: path.join(d, 'work'), MAP_ORIGINALS_STORE: store, MAP_CONVERTER: py } })
    const a = run()
    assert.equal(a.status, 0, a.stdout + a.stderr)
    assert.match(a.stdout, /checked/)
    assert.ok(existsSync(path.join(store, `${sha('three')}.glb`)), a.stderr)
    assert.equal(JSON.parse(readFileSync(path.join(d, 'ingested'), 'utf8')).entries[0].sha, sha('three'))
    assert.equal(run().status, 0)
    assert.equal(readFileSync(calls, 'utf8'), 'x')
})
test('planOriginals keeps one entry per map', () => {
    const d = library(), m = put(path.join(tmp('pl'), 'zz.json'), {})
    assert.deepEqual(planOriginals([{ pack: 'p', id: 'zz', manifest: m }, { pack: 'p', id: 'yy', manifest: '/nonexistent.json' }], makeIndex([d])).entries.map((e) => [e.id, !!e.reason]), [['zz', true], ['yy', true]])
})
test('source config: the retired converter keys still parse', () => {
    validateConfig({ mapOriginalRoots: ['/x'], mapOriginalConverter: ['conv', '{input}', '{out}'] })
})
