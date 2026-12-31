import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { syncSchema } from './bootstrap.mjs'
import * as M from './map-mappings.mjs'

const report = (entries) => ({ format: M.REPORT_FORMAT, version: 1, map: 'm1', game: 'g', entries })
const e = (original, extra = {}) => ({ kind: 'texture', original, replacement: 'wood', count: 2, ...extra })

test('a report replaces its map rows and nothing else', () => {
    const db = new DatabaseSync(':memory:')
    syncSchema(db)
    assert.equal(M.ingestReport(db, report([e('a/b'), e('a/c', { unmapped: true })]), { pack: 'g-maps', mapId: 'm1' }), 2)
    M.ingestReport(db, report([e('a/b')]), { pack: 'g-maps', mapId: 'm2' })
    assert.equal(M.ingestReport(db, report([e('a/d')]), { pack: 'g-maps', mapId: 'm1' }), 1)
    assert.equal(db.prepare('SELECT COUNT(*) c FROM MapMappingUse').get().c, 2)
    assert.throws(() => M.ingestReport(db, {}, { pack: 'g-maps', mapId: 'm1' }))
    db.close()
})

const inTmp = (fn) => { const dir = mkdtempSync(path.join(tmpdir(), 'mm-')); try { return fn(dir) } finally { rmSync(dir, { recursive: true, force: true }) } }
const put = (dir, name, text) => { const f = path.join(dir, name); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, text); return f }
const sound = [{ kind: 'sound', original: 'Doors.Shut', replacement: 'door_close', count: 1 }]

test('a bundle is checked, ingested and its files served, never from outside the data folder', () => inTmp((dir) => {
    const db = new DatabaseSync(':memory:')
    syncSchema(db)
    const rep = path.join(dir, 'rep'), data = path.join(dir, 'data')
    assert.match(M.checkBundle(rep), /no such folder/)
    put(rep, 'g-maps/g.m1.mappings.json', JSON.stringify(report(sound)))
    put(rep, 'sounds/original/doors/shut1.wav', 'x')
    put(rep, 'sounds/original/index.json', JSON.stringify({ 'Doors.Shut': 'doors/shut1.wav', evil: '../../../../secret.wav' }))
    put(rep, 'sounds/replacement/door_close.ogg', 'x')
    put(rep, 'models/kit/Box.glb', 'x')
    put(dir, 'secret.wav', 'x')
    const counts = { originalSounds: 2, replacementSounds: 1, models: 1 }
    put(rep, 'bundle.json', JSON.stringify({ packs: { 'g-maps': 2 }, ...counts }))
    assert.match(M.checkBundle(rep), /not a complete copy \(g-maps 1 of 2/)
    put(rep, 'bundle.json', JSON.stringify({ packs: { 'g-maps': 1 }, ...counts }))
    assert.equal(M.checkBundle(rep), null)

    M.ingestReport(db, report([e('old')]), { pack: 'g-maps', mapId: 'gone' })
    db.exec("INSERT INTO map_mapping (scope, kind, original, replacement) VALUES ('global', 'texture', 'mine', 'wood')")
    assert.deepEqual(M.ingestDir(db, rep), { maps: 1, rows: 1, failed: 0, dropped: 1 })
    assert.equal(db.prepare('SELECT COUNT(*) c FROM map_mapping').get().c, 1)
    put(data, 'map-mappings/cache/old', 'x')
    assert.deepEqual(M.copyFiles(data, rep), { sounds: 2, models: 1 })
    assert.deepEqual(M.copyFiles(data, rep), { sounds: 0, models: 0 })
    assert.ok(!existsSync(path.join(data, 'map-mappings/cache')))
    assert.deepEqual(M.missingFiles(db, data), { originalSounds: 0, replacementSounds: 0, models: 0 })
    assert.ok(M.soundFile(data, 'original', 'Doors.Shut').endsWith('shut1.wav'))
    assert.ok(M.soundFile(data, 'original', 'doors\\shut1.wav'))
    for (const bad of ['evil', '../../../secret.wav', '..', '', 'constructor']) assert.equal(M.soundFile(data, 'original', bad), null)
    assert.equal(M.soundFile(data, '../..', 'secret.wav'), null)
    assert.ok(M.modelFile(data, 'lib/x', 'kit/Box.gltf'))
    assert.equal(M.modelFile(data, '../../../secret', null), null)
    db.close()
}))

test('a map found twice in a repo is reported once, from the copy nearest the root', () => inTmp((dir) => {
    for (const d of ['worlds/a', 'maps/a/worlds/a']) { put(dir, `${d}/a.json`, '{}'); put(dir, `${d}/a.coverage.json`, '{}') }
    assert.deepEqual(M.manifestsUnder(dir), [path.join(dir, 'worlds/a/a.json')])
}))

test('the panel rows of an original are the ones the converter would use', () => {
    const on = (kind, original, matching, name) => M.rowApplies({ kind, original, matching }, name)
    assert.ok(on('texture', 'brick/*', 'pattern', 'brick/wall01'))
    assert.ok(!on('texture', 'brick/*', 'exact', 'brick/wall01'))
    assert.ok(on('model', '^props/crate', 'pattern', 'models/props/Crate01.mdl'))
    assert.ok(on('model', 'models/a.mdl', 'exact', 'a.mdl'))
    assert.ok(on('class', 'func_*', 'exact', 'func_door'))
    assert.ok(!on('model', '(', 'pattern', 'a.mdl'))
})

test('saving a row keeps the data the form does not show', () => {
    assert.equal(M.rowData('texture', '{"water":1}', { tint: '#FFAA00' }), '{"water":1,"tint":"#ffaa00"}')
    assert.equal(M.rowData('texture', '{"tint":"#ffaa00"}', {}), '{}')
    assert.equal(M.rowData('class', '{"component":"door"}', { replacement: 'mover' }), '{"component":"door"}')
    assert.throws(() => M.rowData('texture', null, { tint: 'red' }), /tint/)
})

test('rows are refused as the converter refuses them', () => {
    const row = { scope: 'global', kind: 'model', original: 'models/a.mdl', replacement: 'lib/x', licence: 'CC0-1.0', matching: 'exact' }
    assert.equal(M.checkRow(row), null)
    assert.match(M.checkRow({ ...row, licence: '' }), /licence/)
    assert.match(M.checkRow({ ...row, scope: 'map', game: 'g' }), /map/)
    assert.match(M.checkRow({ ...row, kind: 'class', replacement: 'door' }), /class/)
    assert.match(M.checkRow({ ...row, matching: 'pattern', original: '(' }), /bad pattern/)
})
