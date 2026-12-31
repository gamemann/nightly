import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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

test('ingestDir reads <pack>/ folders and sounds are copied once, never outside the data folder', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mm-'))
    try {
        const db = new DatabaseSync(':memory:')
        syncSchema(db)
        mkdirSync(path.join(dir, 'rep', 'g-maps'), { recursive: true })
        writeFileSync(path.join(dir, 'rep', 'g-maps', 'g.m1.mappings.json'), JSON.stringify(report([{ kind: 'sound', original: 'doors/a.wav', replacement: 'door_close', count: 1 }])))
        assert.deepEqual(M.ingestDir(db, path.join(dir, 'rep')), { maps: 1, rows: 1, failed: 0 })
        mkdirSync(path.join(dir, 'snd'), { recursive: true })
        writeFileSync(path.join(dir, 'snd', 'door_close.ogg'), 'x')
        assert.deepEqual(M.copySounds(db, dir, { replacement: [path.join(dir, 'snd')] }), { original: 0, replacement: 1, missing: 0 })
        assert.ok(M.soundFile(dir, 'replacement', 'door_close'))
        assert.equal(M.soundFile(dir, 'replacement', '../../../snd/door_close'), null)
        db.close()
    } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('rows are refused as the converter refuses them', () => {
    const row = { scope: 'global', kind: 'model', original: 'models/a.mdl', replacement: 'lib/x', licence: 'CC0-1.0', matching: 'exact' }
    assert.equal(M.checkRow(row), null)
    assert.match(M.checkRow({ ...row, licence: '' }), /licence/)
    assert.match(M.checkRow({ ...row, scope: 'map', game: 'g' }), /map/)
    assert.match(M.checkRow({ ...row, matching: 'pattern', original: '(' }), /bad pattern/)
})
