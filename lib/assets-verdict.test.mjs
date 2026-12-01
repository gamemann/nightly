// Run: node --test lib/assets-verdict.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import * as AS from './assets.mjs'
import * as V from './assets-verdict.mjs'
import { requireTextures } from './assets-checks.mjs'

const fresh = () => { const db = new DatabaseSync(':memory:'); AS.migrate(db); return db }
const doc = (kind = 'weapon', id = 'ak') => ({ assets: [{ pack: 'p', weapon_id: id, kind, flags: [], score: 100, pass: true, model: { glb: `${id}.glb` } }] })
const row = (db, id = 'ak') => db.prepare('SELECT * FROM AssetWeapon WHERE weaponId = ?').get(id)
const ingest = (db, d) => AS.ingestAudit(db, d, { auditDir: '/nonexistent' })

test('a judged kind with no verdict is unverified: capped below the pass line, never pass or 100', () => {
    const db = fresh(); ingest(db, doc())
    const r = row(db)
    assert.equal(r.verdict, 'unverified')
    assert.ok(r.score <= V.UNVERIFIED_CAP && r.score < 100)
    assert.equal(r.pass, 0)
    assert.match(r.flagCodes, /UNVERIFIED/)
})

test('a kind the judge does not cover keeps its audit result', () => {
    const db = fresh(); ingest(db, doc('sound', 'boom'))
    const r = row(db, 'boom')
    assert.equal(r.verdict, ''); assert.equal(r.score, 100); assert.equal(r.pass, 1)
})

test('wrong verdict: score 0 and fail; good verdict restores the audit score', () => {
    const db = fresh(); ingest(db, doc())
    V.recordVerdict(db, row(db), { state: 'wrong', note: 'floating mag' })
    let r = row(db)
    assert.equal(r.verdict, 'wrong'); assert.equal(r.score, 0); assert.equal(r.pass, 0)
    assert.match(r.flagCodes, /JUDGE_WRONG/); assert.doesNotMatch(r.flagCodes, /UNVERIFIED/)
    V.recordVerdict(db, row(db), { state: 'good' })
    r = row(db)
    assert.equal(r.verdict, 'good'); assert.equal(r.score, 100); assert.equal(r.pass, 1)
    assert.doesNotMatch(r.flagCodes, /JUDGE|UNVERIFIED/)
    V.recordVerdict(db, row(db), { state: 'clear' })
    assert.equal(row(db).verdict, 'unverified')
})

test('a verdict survives a re-audit of the same asset', () => {
    const db = fresh(); ingest(db, doc())
    V.recordVerdict(db, row(db), { state: 'good' })
    ingest(db, doc())
    assert.equal(row(db).verdict, 'good'); assert.equal(row(db).score, 100)
    V.recordVerdict(db, row(db), { state: 'wrong' })
    ingest(db, doc())
    assert.equal(row(db).score, 0)
})

test('fromVerdictJson: production_ready with no defects is good, anything else wrong with a note', () => {
    assert.equal(V.fromVerdictJson({ production_ready: true, defects: [] }).state, 'good')
    const w = V.fromVerdictJson({ production_ready: false, defects: [{ title: 'z-fight' }, 'clipping'] })
    assert.equal(w.state, 'wrong'); assert.match(w.note, /z-fight; clipping/)
    assert.throws(() => V.fromVerdictJson({ nope: 1 }), /not a judge verdict/)
})

test('recordVerdict reads a verdict.json file', () => {
    const db = fresh(); ingest(db, doc())
    const f = path.join(mkdtempSync(path.join(tmpdir(), 'vj-')), 'verdict.json')
    writeFileSync(f, JSON.stringify({ production_ready: false, defects: ['bad'] }))
    V.recordVerdict(db, row(db), { file: f })
    assert.equal(row(db).verdict, 'wrong')
})

test('syncReviews pulls the newest review-item verdict, and an older one never overrides a newer one', () => {
    const db = fresh(); ingest(db, doc())
    const dir = mkdtempSync(path.join(tmpdir(), 'rv-'))
    const put = (key, verdict, at) => { mkdirSync(path.join(dir, key), { recursive: true }); writeFileSync(path.join(dir, key, 'review.json'), JSON.stringify({ weapons: { ak: { verdict, note: key, by: 'x', at } } })) }
    put('a', 'wrong', '2026-01-01T00:00:00Z'); put('b', 'good', '2026-02-01T00:00:00Z')
    assert.equal(V.reviewVerdictFor('ak', dir).state, 'good')
    assert.equal(V.syncReviews(db, { dir }), 1)
    assert.equal(row(db).verdict, 'good')
    assert.equal(V.syncReviews(db, { dir }), 0)
    put('c', 'wrong', '2026-03-01T00:00:00Z')
    assert.equal(V.syncReviews(db, { dir }), 1)
    assert.equal(row(db).score, 0)
})

test('verdict.json in the audit directory is ingested with the audit, newer-wins', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ad-'))
    const put = (o) => writeFileSync(path.join(dir, 'verdict.json'), JSON.stringify(o))
    const db = fresh(); AS.ingestAudit(db, doc(), { auditDir: dir })
    assert.equal(row(db).verdict, 'unverified')                      // no verdict.json yet
    put({ asset: 'p/ak', production_ready: false, defects: [{ what: 'navy arms' }], at: '2026-06-01T00:00:00Z' })
    const r = AS.ingestAudit(db, doc(), { auditDir: dir })
    assert.equal(r.judged, 1); assert.equal(row(db).verdict, 'wrong'); assert.equal(row(db).score, 0)
    assert.match(row(db).data, /navy arms/)
    put({ assets: ['ak'], production_ready: true, defects: [], at: '2026-05-01T00:00:00Z' })   // older than the stored verdict
    AS.ingestAudit(db, doc(), { auditDir: dir }); assert.equal(row(db).verdict, 'wrong')
    put({ assets: ['ak'], production_ready: true, defects: [], at: '2026-07-01T00:00:00Z' })
    AS.ingestAudit(db, doc(), { auditDir: dir }); assert.equal(row(db).verdict, 'good'); assert.equal(row(db).score, 100)
    put({ production_ready: false, defects: ['x'] })                 // names no asset: ignored
    assert.equal(V.syncDirVerdict(db, dir), 0)
    const s = fresh(); AS.ingestAudit(s, doc('sound', 'boom'), { auditDir: dir })
    put({ asset: 'boom', production_ready: false, defects: ['x'] }); assert.equal(V.syncDirVerdict(s, dir), 0)   // not a judged kind
})

test('FLAT_COLOUR from an audit becomes a NO_TEXTURES error when the budget requires textures', () => {
    const mk = () => ({ score: 98, pass: true, flags: [{ code: 'FLAT_COLOUR', severity: 'info', msg: 'palette' }], model: { flat_colour: true }, textures: [] })
    const r = mk(); requireTextures(r, { min_tex: { high: 512 } })
    assert.ok(r.flags.some((f) => f.code === 'NO_TEXTURES' && f.severity === 'error')); assert.ok(!r.flags.some((f) => f.code === 'FLAT_COLOUR'))
    assert.equal(r.pass, false); assert.ok(r.score < 98)
    const k = mk(); requireTextures(k, {})
    assert.ok(k.flags.some((f) => f.code === 'FLAT_COLOUR') && k.pass === true)
})

test('a verdict file with map/maps attaches to the map asset (kind map or level), not to a same-named prop', () => {
    const db = fresh()
    const d = { assets: [
        { pack: 'mm', weapon_id: 'crackhouse', kind: 'map', flags: [], score: 100, pass: true, model: { glb: 'maps/crackhouse/crackhouse.json' } },
        { pack: 'mm', weapon_id: 'blocks', kind: 'level', flags: [], score: 100, pass: true, model: { glb: 'maps/blocks/blocks.json' } },
        { pack: 'other-pack', weapon_id: 'crackhouse', kind: 'prop', flags: [], score: 100, pass: true, model: { glb: 'maps/x/worlds/x/models/crackhouse.glb' } } ] }
    ingest(db, d)
    const dir = mkdtempSync(path.join(tmpdir(), 'mapv-')); const f = path.join(dir, 'verdict.json')
    writeFileSync(f, JSON.stringify({ map: 'crackhouse', pack: 'mm', production_ready: false, defects: [{ severity: 'major', what: 'flat blue cars' }] }))
    assert.equal(V.applyVerdictFile(db, f), 1)
    const rows = db.prepare("SELECT kind, verdict, score FROM AssetWeapon WHERE weaponId = 'crackhouse' ORDER BY kind").all()
    assert.equal(rows.find((r) => r.kind === 'map').verdict, 'wrong'); assert.equal(rows.find((r) => r.kind === 'map').score, 0)
    assert.equal(rows.find((r) => r.kind === 'prop').verdict, 'unverified')
    writeFileSync(f, JSON.stringify({ maps: ['blocks'], production_ready: true, defects: [] }))
    assert.equal(V.applyVerdictFile(db, f), 1)
    assert.equal(db.prepare("SELECT verdict FROM AssetWeapon WHERE weaponId = 'blocks'").get().verdict, 'good')
})
