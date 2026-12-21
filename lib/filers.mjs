// Automated filers: the done-when of the scripts that call `nightly add` without one, and the cap on new items per filer run.
import * as S from './store.mjs'

export const DEFAULT_FILER_CAP = 5
const RUN_MINUTES = 60   // a CLI filer has no run id: what it added within this window counts as one run
const FILERS = [
    { name: 'check-flags', re: /^chk-.+-flags$/, doneWhen: 'the check that filed this reports no flags on its next run' },
    { name: 'prod-smoke', re: /^prod-smoke-red/, doneWhen: 'the next prod smoke run is green' },
    { name: 'artifact-drift', re: /^published-artifact-drift/, doneWhen: 'the next published-artifact check finds no drift' },
]
const filerOf = (key) => FILERS.find((f) => f.re.test(key ?? '')) ?? null

/** Setting filerMaxItemsPerRun: new items one automated filer may add per run (0 = no limit). */
export function filerCap(db) {
    const v = S.getSetting(db, 'filerMaxItemsPerRun'), n = Number(v)
    return v === null || v === '' || !Number.isFinite(n) || n < 0 ? DEFAULT_FILER_CAP : n
}

/** One filer run's allowance: take() is true while another new item may be filed. What is refused is filed by a later run. */
export function filerBudget(db) {
    const cap = filerCap(db)
    const b = { used: 0, refused: 0, take() { if (cap && b.used >= cap) { b.refused++; return false } b.used++; return true } }
    return b
}

/** done-when for `nightly add`: required for task and issue; a known filer gets its own. Throws when it is missing. */
export function doneWhenFor({ key, kind = 'task', doneWhen }) {
    const given = typeof doneWhen === 'string' ? doneWhen.trim() : ''
    if (given) return given
    if (kind !== 'task' && kind !== 'issue') return undefined
    const f = filerOf(key)
    if (f) return f.doneWhen
    throw new Error(`--done-when is required for kind ${kind}: say what can be checked when it is finished`)
}

/** Name of the known filer behind `key` when it already added its cap within the last hour, else ''. */
export function overCap(db, key, now = Date.now()) {
    const f = filerOf(key), cap = filerCap(db)
    if (!f || !cap) return ''
    const since = new Date(now - RUN_MINUTES * 60_000).toISOString()
    const n = db.prepare('SELECT key FROM Item WHERE createdAt >= ?').all(since).filter((r) => f.re.test(r.key)).length
    return n >= cap ? f.name : ''
}
