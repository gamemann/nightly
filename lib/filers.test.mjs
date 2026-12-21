// Run: node --test lib/filers.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { doneWhenFor, filerBudget, overCap } from './filers.mjs'
import { queueFixItems } from './rsi.mjs'
import * as S from './store.mjs'
import { addItem, memDb } from './testdb.mjs'

test('done-when: required for task and issue, filled in for the known filers', () => {
    assert.throws(() => doneWhenFor({ key: 'x' }), /--done-when is required for kind task/)
    assert.throws(() => doneWhenFor({ kind: 'issue', doneWhen: ' ' }), /kind issue/)
    assert.equal(doneWhenFor({ kind: 'check' }), undefined)
    assert.equal(doneWhenFor({ doneWhen: 'tests pass' }), 'tests pass')
    for (const key of ['chk-disk-flags', 'prod-smoke-red', 'published-artifact-drift']) assert.ok(doneWhenFor({ key, kind: 'issue' }))
})
test('cap: a filer adds filerMaxItemsPerRun items per run, 0 = no limit', () => {
    const db = memDb(), n = (b) => Array.from({ length: 9 }, () => b.take()).filter(Boolean).length
    assert.equal(n(filerBudget(db)), 5)
    S.setSetting(db, 'filerMaxItemsPerRun', '0'); assert.equal(n(filerBudget(db)), 9)
    S.setSetting(db, 'filerMaxItemsPerRun', '2')
    for (const k of ['chk-a-flags', 'chk-b-flags']) { assert.equal(overCap(db, k), ''); addItem(db, { key: k }) }
    db.prepare('UPDATE Item SET createdAt = ?').run(new Date().toISOString())
    assert.equal(overCap(db, 'chk-c-flags'), 'check-flags'); assert.equal(overCap(db, 'my-own-task'), '')
    assert.equal(overCap(db, 'chk-c-flags', Date.now() + 2 * 3600_000), '', 'the next run may add again')
})
test('RSI fix items over the cap are filed by the next run', () => {
    const db = memDb()
    S.setSetting(db, 'filerMaxItemsPerRun', '2')
    const f = db.prepare("INSERT INTO RsiFinding (domain, subject, code, severity, msg, nextAction, firstSeenAt, lastSeenAt) VALUES ('visual', ?, 'X', 'warn', '', '', '', '')")
    for (const p of ['p1', 'p2', 'p3']) f.run(`${p}/a`)
    assert.equal(queueFixItems(db).length, 2); assert.equal(queueFixItems(db).length, 1); assert.equal(queueFixItems(db).length, 0)
})
test('CLI: add without --done-when fails, a known filer gets its own', () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'filers-')), 'x.db'), env = { ...process.env, NIGHTLY_DB: file }
    memDb().exec(`VACUUM INTO '${file}'`)
    const cli = (...a) => spawnSync(process.execPath, [fileURLToPath(new URL('../bin/nightly.mjs', import.meta.url)), ...a], { encoding: 'utf8', env, input: '' })
    const bad = cli('add', '--title', 'T'); assert.equal(bad.status, 1, bad.stderr); assert.match(bad.stderr, /--done-when is required/)
    assert.equal(cli('add', '--title', 'T', '--key', 't1', '--done-when', 'x').status, 0)
    assert.equal(cli('add', '--title', 'F', '--key', 'chk-a-flags').status, 0)
    assert.match(cli('show', 'chk-a-flags').stdout, /no flags/)
})
