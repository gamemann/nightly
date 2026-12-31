// Stale-while-revalidate cache for slow read queries: a fresh value is returned as is, an older one is returned at once while one
// refresh runs behind it, and only a missing or very old value makes the caller wait. Concurrent callers share one computation.
export function swrCache({ staleMs = 30 * 60_000, max = 200, now = Date.now } = {}) {
    const values = new Map(), running = new Map(), due = new Set()
    let generation = 0

    function refresh(key, fn) {
        let p = running.get(key)
        if (p) return p
        const born = generation
        p = Promise.resolve().then(fn).then((v) => {
            if (born === generation) {
                values.delete(key)
                values.set(key, { at: now(), v })
                if (values.size > max) values.delete(values.keys().next().value)
            }
            return v
        }).finally(() => { if (running.get(key) === p) running.delete(key) })
        running.set(key, p)
        return p
    }

    return {
        async get(key, fn, ttl) {
            const hit = values.get(key)
            const age = hit ? now() - hit.at : Infinity
            if (age < ttl) return hit.v
            if (age < staleMs) {
                // after the current response has gone out: the database driver is synchronous
                if (!due.has(key) && !running.has(key)) {
                    due.add(key)
                    setTimeout(() => { due.delete(key); refresh(key, fn).catch(() => {}) }, 50)
                }
                return hit.v
            }
            return refresh(key, fn)
        },
        clear() { generation++; values.clear(); running.clear(); due.clear() },
    }
}
