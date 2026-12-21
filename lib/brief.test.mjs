// Run: node --test lib/brief.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { splitReview } from './brief.mjs'

test('review: aged items first, oldest first, nothing dropped', () => {
    const now = Date.parse('2026-12-21T00:00:00Z'), it = (key, d) => ({ key, updatedAt: new Date(now - d * 86_400_000).toISOString() })
    const items = [it('new', 1), it('old', 9), it('older', 30)]
    const r = splitReview(items, 7, now)
    assert.deepEqual(r.aged.map((x) => [x.key, x.days]), [['older', 30], ['old', 9]]); assert.deepEqual(r.fresh.map((x) => x.key), ['new'])
    assert.equal(splitReview(items, 0, now).fresh.length, 3)
})
