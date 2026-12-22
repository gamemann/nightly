// Run: node --test lib/usage-task.test.mjs   (synthetic fixtures only)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-task-test-'))
process.env.NIGHTLY_DB = path.join(tmp, 'n.db')
const T = await import('./usage-task.mjs')
const ST = await import('./usage-store.mjs')
const SH = await import('./usage-ship.mjs')
const F = await import('./usage-fixture.mjs')

const newDb = () => {
    const db = new DatabaseSync(':memory:')
    db.exec('CREATE TABLE Setting (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    return db
}
const t0 = Date.UTC(2026, 10, 20, 10), MIN = 60_000

test('task type from the spawn description', () => {
    const want = {
        'Map refill 75': 'map RSI', 'Map refill Playlot 5': 'map RSI', 'Regen 68 slab-affected maps': 'map RSI', 'Fill in missing map originals': 'map RSI', 'Fix surf_thriller ramps': 'map RSI',
        'Map converter 16': 'converter', 'Converter: solid spawn doors': 'converter',
        'Rework marksman bolt-cycle pose': 'weapon animation', 'Fix ak reload animation': 'weapon animation',
        'Gestures and uploaded emote clips': 'avatar animation', 'Fix zombie walk animation': 'avatar animation',
        'Fix thylacine and tiger models': 'model/texture work', 'Restore dev textures on orange-x3': 'model/texture work', 'Fix native ZZ low-poly view models': 'weapon animation',
        'Merge train batch 1': 'other', '': 'other',
    }
    for (const [d, type] of Object.entries(want)) assert.equal(T.taskType(d), type, d)
})

test('map / item key: description first, then the prompt; code names and prose never become a key', () => {
    assert.equal(T.itemKey('Map refill 10: cartersville-highschool'), 'cartersville-highschool')
    assert.equal(T.itemKey('Map refill 75', 'First finish surf_thriller: then more'), 'surf_thriller')
    assert.equal(T.itemKey('Map refill 75', 'take one new map from the queue'), '')
    assert.equal(T.itemKey('Merge train batch 1', 'touches de_dust2'), '')
    assert.equal(T.itemKey('Track task durations', 'Implement Nightly item task-time-tracking-1 (see it)'), 'task-time-tracking-1')
    assert.equal(T.itemKey('Map refill 1', 'edit mg_weapons.gd and call de_init()'), '')
})

test('queue waits come from tool results only, and a polled log counts once', () => {
    const line = (text) => F.result({ ts: t0, session: 's', toolUseId: 'x', text })
    const w = T.queueWaits([line('heavy: suite/1 acquired after 90s\nok'), line('heavy: suite/1 acquired after 90s'), F.prompt({ ts: t0, session: 's', text: 'heavy: suite/2 acquired after 5s' }), '{torn acquired after'])
    assert.deepEqual(w, [[t0, 90]])
})

test('active time leaves out waiting, long gaps and queue waits', () => {
    const msgs = [{ ts: t0, idle: 0 }, { ts: t0 + 4 * MIN, idle: 1 }, { ts: t0 + 8 * MIN, idle: 0 }, { ts: t0 + 60 * MIN, idle: 0 }, { ts: t0 + 65 * MIN, idle: 0 }]
    assert.equal(T.activeMs(msgs) / MIN, 9)                       // 4 kept, 4 after a wait dropped, 52 too long, 5 kept
    assert.equal(T.activeMs(msgs, [[t0 + 3 * MIN, 120]]) / MIN, 7)
    assert.equal(T.activeMs(msgs, [[t0 + 3 * MIN, 120], [t0 + 3 * MIN, 60]]) / MIN, 7)   // overlapping waits cut once
    assert.equal(T.activeMs(msgs, [[t0 + 30 * MIN, 600]]) / MIN, 9)                      // inside a gap already dropped
    assert.equal(T.activeMs(msgs, [], 0) / MIN, 61)
    assert.equal(T.activeMs([]), 0)
})

test('count, median, p90 and per-key totals', () => {
    const tasks = Array.from({ length: 10 }, (_, i) => ({ type: 'converter', key: i < 2 ? 'de_a' : '', minutes: i + 1 }))
    const r = T.summarize(tasks)
    assert.deepEqual(r.types.find((t) => t.type === 'converter'), { type: 'converter', count: 10, median: 5.5, p90: 9, total: 55 })
    assert.deepEqual(r.types.map((t) => t.type), T.TASK_TYPES)
    assert.deepEqual(r.items, [{ key: 'de_a', type: 'converter', count: 2, total: 3 }])
})

test('ingest fills tasks for already counted files; ship carries description and key, never prompt text', async () => {
    const root = path.join(tmp, 'tree'), { sess, dir } = F.writeTree(root, t0)
    const meta = path.join(dir, sess, 'subagents', 'agent-ag1.meta.json')
    const sub = path.join(dir, sess, 'subagents', 'agent-ag1.jsonl')
    fs.writeFileSync(sub, F.prompt({ ts: t0 + 3 * MIN, session: sess, text: 'SECRETWORDS fix surf_demo now' }) + '\n' + fs.readFileSync(sub, 'utf8'))
    const a = newDb()
    assert.equal((await ST.ingest(a, { dirsOverride: [root], ch: false })).tasks, 0)     // no description yet
    fs.writeFileSync(meta, JSON.stringify({ agentType: 'builder', description: 'Map refill 3' }))
    const st = await ST.ingest(a, { dirsOverride: [root], ch: false })
    assert.deepEqual([st.changed, st.tasks], [0, 1])                                    // transcript unchanged, task still filled in
    assert.equal((await ST.ingest(a, { dirsOverride: [root], ch: false })).tasks, 0)
    const lines = SH.exportLines(a, 0).join('\n')
    assert.ok(lines.includes('Map refill 3') && lines.includes('surf_demo') && !lines.includes('SECRETWORDS'))
    const b = newDb()
    assert.equal((await SH.importLines(b, lines, { ch: false })).tasks, 1)
    assert.equal((await SH.importLines(b, lines, { ch: false })).tasks, 0)
    const r = await T.taskReport({ q: async (sql) => b.prepare(sql).all() })
    assert.deepEqual(r.tasks.map((x) => [x.description, x.type, x.key, x.minutes]), [['Map refill 3', 'map RSI', 'surf_demo', 2]])
    assert.equal(r.types.find((t) => t.type === 'map RSI').median, 2)
    assert.equal((await T.taskReport({ q: async (sql) => b.prepare(sql).all() }, { since: t0 + 60 * MIN })).tasks.length, 0)
})
