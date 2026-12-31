import assert from 'node:assert/strict'
import { test } from 'node:test'
import { swrCache } from './swr.mjs'

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

test('fresh is cached, stale answers at once and refreshes once, concurrent misses share one run', async () => {
    let t = 0, runs = 0
    const c = swrCache({ staleMs: 100, now: () => t })
    const fn = async () => ++runs
    assert.deepEqual(await Promise.all([c.get('k', fn, 10), c.get('k', fn, 10)]), [1, 1])
    t = 5; assert.equal(await c.get('k', fn, 10), 1)
    t = 50; assert.deepEqual(await Promise.all([c.get('k', fn, 10), c.get('k', fn, 10)]), [1, 1])
    await wait(80)
    assert.equal(runs, 2)
    assert.equal(await c.get('k', fn, 10), 2)
    t = 500; assert.equal(await c.get('k', fn, 10), 3)
})

test('clear drops values and the result of a run already in flight; errors are not cached', async () => {
    const c = swrCache()
    let release
    const old = c.get('k', () => new Promise((r) => { release = r }), 1000)
    await wait(1)
    c.clear()
    release('before')
    assert.equal(await old, 'before')
    assert.equal(await c.get('k', async () => 'after', 1000), 'after')
    await assert.rejects(c.get('e', async () => { throw new Error('boom') }, 1000), /boom/)
    assert.equal(await c.get('e', async () => 1, 1000), 1)
})
