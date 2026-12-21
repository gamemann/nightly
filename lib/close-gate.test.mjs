// Run: node --test lib/close-gate.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hasCapture } from './close-gate.mjs'
import * as S from './store.mjs'
import { addItem, memDb } from './testdb.mjs'

const status = (db, key) => S.getItem(db, key).status

test('a footage item is done only with a note naming the capture and the shipped packs', () => {
    const db = memDb()
    for (const key of ['g-footage-hud', 'g-owner-footage-1', 'g-hud']) addItem(db, { key })
    S.updateItem(db, 'g-hud', { status: 'done' })
    assert.equal(status(db, 'g-hud'), 'done', 'other items are not gated')
    assert.throws(() => S.updateItem(db, 'g-owner-footage-1', { status: 'done' }), /Capture: .*\n\s+Packs: /)
    S.addNote(db, 'g-footage-hud', 'Suite passes, lab frame looks right.')
    S.addNote(db, 'g-footage-hud', 'Capture: match-12.mp4')
    S.addNote(db, 'g-footage-hud', 'Packs: guns@1.2.0')
    assert.throws(() => S.updateItem(db, 'g-footage-hud', { status: 'done', title: 'changed' }), /needs a new capture/, 'the two lines belong to one note')
    assert.equal(status(db, 'g-footage-hud'), 'queue'); assert.notEqual(S.getItem(db, 'g-footage-hud').title, 'changed', 'a refused close changes nothing')
    for (const s of ['review', 'wontfix', 'queue']) S.updateItem(db, 'g-footage-hud', { status: s })
    S.addNote(db, 'g-footage-hud', 'Fixed.\n- Capture: match-13.mp4\n- Packs: guns@1.2.1, maps@v3.0.0')
    S.updateItem(db, 'g-footage-hud', { status: 'done' })
    assert.equal(status(db, 'g-footage-hud'), 'done')
    S.updateItem(db, 'g-footage-hud', { status: 'done', title: 'still editable' })
})
test('the key pattern is a setting; off removes the gate; a bad regex fails loudly', () => {
    const db = memDb()
    for (const key of ['a-footage-1', 'a-video-1']) addItem(db, { key })
    S.setSetting(db, 'captureCloseKeys', '-video-')
    assert.throws(() => S.updateItem(db, 'a-video-1', { status: 'done' }), /needs a new capture/)
    S.updateItem(db, 'a-footage-1', { status: 'done' })
    S.setSetting(db, 'captureCloseKeys', '(')
    assert.throws(() => S.updateItem(db, 'a-video-1', { status: 'done' }), /captureCloseKeys: bad regex/)
    S.setSetting(db, 'captureCloseKeys', 'off')
    S.updateItem(db, 'a-video-1', { status: 'done' })
})
test('hasCapture wants a version, not only a name', () => {
    assert.ok(hasCapture('Capture: x\nBuild: game@2.0'))
    assert.ok(!hasCapture('Capture: x\nPacks: latest'))
    assert.ok(!hasCapture('Capture:\nPacks: a@1'))
})
