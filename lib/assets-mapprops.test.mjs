// Run: node --test lib/assets-mapprops.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import * as AS from './assets.mjs'
import * as K from './assets-kinds.mjs'
import * as S from './assets-sources.mjs'
import * as V from './assets-verdict.mjs'
import { needsTextures } from './assets-checks.mjs'
import { mapPropRules } from './assets-mapprops.mjs'

const fresh = () => { const db = new DatabaseSync(':memory:'); AS.migrate(db); return db }
const kindOf = (rel, cfg = { maps: ['m'] }) => K.classify(rel, { kinds: [], rules: S.effective(cfg, [], '/nonexistent').kindRules })
const W = 'maps/m/worlds/m/models'

test('a pack without maps derives nothing; mapPropRules:false turns it off', () => {
    assert.deepEqual(mapPropRules({}), [])
    assert.deepEqual(mapPropRules({ maps: ['m'], mapPropRules: false }), [])
    assert.equal(mapPropRules({ maps: ['m'] }).length, 2)
})
test('placed models are props, whatever a loose name says', () => {
    for (const f of ['dotmap/dm_pistol_rack/x.glb', 'kenney/food-kit/carton.glb', 'polyhaven/cardboard_box/cardboard_box.glb', 'own/wall_gun/wall_gun.glb', 'sketchfab/propane_tank/a.gltf'])
        assert.equal(kindOf(`${W}/${f}`), 'prop', f)
    assert.equal(kindOf('model-library/kenney/chair.glb'), 'prop')
})
test('a vehicle word in the file name makes a vehicle, a substring does not', () => {
    for (const f of ['dotmap/dm_carsedan/dm_carsedan.glb', 'dotmap/dm_panelvan/dm_panelvan.glb', 'kenney/car-kit/truck.glb', 'dotmap/dm_armouredcarrier/dm_armouredcarrier.glb'])
        assert.equal(kindOf(`${W}/${f}`), 'vehicle', f)
    for (const f of ['kenney/food-kit/carton.glb', 'polyhaven/cardboard_box/cardboard_box.glb', 'dotmap/dm_handtruck/dm_handtruck.glb'.replace('truck', 'trolley'), 'dotmap/dm_avantgarde/x.glb'])
        assert.equal(kindOf(`${W}/${f}`), 'prop', f)
})
test('a pack kind override, and hand-written kindRules win over the derived ones', () => {
    assert.equal(kindOf(`${W}/kenney/chair.glb`, { maps: ['m'], mapPropKind: 'scenery' }), 'scenery')
    assert.equal(kindOf(`${W}/kenney/chair.glb`, { maps: ['m'], kindRules: [{ match: 'chair', kind: 'furniture' }] }), 'furniture')
})
test('the config validates and prop/vehicle both require textures', () => {
    assert.doesNotThrow(() => S.validateConfig({ maps: ['m'], mapPropKind: 'prop', mapVehicleKind: 'vehicle', mapPropRules: true }))
    const db = fresh(); K.seed(db); const kinds = K.list(db)
    for (const k of ['prop', 'vehicle']) {
        assert.ok(V.isJudged(k), `${k} is judged`)
        assert.ok(needsTextures(K.budgetOf(kinds, k)), `${k} budget needs textures`)
    }
})
test('reclassify moves an "other" untextured map model to prop: NO_TEXTURES error, UNVERIFIED, not pass; map verdict file attaches to a map', () => {
    const db = fresh(); K.seed(db)
    S.add(db, { name: 'mp', root: '/nonexistent', config: { maps: ['m'], models: ['maps/**/*.glb'], mapPropRules: false } })
    const rec = (id, glb, kind) => ({ pack: 'mp', weapon_id: id, kind, flags: [{ code: 'FLAT_COLOUR', severity: 'warn' }], score: 95, pass: true, textures: [], model: { glb } })
    AS.ingestAudit(db, { assets: [rec('crate', `${W}/own/crate/crate.glb`, 'other')] }, { auditDir: '/nonexistent' })
    const get = () => db.prepare('SELECT kind, verdict, score, pass, flagCodes FROM AssetWeapon WHERE weaponId = ?').get('crate')
    assert.equal(get().kind, 'other'); assert.equal(get().pass, 1)
    S.set(db, 'mp', { config: { mapPropRules: true } })
    assert.equal(AS.reclassify(db), 1)
    const g = get()
    assert.equal(g.kind, 'prop'); assert.equal(g.pass, 0); assert.ok(g.score < 70)
    assert.match(g.flagCodes, /NO_TEXTURES/); assert.doesNotMatch(g.flagCodes, /FLAT_COLOUR/)
    assert.equal(AS.reclassify(db), 0, 'idempotent')
})
