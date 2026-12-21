// Run: node --test lib/qa-post.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { exitFor, parseSoak } from './playtest-bots.mjs'
import { memDb } from './testdb.mjs'

const root = path.join(import.meta.dirname, '..')
const visual = (log) => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), 'qa-')), 'summary.log')
    writeFileSync(f, log)
    return JSON.parse(execFileSync('bash', [path.join(root, 'scripts/qa-post.sh'), 'visual', 'g', f], { env: { ...process.env, QA_DRY_RUN: '1', QA_COMMIT: 'abc' }, encoding: 'utf8' }))
}

test('qa-post visual keeps the reason of every failed frame, on its own map', () => {
    const p = visual(`FAIL dm_box_eye mean=19.738 changed=55.647% (golden | frame | diff x8: x/dm_box_eye_diff.png)
FAIL dm_box_2_eye mean=3.000 changed=8.000% (golden | frame | diff x8: x/dm_box_2_eye_diff.png)
FAIL dm_box roof: no frame written, see x/dm_box.log
map dm_box: FAIL
map dm_box_2: FAIL
FAIL dm_pit: render failed, see x/dm_pit.log
visual: 1/4 maps ok, 9 frames
`)
    assert.deepEqual(p.summary, { total: 4, failed: 3 })
    assert.deepEqual(p.failures, [
        { name: 'dm_box', reasons: ['dm_box_eye mean=19.738 changed=55.647%', 'dm_box roof: no frame written, see x/dm_box.log'] },
        { name: 'dm_box_2', reasons: ['dm_box_2_eye mean=3.000 changed=8.000%'] },
        { name: 'dm_pit', reasons: ['dm_pit: render failed, see x/dm_pit.log'] },
    ])
})
test('qa-post visual: a log with only the map lines still names the maps', () => {
    assert.deepEqual(visual('map a: FAIL\nvisual: 0/1 maps ok, 0 frames\n').failures, [{ name: 'a', reasons: [] }])
})
test('playtest record --strict exits with what the row says', () => {
    const soak = 'SOAK ' + JSON.stringify({ ok: true, map: 'm', bots: 8, duration_sec: 120 })
    assert.equal(exitFor(parseSoak(`${soak}\nsoak PASS`)), 0)
    assert.equal(exitFor(parseSoak(`SCRIPT ERROR: x\n${soak}\nsoak PASS`)), 1)
    assert.equal(exitFor(parseSoak('no worktree')), 2)
})
