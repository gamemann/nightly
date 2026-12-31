import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { attachCaptures, capturePlan, signature } from './assets-captures.mjs'
import * as A from './assets.mjs'
import * as S from './assets-sources.mjs'

test('a capture attaches to the game row and the pack row, and goes stale when the weapon changes', () => {
    const db = new DatabaseSync(':memory:')
    A.migrate(db)
    S.add(db, { name: 'fc-weapons', root: '/nonexistent/p' })
    S.add(db, { name: 'game-fatal-contact', root: '/nonexistent/g', config: { eventTable: { file: 'x.gd', linkedSources: ['fc-weapons'] } } })
    const rec = (pack, id, tris) => ({ pack, weapon_id: id, kind: 'weapon', model: { tris }, animations: [], sounds: [], textures: [], flags: [] })
    A.upsert(db, rec('game-fatal-contact', 'ak47', 10), {}, { source: 'scan', kind: 'weapon' })
    A.upsert(db, rec('fc-weapons', 'rifles__ak47', 10), {}, { source: 'scan', kind: 'weapon' })
    A.upsert(db, rec('game-fatal-contact', 'm4a1', 10), {}, { source: 'scan', kind: 'weapon' })
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cap-'))
    mkdirSync(path.join(dir, 'fatal-contact', 'ak47'), { recursive: true })
    writeFileSync(path.join(dir, 'fatal-contact', 'ak47', 'fire.mp4'), 'x')
    writeFileSync(path.join(dir, 'secret.mp4'), 'x')
    writeFileSync(path.join(dir, 'fatal-contact', 'manifest.json'), JSON.stringify({ items: { ak47: { capturedAt: 't1', build: 'v0.1.120, gs-sim v0.2.53', clips: { fire: { file: 'ak47/fire.mp4', frames: 30, fps: 30, peakDb: -3 }, idle: { file: '../secret.mp4', frames: 1, fps: 30, peakDb: -3 } } } } }))
    assert.equal(attachCaptures(db, { dir }), 2)
    const get = (pack) => JSON.parse(db.prepare('SELECT data FROM AssetWeapon WHERE pack = ? ORDER BY weaponId LIMIT 1').get(pack).data)
    assert.equal(get('fc-weapons').captures.stale, false)
    assert.deepEqual(get('game-fatal-contact')._files.videos.map((v) => v.name), ['fire'], 'a clip outside the game folder is not attached')
    assert.equal(get('game-fatal-contact').captures.build, 'v0.1.120, gs-sim v0.2.53')
    A.upsert(db, rec('fc-weapons', 'smg__mp5', 10), {}, { source: 'scan', kind: 'weapon' })
    assert.deepEqual(capturePlan(db, 'fatal-contact'), [{ id: 'm4a1', why: 'never captured' }, { id: 'mp5', why: 'never captured' }], 'a linked pack\'s weapons are captured in the game')
    A.upsert(db, rec('game-fatal-contact', 'ak47', 99), {}, { source: 'scan', kind: 'weapon' })
    attachCaptures(db, { dir })
    assert.equal(get('game-fatal-contact').captures.stale, true)
    A.upsert(db, { ...rec('fc-weapons', 'models__plasma_rifle', 10), kind: 'grenade' }, {}, { source: 'scan', kind: 'grenade' })
    const file = path.join(dir, 'fatal-contact', 'manifest.json'), m = JSON.parse(readFileSync(file, 'utf8'))
    m.items.beamer = { capturedAt: 't2', build: 'b', model: 'plasma_rifle', clips: { fire: { file: 'ak47/fire.mp4', frames: 30, fps: 30, peakDb: -3 } } }
    writeFileSync(file, JSON.stringify(m))
    assert.equal(attachCaptures(db, { dir }), 3)
    assert.equal(JSON.parse(db.prepare("SELECT data FROM AssetWeapon WHERE weaponId = 'models__plasma_rifle'").get().data).captures.item, 'beamer', 'found by the model the game drew')
    assert.notEqual(signature(rec('a', 'b', 1)), signature(rec('a', 'b', 2)))
    assert.notEqual(signature(rec('a', 'b', 1)), signature({ ...rec('a', 'b', 1), textures: [{ name: 't', w: 8, h: 8, bytes: 9 }] }))
})
