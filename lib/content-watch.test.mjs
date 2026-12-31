import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setSetting } from './store.mjs'
import { ensure as ensureFeeds, list } from './feeds.mjs'
import { tick } from './content-watch.mjs'

const weapon = (id, damage) => `[gd_resource type="Resource"]\n\n[resource]\nid = &"${id}"\ndamage = ${damage}\n`

function setup() {
    const root = mkdtempSync(path.join(tmpdir(), 'content-watch-'))
    const db = new DatabaseSync(':memory:')
    db.exec('CREATE TABLE Setting (key TEXT PRIMARY KEY, value TEXT)')
    ensureFeeds(db)
    for (const game of ['a', 'b']) {
        mkdirSync(path.join(root, game, 'weapons'), { recursive: true })
        writeFileSync(path.join(root, game, 'weapons', 'gun.tres'), weapon(`${game}_gun`, 10))
    }
    setSetting(db, 'contentWeaponPacks', `a=${root}/a,b=${root}/b`)
    return { root, db, done: () => rmSync(root, { recursive: true, force: true }) }
}

test('only changed files are read again', () => {
    const { root, db, done } = setup()
    try {
        assert.equal(tick(db, { env: {} }).changed, 2)
        assert.equal(tick(db, { env: {} }).changed, 0)
        const file = path.join(root, 'b', 'weapons', 'gun.tres')
        writeFileSync(file, weapon('b_gun', 25))
        utimesSync(file, new Date(), new Date(Date.now() + 5000))
        const r = tick(db, { env: {} })
        assert.equal(r.changed, 1)
        assert.equal(list(db, 'content', { game: 'b' })[0].value, 25)
    } finally { done() }
})

test('the directory checked longest ago goes first, and an error is logged once', () => {
    const { root, db, done } = setup()
    try {
        let t = 1000
        const now = () => (t += 10)
        // A budget that only fits one directory per pass.
        const first = tick(db, { env: {}, now, budgetMs: 15 })
        assert.deepEqual([first.dirs, first.pending], [1, 1])
        const second = tick(db, { env: {}, now, budgetMs: 15 })
        assert.equal(second.changed, 1)
        assert.equal(list(db, 'content').length, 2)
        rmSync(path.join(root, 'a'), { recursive: true })
        assert.equal(tick(db, { env: {} }).log.length, 1)
        assert.equal(tick(db, { env: {} }).log.length, 0)
    } finally { done() }
})
