// Run: node --test lib/assets-events.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { eventGames, snapshotEvents, parseEventTable, kindOfBehaviour, idCandidates, eventSounds, kindOfName, parseClassBlock, parseStockMap, fallbackSound } from './assets-events.mjs'
import { packMatch } from './assets-scan.mjs'

const TABLE = `
const SHOT := &"weapon_shot"
const SWING := &"weapon_swing"
static var _SPEC = {
    SHOT: Spec.Voice.GUN,
    SWING: Spec.Voice.WHOOSH,
}
static func weapon_sound(kind: int) -> StringName:
\tmatch kind:
\t\tKIND_SHOT:
\t\t\treturn SHOT
\t\tKIND_SWING:
\t\t\treturn SWING
`
test('kindOfBehaviour maps behaviour names through a configurable table', () => {
    for (const [b, k] of [['hitscan', 'shot'], ['melee', 'swing'], ['projectile', 'spawn'], ['beam', 'beam'], ['thrown', 'throw'], ['', 'shot']]) assert.equal(kindOfBehaviour(b), k, b)
    assert.equal(kindOfBehaviour('laser', [['laser', 'zap']]), 'zap')
})
test('parseEventTable reads an inline audio table', () => {
    const t = parseEventTable(TABLE)
    assert.deepEqual(Object.keys(t).sort(), ['shot', 'swing'])
    assert.equal(t.shot.event, 'weapon_shot')
    assert.equal(t.shot.voice, 'GUN')
})
test('packMatch finds a pack asset by normalised id', () => {
    const e = [{ rec: { weapon_id: 'zz_ak' } }, { rec: { weapon_id: 'battle_rifle' } }]
    assert.equal(packMatch('battle-rifle', e), e[1])
    assert.equal(packMatch('nothing_like_it', e), null)
})

test('idCandidates lists the id, def id, path tail and glb stem once each', () => {
    const c = idCandidates({ weapon_id: 'assets__guns__bullpup', def_id: 'bullpup_rifle', model: { glb: 'models/bullpup.glb' } })
    assert.deepEqual(c, ['assets__guns__bullpup', 'bullpup_rifle', 'bullpup'])
})
test('a game row inherits the sound of the linked pack definition of the same id; an unknown id plays the fallback class', () => {
    const g = { game: 'game-x', file: 'audio.gd', behaviourKinds: [['melee', 'swing']], table: { shot: { event: 'ev_shot' }, swing: { event: 'ev_swing' } },
        fallback: { event: 'class', file: 'zee_weapon_sound.gd' }, defs: new Map([['pack-a', new Map([['sword', 'melee'], ['gun', 'hitscan']])]]) }
    const row = (id, pack = 'game-x') => ({ pack, weapon_id: id, sounds: [] })
    assert.equal(eventSounds(row('sword'), [g])[0].event, 'ev_swing')
    assert.equal(eventSounds(row('gun'), [g])[0].event, 'ev_shot')
    assert.equal(eventSounds(row('frag_grenade'), [g])[0].event, 'class:throw')
    assert.deepEqual(eventSounds(row('frag_grenade', 'other-pack'), [g]), [])
    assert.equal(kindOfName('assets__kit__combat_knife'), 'swing')
    assert.equal(kindOfName('grenade_launcher'), 'shot')
    assert.equal(kindOfName('assets__guns__knifeRound_sharp'), 'swing')
})

test('parseClassBlock resolves constant keys; parseStockMap reads class to stock name', () => {
    const m = parseClassBlock(['const RIFLE := &"rifle"\nconst WEAPONS := {\n    &"ak": &"rifle",\n    "knife": &"swing",\n}'], 'WEAPONS')
    assert.equal(m.get('ak'), 'rifle')
    assert.equal(m.get('knife'), 'swing')
    const f = parseStockMap('const FIRE := {\n    &"rifle": &"rifle_fire",\n}', 'FIRE')
    assert.equal(f.get('rifle'), 'rifle_fire')
})

test('fallbackSound: a class with no stock file is a synth placeholder, never an invented file', () => {
    const fb = { kindClass: { shot: 'rifle' }, classMap: new Map([['ak', 'rifle']]), stockIdx: { dir: '/x', map: new Map(), files: new Set() } }
    const r = fallbackSound(fb, ['ak'], 'shot')
    assert.equal(r.cls, 'rifle')
    assert.equal(r.file, '')
    assert.equal(r.synth, 'rifle')
})

test('the panel resolves classes and stock files from the audit host snapshot when the root is absent', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'ev-'))
    mkdirSync(path.join(root, 'game')); mkdirSync(path.join(root, 'stock'))
    writeFileSync(path.join(root, 'game', 'my_weapon_sounds.gd'), 'const A := {\n\t&"pump": &"shotgun", &"bow": &"bow_fire",\n}\n')
    writeFileSync(path.join(root, 'stock', 'shotgun_0.ogg'), 'x'); writeFileSync(path.join(root, 'stock', 'unused_0.ogg'), 'x')
    const config = { eventTable: { fallback: { event: 'class', file: 'f.gd', kindClass: { shot: 'rifle' }, stock: { dir: 'stock' } } } }
    const [g] = eventGames([{ name: 'game-x', root, config }])
    const events = JSON.parse(JSON.stringify(snapshotEvents(g)))
    assert.deepEqual(events.fallback.stockIdx.files, ['shotgun_0.ogg'])
    const panel = eventGames([{ name: 'game-x', root: '/not/here', config: { ...config, rootSnapshot: { events } } }])
    const play = (id, games) => eventSounds({ pack: 'game-x', weapon_id: id, sounds: [] }, games)[0]
    for (const id of ['pump', 'bow', 'other']) { const { bytes: _a, ...x } = play(id, [g]), { bytes: _b, ...y } = play(id, panel); assert.deepEqual(y, x) }
    assert.equal(play('pump', panel).sound_class, 'shotgun')
    assert.match(play('pump', panel).file, /shotgun_0\.ogg$/)
    assert.equal(play('bow', panel).synth, 'bow_fire')
})
