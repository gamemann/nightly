import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { plan } from './assets-inherit.mjs'
import { ownClasses } from './assets-events.mjs'

const row = (pack, weaponId, data = {}, vendoredFrom = '') => ({ pack, weaponId, source: 'audit', vendoredFrom, data: JSON.stringify({ pack, weapon_id: weaponId, animations: [], sounds: [], ...data }) })
const sources = [{ name: 'zee', config: { adapter: 'fc-art' } }, { name: 'fc', config: { adapter: 'fc-art' } }, { name: 'game', config: { eventTable: { linkedSources: ['fc'] } } }]
const gun = (pack, clip) => row(pack, 'ak', { animations: [{ name: clip }], sounds: [{ name: 'shot' }], _files: { anim: `/${pack}.json`, sounds: [{ kind: 'event' }] } })

test('a copy without clips or sounds takes them from the pack its game links', () => {
    const [p] = plan([gun('zee', 'z'), gun('fc', 'f'), row('game', 'assets__guns__ak')], sources)
    assert.deepEqual(p.rec.inherited, { anim: 'fc/ak', sounds: 'fc/ak' })
    assert.equal(p.files.anim, '/fc.json')
    assert.equal(p.files.sounds.length, 1)
})

test('vendoredFrom wins, own clips stay, a second pass changes nothing, a gone donor is dropped', () => {
    const copy = row('game', 'ak', { animations: [{ name: 'own' }] }, 'zee/ak')
    const [p] = plan([gun('zee', 'z'), gun('fc', 'f'), copy], sources)
    assert.equal(p.rec.animations[0].name, 'own')
    assert.deepEqual(p.rec.inherited, { sounds: 'zee/ak' })
    const after = { ...copy, data: JSON.stringify({ ...p.rec, _files: p.files }) }
    assert.equal(plan([gun('zee', 'z'), after], sources).length, 0)
    assert.deepEqual(plan([after], sources)[0].rec.sounds, [])
})

test('a donor found by name must share the mesh; a declared one need not', () => {
    const mesh = (pack, tris) => row(pack, 'ak', { animations: [{ name: pack }], model: { tris } })
    const [p] = plan([mesh('fc', 28000), mesh('zee', 2400), row('game', 'assets__guns__ak', { model: { tris: 2400 } })], sources)
    assert.equal(p.rec.inherited.anim, 'zee/ak')
    assert.equal(plan([mesh('fc', 28000), row('game', 'ak', { model: { tris: 2400 } })], sources).length, 0)
    assert.equal(plan([mesh('fc', 28000), row('game', 'ak', { model: { tris: 2400 } }, 'fc/ak')], sources)[0].rec.inherited.anim, 'fc/ak')
})

test('class tables are found by file name, later blocks winning', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'cls-'))
    mkdirSync(path.join(root, 'game'))
    writeFileSync(path.join(root, 'game', 'zz_weapon_sounds.gd'), 'const MEDIEVAL := {\n\t&"mace": &"bash", &"bow": &"swing",\n}\nconst OWN_REPORT := {&"bow": &"bow_fire", &"x": &"y"}\n')
    const c = ownClasses([root])
    assert.equal(c.get('mace'), 'bash')
    assert.equal(c.get('bow'), 'bow_fire')
})
