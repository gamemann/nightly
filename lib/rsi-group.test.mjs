// Run: node --test lib/rsi-group.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { causes, summary, reconcile, causeHref } from './rsi-group.mjs'
import { syncDoc, board, boardCauses } from './rsi.mjs'
import { memDb } from './testdb.mjs'

const asset = (db, pack, id, pass = 0) => db.prepare('INSERT INTO AssetWeapon (pack, weaponId, pass, score) VALUES (?,?,?,?)').run(pack, id, pass, pass ? 95 : 40)
const finding = (db, o) => db.prepare('INSERT INTO RsiFinding (domain, subject, code, tier, severity, firstSeenAt, lastSeenAt, status, nextAction) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(o.domain ?? 'models', o.subject, o.code, o.tier ?? '', o.severity ?? 'warn', 't', 't', o.status ?? 'open', o.next ?? 'fix it')
const open = (db) => db.prepare("SELECT COUNT(*) n FROM RsiFinding WHERE status = 'open'").get().n

function fixture() {
    const db = memDb()
    for (const [p, ids] of [['pa', ['a', 'b', 'c']], ['pb', ['d']]]) for (const i of ids) asset(db, p, i)
    for (const i of ['a', 'b', 'c']) { finding(db, { subject: `pa/${i}`, code: 'LOW_TRIS', severity: 'error' }); finding(db, { subject: `pa/${i}`, code: 'FACETED' }) }
    finding(db, { subject: 'pb/d', code: 'LOW_TRIS', severity: 'error' })
    for (const t of ['low', 'medium', 'high']) finding(db, { domain: 'textures', subject: 'pa/a', code: 'LOW_TEX', tier: t, severity: 'error' })
    return db
}

test('causes: one entry per domain + code + pack with the distinct asset count', () => {
    const db = fixture()
    const c = causes(db)
    const k = (d, code, p) => c.find((x) => x.domain === d && x.code === code && x.pack === p)
    assert.equal(k('models', 'LOW_TRIS', 'pa').assets, 3)
    assert.equal(k('models', 'LOW_TRIS', 'pb').assets, 1)
    assert.equal(k('models', 'FACETED', 'pa').assets, 3)
    assert.equal(k('textures', 'LOW_TEX', 'pa').assets, 1)          // three tiers, one asset
    assert.equal(k('textures', 'LOW_TEX', 'pa').findings, 3)
    assert.equal(c.length, 4)
    assert.equal(c[0].severity, 'error')                              // errors first, then by asset count
    assert.equal(c[0].assets, 3)
    assert.deepEqual(k('models', 'LOW_TRIS', 'pa').samples, ['pa/a', 'pa/b', 'pa/c'])
    assert.match(k('models', 'LOW_TRIS', 'pa').href, /view=assets&domain=models&code=LOW_TRIS&pack=pa$/)
    assert.equal(causeHref({ domain: 'textures', code: 'X Y', pack: 'p' }, 'low'), '/tools/rsi?view=assets&domain=textures&code=X%20Y&pack=p&tier=low')
})
test('causes: filters and tier', () => {
    const db = fixture()
    assert.equal(causes(db, { domain: 'models' }).length, 3)
    assert.equal(causes(db, { code: 'LOW_TRIS', pack: 'pb' }).length, 1)
    assert.equal(causes(db, { domain: 'textures', tier: 'low' })[0].findings, 1)
})
test('causes ignore resolved, process and map findings; board adds cause counts', () => {
    const db = fixture()
    finding(db, { subject: 'pa/a', code: 'NO_LODS', status: 'resolved' })
    finding(db, { domain: 'process', subject: 'some-item', code: 'STALE' })
    finding(db, { domain: 'maps', subject: 'map1', code: 'MESH_OVER_BUDGET' })
    assert.equal(causes(db).length, 4)
    const m = board(db).find((d) => d.domain === 'models')
    assert.equal(m.causes, 3); assert.equal(m.assets, 7); assert.equal(m.open, 7)
    assert.equal(summary(db).find((d) => d.domain === 'textures').causes, 1)
    assert.equal(boardCauses(db, { pack: 'pb' }).length, 1)
})

test('reconcile: dry run changes nothing, apply closes passing and gone assets, keeps the rows and their history', () => {
    const db = fixture()
    db.prepare("UPDATE AssetWeapon SET pass = 1, score = 96 WHERE pack = 'pa' AND weaponId = 'b'").run()   // b passes now
    db.prepare("DELETE FROM AssetWeapon WHERE pack = 'pb'").run()                                          // d is gone
    db.prepare("UPDATE RsiFinding SET history = '[{\"old\":1}]' WHERE subject = 'pa/b'").run()
    const total = db.prepare('SELECT COUNT(*) n FROM RsiFinding').get().n, before = open(db)
    const dry = reconcile(db, { dryRun: true })
    assert.equal(open(db), before)
    assert.deepEqual([dry.passes, dry.gone, dry.open, dry.openAfter], [2, 1, before, before - 3])
    assert.deepEqual(dry.byDomain.models, { gone: 1, passes: 2 })
    const r = reconcile(db)
    assert.deepEqual([r.passes, r.gone], [2, 1])
    assert.equal(open(db), before - 3)
    assert.equal(db.prepare('SELECT COUNT(*) n FROM RsiFinding').get().n, total)                           // nothing deleted
    const f = db.prepare("SELECT * FROM RsiFinding WHERE subject = 'pa/b' AND code = 'FACETED'").get()
    assert.equal(f.status, 'resolved'); assert.equal(f.state, 'remeasured'); assert.equal(f.afterScore, 96)
    const h = JSON.parse(f.history)
    assert.deepEqual(h[0], { old: 1 }); assert.equal(h[1].reason, 'passes')
    assert.match(db.prepare("SELECT nextAction FROM RsiFinding WHERE subject = 'pb/d'").get().nextAction, /gone/)
    const again = reconcile(db)                                                                            // idempotent
    assert.deepEqual([again.passes, again.gone], [0, 0])
})
test('reconcile leaves failing assets and non-asset domains alone', () => {
    const db = fixture()
    finding(db, { domain: 'maps', subject: 'nowhere', code: 'MESH_OVER_BUDGET' })
    finding(db, { domain: 'process', subject: 'item-x', code: 'STALE' })
    const r = reconcile(db)
    assert.deepEqual([r.passes, r.gone], [0, 0])
    assert.equal(db.prepare("SELECT COUNT(*) n FROM RsiFinding WHERE domain IN ('maps','process') AND status = 'open'").get().n, 2)
})

test('syncDoc: a passing asset raises nothing and its open findings are closed; a failing one is unchanged', () => {
    const db = memDb()
    asset(db, 'pk', 'x')
    const doc = (flags, score) => ({ thresholds: { tier: 'high' }, weapons: [{ pack: 'pk', weapon_id: 'x', score, flags }] })
    const fl = [{ code: 'LOW_TRIS', severity: 'warn', msg: 'm' }]
    assert.equal(syncDoc(db, doc(fl, 50)).added, 1)
    db.prepare("UPDATE AssetWeapon SET pass = 1 WHERE pack = 'pk'").run()
    const r = syncDoc(db, doc(fl, 90))
    assert.equal(r.added + r.updated + r.reopened, 0)
    assert.equal(r.closed, 1)
    assert.equal(open(db), 0)
    db.prepare("UPDATE AssetWeapon SET pass = 0 WHERE pack = 'pk'").run()                                  // regresses: reopened from the same row
    assert.equal(syncDoc(db, doc(fl, 50)).reopened, 1)
    assert.equal(db.prepare('SELECT COUNT(*) n FROM RsiFinding').get().n, 1)
})

const perfDb = () => {
    const db = memDb()
    db.exec(`CREATE TABLE PerfGame (id INTEGER PRIMARY KEY, slug TEXT);
CREATE TABLE PerfRun (id INTEGER PRIMARY KEY, game TEXT, platform TEXT DEFAULT 'native', role TEXT DEFAULT 'client', map TEXT DEFAULT '', bots INTEGER DEFAULT 0, ranAt TEXT);
CREATE TABLE PerfMetric (id INTEGER PRIMARY KEY, runId INTEGER, name TEXT, value REAL);
CREATE TABLE PerfFinding (id INTEGER PRIMARY KEY, game TEXT, metric TEXT, status TEXT DEFAULT 'open', state TEXT DEFAULT 'found', kind TEXT DEFAULT 'budget', value REAL DEFAULT 0, "limit" REAL DEFAULT 0, scope TEXT DEFAULT '', afterValue REAL, remeasuredRunId INTEGER, remeasuredAt TEXT, fixedAt TEXT, updatedAt TEXT, history TEXT DEFAULT '[]');`)
    return db
}
test('reconcile maps: a map back under budget passes, a map without a census is gone, no census data judges nothing', () => {
    const db = memDb()
    finding(db, { domain: 'maps', subject: 'g/ok', code: 'MESH_OVER_BUDGET' })
    finding(db, { domain: 'maps', subject: 'g/still', code: 'MESH_OVER_BUDGET' })
    finding(db, { domain: 'maps', subject: 'g/old', code: 'ALPHA_BOXES' })
    const maps = { budget: 600, alphaBudget: 50, censuses: [{ subject: 'g/ok', meshes: 300, alphaBoxes: 0, log: 'a' }, { subject: 'g/still', meshes: 900, alphaBoxes: 0, log: 'b' }] }
    assert.deepEqual([reconcile(db, { maps: { ...maps, censuses: [] } }).passes, open(db)], [0, 3])    // no data: untouched
    const dry = reconcile(db, { dryRun: true, maps })
    assert.deepEqual([dry.passes, dry.gone, open(db)], [1, 1, 3])
    const r = reconcile(db, { maps })
    assert.deepEqual([r.passes, r.gone, r.byDomain.maps.passes, r.byDomain.maps.gone, open(db)], [1, 1, 1, 1, 1])
    assert.equal(db.prepare("SELECT status FROM RsiFinding WHERE subject = 'g/still'").get().status, 'open')
})
test('reconcile perf: gone game and passing budget close with history; failing and out-of-scope runs stay', () => {
    const db = perfDb()
    db.exec("INSERT INTO PerfGame (slug) VALUES ('g')")
    const scope = JSON.stringify({ platform: 'native', role: 'client', map: '', bots: 0 })
    const f = (game, metric, lim, kind = 'budget') => db.prepare('INSERT INTO PerfFinding (game, metric, "limit", kind, scope) VALUES (?,?,?,?,?)').run(game, metric, lim, kind, scope)
    f('g', 'fps', 120); f('g', 'frame_ms_p95', 16); f('g', 'draw_calls', 100); f('g', 'fn:x', 1, 'offender'); f('gone', 'fps', 120)
    db.exec("INSERT INTO PerfRun (id, game, ranAt) VALUES (1, 'g', '2026-01-02'), (2, 'g', '2026-01-03')")
    db.exec("UPDATE PerfRun SET platform = 'web' WHERE id = 2")
    db.exec("INSERT INTO PerfMetric (runId, name, value) VALUES (1, 'fps', 130), (1, 'frame_ms_p95', 20), (2, 'draw_calls', 50)")   // run 2 is web: not the finding's scope
    const o = () => db.prepare("SELECT COUNT(*) n FROM PerfFinding WHERE status = 'open'").get().n
    const r = reconcile(db, { dryRun: true })
    assert.deepEqual([r.passes, r.gone, r.open, o()], [1, 1, 5, 5])
    const c = reconcile(db)
    assert.deepEqual([c.passes, c.gone, c.byDomain.perf.passes, o()], [1, 1, 1, 3])
    const row = db.prepare("SELECT * FROM PerfFinding WHERE metric = 'fps' AND game = 'g'").get()
    assert.deepEqual([row.status, row.state, row.afterValue, row.remeasuredRunId], ['resolved', 'remeasured', 130, 1])
    assert.equal(JSON.parse(row.history)[0].reason, 'passes')
    assert.equal(reconcile(db).passes + reconcile(db).gone, 0)
})
