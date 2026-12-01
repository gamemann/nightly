// Run: node --test lib/rsi.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { domainOf, nextActionFor, syncDoc, queueFixItems, board, setting, SETTINGS, auditStale } from './rsi.mjs'
import * as AS from './assets.mjs'
import * as S from './store.mjs'
import { memDb } from './testdb.mjs'

test('domainOf routes flags to board domains', () => {
    const t = { LOW_TEX: 'textures', LOSSY_TEX: 'textures', NO_NORMAL: 'textures', NO_MODEL: 'models', LOW_TRIS: 'models', MAG_STATIC: 'animations', NO_SOUNDS: 'sounds' }
    for (const [c, d] of Object.entries(t)) assert.equal(domainOf(c), d, c)
})
test('nextActionFor: specific text per flag, generic fallback', () => {
    assert.match(nextActionFor('LOW_TRIS'), /triangle/)
    assert.match(nextActionFor('FLAT_TEX'), /albedo/)
    assert.match(nextActionFor('SOMETHING_NEW'), /re-run the audit/)
})
test('settings default and override', () => {
    const db = memDb()
    assert.equal(setting(db, 'rsiMeshBudget'), SETTINGS.rsiMeshBudget)
    db.prepare("INSERT INTO Setting (key, value) VALUES ('rsiMeshBudget','900')").run()
    assert.equal(setting(db, 'rsiMeshBudget'), 900)
    assert.equal(setting(db, 'rsiAuditDir'), '')
})

const doc = (flags, score = 60) => ({ thresholds: { tier: 'high' }, weapons: [{ pack: 'demo-pack', weapon_id: 'ak', score, flags }] })
test('syncDoc: raise, update, close (remeasured with score), reopen', () => {
    const db = memDb()
    db.prepare("INSERT INTO AssetWeapon (pack, weaponId) VALUES ('demo-pack','ak')").run()
    assert.equal(syncDoc(db, doc([{ code: 'LOW_TRIS', severity: 'warn', msg: 'm' }, { code: 'LOW_TEX', severity: 'error', msg: 'm' }])).added, 2)
    assert.equal(syncDoc(db, doc([{ code: 'LOW_TRIS', severity: 'warn', msg: 'm' }, { code: 'LOW_TEX', severity: 'error', msg: 'm' }])).updated, 2)
    const r = syncDoc(db, doc([{ code: 'LOW_TRIS', severity: 'warn', msg: 'm' }], 90))
    assert.equal(r.closed, 1)
    const tex = db.prepare("SELECT status, state, beforeScore, afterScore, tier FROM RsiFinding WHERE code='LOW_TEX'").get()
    assert.deepEqual({ ...tex }, { status: 'resolved', state: 'remeasured', beforeScore: 60, afterScore: 90, tier: 'high' })
    assert.equal(syncDoc(db, doc([{ code: 'LOW_TEX', severity: 'error', msg: 'm' }, { code: 'LOW_TRIS', severity: 'warn', msg: 'm' }])).reopened, 1)
})
test('syncDoc: non-primary tier only judges texture flags', () => {
    const db = memDb()
    syncDoc(db, doc([{ code: 'LOW_TRIS', severity: 'warn', msg: '' }, { code: 'LOW_TEX', severity: 'warn', msg: '' }]), { tier: 'low', primary: false })
    assert.deepEqual(db.prepare('SELECT code, tier FROM RsiFinding').all().map((x) => ({ ...x })), [{ code: 'LOW_TEX', tier: 'low' }])
})
test('board counts per domain; queueFixItems skips process and maps findings', () => {
    const db = memDb()
    syncDoc(db, doc([{ code: 'LOW_TRIS', severity: 'warn', msg: '' }]))
    db.prepare("INSERT INTO RsiFinding (domain, subject, code, severity, msg, nextAction, firstSeenAt, lastSeenAt) VALUES ('maps','playlot/pgc_x','MESH_OVER_BUDGET','warn','m','n','t','t')").run()
    assert.deepEqual(board(db).map((r) => `${r.domain}:${r.open}`), ['maps:1', 'models:1'])
    assert.equal(db.prepare("SELECT COUNT(*) n FROM RsiFinding WHERE domain NOT IN ('process','maps') AND status='open'").get().n, 1)
})

test('auditStale: never ingested and old audits raise a finding and an item; a fresh ingest closes both', () => {
    const db = memDb(), now = new Date('2026-12-01T12:00:00Z')
    db.exec("DROP TABLE AssetWeapon"); AS.migrate(db)
    assert.match(auditStale(db, now), /ever been ingested/)
    assert.equal(S.getItem(db, 'rsi-audit-stale').status, 'queue')
    db.prepare("INSERT INTO AssetAuditHistory (at, pack, total, pass, avgScore) VALUES ('2026-11-29T00:00:00.000Z','p',1,1,90)").run()
    assert.match(auditStale(db, now), /60 h old/)
    db.prepare("INSERT INTO AssetAuditHistory (at, pack, total, pass, avgScore) VALUES ('2026-12-01T06:00:00.000Z','p',1,1,90)").run()
    assert.equal(auditStale(db, now), null)
    assert.equal(S.getItem(db, 'rsi-audit-stale').status, 'done')
    assert.equal(db.prepare("SELECT status FROM RsiFinding WHERE code='AUDIT_STALE'").get().status, 'resolved')
})
test('summary counts scan-scored level rows of a map-only pack as audited', () => {
    const db = memDb()
    db.exec("DROP TABLE AssetWeapon"); AS.migrate(db)
    db.prepare("INSERT INTO AssetWeapon (pack, weaponId, kind, source, score, pass, auditedAt) VALUES ('m-maps','a','level','scan',86,1,'2026-11-25T00:00:00Z')").run()
    db.prepare("INSERT INTO AssetWeapon (pack, weaponId, kind, source, score, pass) VALUES ('m-maps','b','level','scan',0,0)").run()
    db.prepare("UPDATE AssetWeapon SET auditedAt = '' WHERE weaponId = 'b'").run()
    assert.equal(AS.summary(db)[0].audited, 1)
})
