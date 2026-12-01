import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import * as R from './runner.mjs'

function setup() {
    const db = new DatabaseSync(':memory:')
    db.exec(`CREATE TABLE Setting (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE Run (id INTEGER PRIMARY KEY AUTOINCREMENT, startedAt TEXT, finishedAt TEXT, status TEXT DEFAULT 'running', summary TEXT DEFAULT '', report TEXT DEFAULT '', log TEXT DEFAULT '', turns INT, minutes REAL, costUsd REAL, trigger TEXT DEFAULT 'cron', pid INT, scheduleId INT)`)
    return db
}
const DEAD_PID = 2 ** 22 - 3   // above pid_max on a default kernel, so ESRCH here (a pid from another namespace looks the same)
const add = (db, pid) => Number(db.prepare('INSERT INTO Run (startedAt, pid) VALUES (?, ?)').run(new Date().toISOString(), pid).lastInsertRowid)

test('a run whose pid this namespace cannot see stays live while its exec beats, and is closed once the beat stops', () => {
    const db = setup()
    const id = add(db, DEAD_PID)
    assert.equal(R.liveRuns(db).length, 0)
    db.prepare('INSERT INTO Setting (key, value) VALUES (?, ?)').run(R.BEAT_KEY(id), new Date().toISOString())
    assert.deepEqual(R.liveRuns(db).map((r) => r.id), [id])
    assert.equal(R.closeStale(db).length, 0)
    db.prepare('UPDATE Setting SET value = ? WHERE key = ?').run(new Date(Date.now() - R.BEAT_FRESH_MS - 1000).toISOString(), R.BEAT_KEY(id))
    assert.equal(R.closeStale(db).length, 1)
    assert.equal(db.prepare('SELECT status FROM Run WHERE id = ?').get(id).status, 'failed')
    assert.equal(db.prepare('SELECT 1 FROM Setting WHERE key = ?').get(R.BEAT_KEY(id)), undefined)
})

test('a run with a live pid needs no beat', () => {
    const db = setup()
    const id = add(db, process.pid)
    assert.deepEqual(R.liveRuns(db).map((r) => r.id), [id])
})

test('exit 1 is findings only for a script job; an agent prompt that exits 1 failed', () => {
    const db = new DatabaseSync(':memory:')
    db.exec('CREATE TABLE Prompt (name TEXT PRIMARY KEY, body TEXT NOT NULL)')
    db.prepare('INSERT INTO Prompt VALUES (?, ?)').run('chk.sh', '#!/usr/bin/env bash\nexit 1\n')
    db.prepare('INSERT INTO Prompt VALUES (?, ?)').run('nightly.md', 'You are the nightly agent.')
    assert.equal(R.isJobPrompt(db, 'chk.sh'), true)
    assert.equal(R.isJobPrompt(db, 'nightly.md'), false)
    assert.equal(R.isJobPrompt(db, 'missing.sh'), false)
    assert.equal(R.exitStatus(0, null, false), 'ok')
    assert.equal(R.exitStatus(1, null, true), 'findings')
    assert.equal(R.exitStatus(1, null, false), 'failed')
    assert.equal(R.exitStatus(2, null, true), 'failed')
    assert.equal(R.exitStatus(75, null, true), 'skipped')
    assert.equal(R.exitStatus(75, null, false), 'failed')
    assert.equal(R.exitStatus(1, 'SIGTERM', true), 'failed')
    const agent = R.failSummary(1, null, 'Not logged in · Please run /login\n', 'Nightly', false)
    assert.match(agent, /infrastructure problem, exit 1/)
    assert.doesNotMatch(agent, /found problems/)
    assert.match(R.failSummary(1, null, 'x\n', 'Crash scan', true), /found problems/)
})
