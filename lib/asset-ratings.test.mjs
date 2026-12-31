import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import * as AS from './assets.mjs'
import * as R from './asset-ratings.mjs'

const fresh = () => { const db = new DatabaseSync(':memory:'); AS.migrate(db); return db }

test('a rating is 1..100', () => {
    for (const bad of [0, 101, 3.5, 'x', '']) assert.throws(() => R.validRating(bad))
    assert.equal(R.validRating('100'), 100)
})

test('each user counts once, with their newest rating, and history is kept', () => {
    const db = fresh()
    const who = { pack: 'p', weaponId: 'ak' }
    R.addRating(db, { ...who, rating: 10, userId: 1, userName: 'a' })
    R.addRating(db, { ...who, rating: 90, userId: 1, userName: 'a', note: 'fixed' })
    R.addRating(db, { ...who, rating: 50, userId: 2, userName: 'b' })
    assert.equal(R.ratingsOf(db, 'p', 'ak').length, 3)
    assert.deepEqual(R.rated(db).map((r) => [r.weaponId, r.rating]), [['ak', 70]])
})

test('a database from before ratings gets the table on ready', () => {
    const db = fresh()
    db.exec('DROP TABLE AssetRating')
    AS.ready(db)
    assert.deepEqual(R.rated(db), [])
})

test('list carries the rating and show the history', () => {
    const db = fresh()
    AS.upsert(db, { pack: 'p', weapon_id: 'ak', score: 80 }, {}, { kind: 'weapon' })
    R.addRating(db, { pack: 'p', weaponId: 'ak', rating: 33, userName: 'cli' })
    assert.equal(AS.list(db, {})[0].rating, 33)
    assert.equal(AS.show(db, 'p/ak').ratings.length, 1)
})
