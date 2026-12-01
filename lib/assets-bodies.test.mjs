// Run: node --test lib/assets-bodies.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import * as AS from './assets.mjs'
import * as B from './assets-bodies.mjs'
import * as K from './assets-kinds.mjs'
import * as S from './assets-sources.mjs'
import * as V from './assets-verdict.mjs'
import { scan } from './assets-scan.mjs'

const fresh = () => { const db = new DatabaseSync(':memory:'); AS.migrate(db); return db }
const CLASSES = { schema: 1, classes: [
    { id: 'swat', body_id: 'fc_swat', model: { file: 'fc_swat.glb', web_file: 'fc_swat.webp.glb' } },
    { id: 'military', body_id: 'fc_military', model: { file: 'fc_military.glb', web_file: 'fc_military.webp.glb' } }] }
function pack(manifest = CLASSES) {
    const root = mkdtempSync(path.join(tmpdir(), 'bodies-'))
    mkdirSync(path.join(root, 'assets/models'), { recursive: true })
    if (manifest) writeFileSync(path.join(root, 'classes.json'), JSON.stringify(manifest))
    const json = Buffer.from(JSON.stringify({ asset: { version: '2.0' } })), pad = Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)
    const body = Buffer.concat([json, pad]), head = Buffer.alloc(20)
    head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(20 + body.length, 8); head.writeUInt32LE(body.length, 12); head.writeUInt32LE(0x4e4f534a, 16)
    const glb = Buffer.concat([head, body])
    for (const f of ['fc_swat.glb', 'fc_swat.webp.glb', 'fc_military.glb', 'fc_military.webp.glb', 'crate.glb']) writeFileSync(path.join(root, 'assets/models', f), glb)
    return root
}
const auditRow = (id, kind = 'other') => ({ pack: 'fcp', weapon_id: id, kind, flags: [], score: 98, pass: true, model: { glb: `assets/models/${id}.glb` }, textures: [], animations: [], sounds: [] })

test('bodyStems reads body_id and model file stems', () => {
    assert.deepEqual(B.bodyStems(CLASSES), ['fc_military', 'fc_swat'])
    assert.deepEqual(B.bodyStems({}), [])
    assert.deepEqual(B.bodyStems({ classes: [{ body_id: '../evil/x*' }] }), [])
})
test('a body is not matched by its path regex alone: kinds say other, the manifest says avatar', () => {
    const kinds = K.list(fresh())
    assert.equal(K.classify('assets/models/fc_swat.glb', { kinds }), 'other')
    const rules = B.bodyRules(pack())
    for (const f of ['assets/models/fc_swat.glb', 'assets/models/fc_swat.webp.glb', 'x/fc_military.glb']) assert.equal(K.classify(f, { kinds, rules }), 'avatar', f)
    assert.equal(K.classify('assets/models/fc_swat_helmet.glb', { kinds, rules }), 'other', 'a stem prefix is not the body')
    assert.equal(K.classify('assets/models/crate.glb', { kinds, rules }), 'prop')
})
test('effective: hand-written kindRules stay first; no manifest = nothing derived; bodyKind and bodyManifests configure', () => {
    const root = pack()
    const e = S.effective({ kindRules: [{ match: 'fc_swat', kind: 'other' }] }, [], root)
    assert.equal(e.kindRules[0].kind, 'other'); assert.ok(e.kindRules.length > 1)
    assert.equal(S.effective({}, [], pack(null)).kindRules, undefined)
    assert.equal(S.effective({ bodyKind: 'npc' }, [], root).kindRules[0].kind, 'npc')
    assert.equal(S.effective({ bodyManifests: [] }, [], root).kindRules, undefined)
    assert.equal(S.effective({}, []).kindRules, undefined, 'no root: nothing to read')
    assert.throws(() => S.validateConfig({ bodyManifests: 'classes.json' }), /list of strings/)
})
test('exportConfig (the audit tool input) carries the derived rules', () => {
    const db = fresh(); const root = pack()
    S.add(db, { name: 'fcp', root, config: { models: ['assets/models/*.glb'] } })
    const cfg = S.exportConfig(db)
    assert.ok(cfg.sources[0].kindRules.some((r) => new RegExp(r.match, 'i').test('assets/models/fc_swat.glb') && r.kind === 'avatar'))
})
test('scan classifies the bodies as avatar', () => {
    const db = fresh(); const root = pack()
    S.add(db, { name: 'fcp', root, config: { models: ['assets/models/*.glb'] } })
    const ctx = AS.context(db)
    const items = scan(ctx, { covered: new Set(), onLog: () => {} })
    const byId = Object.fromEntries(items.map((e) => [e.rec.weapon_id, e.kind]))
    assert.equal(byId.fc_swat, 'avatar'); assert.equal(byId.fc_military, 'avatar'); assert.equal(byId.crate, 'prop')
})
test('before/after: an "other" audited body becomes avatar, UNVERIFIED, capped and not pass; a good verdict restores it', () => {
    const db = fresh(); const root = pack()
    S.add(db, { name: 'fcp', root, config: { models: ['assets/models/*.glb'], bodyManifests: [] } })   // before: no manifest rule
    AS.ingestAudit(db, { assets: [auditRow('fc_swat'), auditRow('fc_military')] }, { auditDir: '/nonexistent' })
    const get = (id) => db.prepare('SELECT kind, verdict, score, pass, flagCodes FROM AssetWeapon WHERE weaponId = ?').get(id)
    assert.deepEqual({ ...get('fc_swat') }, { kind: 'other', verdict: '', score: 98, pass: 1, flagCodes: '' })
    S.set(db, 'fcp', { config: { bodyManifests: null } })                                             // after: default manifest
    const r = AS.ingestAudit(db, { assets: [auditRow('fc_swat'), auditRow('fc_military')] }, { auditDir: '/nonexistent' })   // the same stale audit, re-ingested
    assert.equal(r.reclassified, 2)
    const a = get('fc_swat')
    assert.equal(a.kind, 'avatar'); assert.equal(a.verdict, 'unverified'); assert.ok(a.score <= V.UNVERIFIED_CAP); assert.equal(a.pass, 0); assert.match(a.flagCodes, /UNVERIFIED/)
    V.recordVerdict(db, db.prepare('SELECT * FROM AssetWeapon WHERE weaponId = ?').get('fc_swat'), { state: 'good' })
    assert.deepEqual({ ...get('fc_swat') }, { kind: 'avatar', verdict: 'good', score: 98, pass: 1, flagCodes: '' })
    assert.equal(AS.reclassify(db), 0, 'idempotent')
})
test('every avatar-tab kind is judged', () => {
    for (const k of ['avatar', 'npc', 'monster', 'character', 'arms', 'viewmodel', 'weapon', 'projectile', 'small_melee']) assert.ok(V.isJudged(k), k)
    for (const k of ['other', 'pack', 'attachment', 'sound']) assert.ok(!V.isJudged(k), k)
    const seeds = K.SEED_KINDS.filter((k) => k.tab === 'avatars' || k.tab === 'entities')
    for (const k of seeds) assert.ok(V.isJudged(k.key), `${k.key} (tab ${k.tab}) must be judged`)
})
test('settleJudged: a row of a judged kind that has no verdict state yet becomes unverified', () => {
    const db = fresh()
    AS.ingestAudit(db, { assets: [auditRow('hero', 'sound')] }, { auditDir: '/nonexistent' })
    db.prepare("UPDATE AssetWeapon SET kind = 'npc' WHERE weaponId = 'hero'").run()   // kind joined the judged set after the row was written
    assert.equal(V.settleJudged(db), 1)
    const r = db.prepare('SELECT verdict, pass, score FROM AssetWeapon WHERE weaponId = ?').get('hero')
    assert.deepEqual({ ...r }, { verdict: 'unverified', pass: 0, score: V.UNVERIFIED_CAP })
    assert.equal(V.settleJudged(db), 0)
})
