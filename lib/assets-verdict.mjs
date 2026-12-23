// ASSETS: the visual judge's verdict on an asset and what it does to the score. The audit reads files; only a judge looking at
// the asset in a real game capture can say it looks right, so a judged kind never passes without a verdict:
//   good -> the audit score and pass stand;  wrong -> score 0, fail (JUDGE_WRONG);  none -> status 'unverified', capped below pass.
// Verdicts come from review items (`nightly review verdict KEY WEAPON good|wrong`, matched on the asset id) or from a judge's
// verdict.json (`nightly assets verdict ASSET --file verdict.json`). The newest verdict of an asset wins. Pure parts first.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import * as Rv from './review.mjs'
import { passes, scoreOf } from './assets-checks.mjs'

export const JUDGED_KINDS = new Set(['weapon', 'viewmodel', 'avatar', 'map', 'level', 'prop', 'pickup', 'grenade', 'vehicle', 'npc', 'monster', 'character', 'arms', 'projectile', 'small_melee'])
export const UNVERIFIED_CAP = 69   // below the pass line (70), so an unjudged asset can never read pass or 100
export const JUDGE_CODES = new Set(['JUDGE_WRONG', 'UNVERIFIED'])
export const isJudged = (kind) => JUDGED_KINDS.has(kind)

/** A judge's verdict.json ({production_ready, defects[]}) as a verdict. */
export function fromVerdictJson(j, { by = 'visual-judge', at = new Date().toISOString() } = {}) {
    if (!j || typeof j !== 'object' || typeof j.production_ready !== 'boolean') throw new Error('not a judge verdict: expected {"production_ready": bool, "defects": [...]}')
    const defects = Array.isArray(j.defects) ? j.defects : []
    const good = j.production_ready === true && !defects.length
    const note = good ? '' : defects.slice(0, 5).map((d) => (typeof d === 'string' ? d : d.title || d.what || d.desc || d.summary || JSON.stringify(d))).join('; ').slice(0, 400) || 'judge: not production ready'
    return { state: good ? 'good' : 'wrong', note, at, by, source: 'verdict.json' }
}

/**
 * Apply a verdict to an audit record in place: strips earlier judge flags, restores the audit's own score, then
 * wrong -> JUDGE_WRONG error, score 0, fail; good -> unchanged; no verdict (judged kind) -> UNVERIFIED, score capped, fail.
 * Returns the status: 'good' | 'wrong' | 'unverified' | '' (a kind the judge does not look at).
 */
export function applyJudge(rec, kind, verdict) {
    const own = (rec.flags ?? []).filter((f) => !JUDGE_CODES.has(f.code))
    const base = rec.base_score ?? rec.score ?? scoreOf(own)
    rec.base_score = base
    rec.flags = own
    rec.score = base
    rec.pass = rec.base_pass ?? rec.pass ?? passes(own, base)
    rec.base_pass = rec.pass
    delete rec.judge
    if (!isJudged(kind)) return ''
    if (verdict?.state === 'wrong') {
        rec.flags = [...own, { code: 'JUDGE_WRONG', severity: 'error', msg: `visual judge: wrong${verdict.note ? ` (${verdict.note})` : ''}` }]
        rec.score = 0; rec.pass = false
        rec.judge = verdict
        return 'wrong'
    }
    if (verdict?.state === 'good') { rec.judge = verdict; return 'good' }
    rec.flags = [...own, { code: 'UNVERIFIED', severity: 'warn', msg: 'no visual-judge verdict from a real game capture: cannot pass' }]
    rec.score = Math.min(base, UNVERIFIED_CAP); rec.pass = false
    return 'unverified'
}

// ---------- database ----------
/** The verdict stored on a row (null when none). */
export const storedVerdict = (data) => (data?.judge?.state ? data.judge : null)
const newer = (a, b) => (!b || String(a.at) > String(b.at) ? a : b)

/** The newest good/wrong verdict a review item holds for an asset id (null when none). */
export function reviewVerdictFor(weaponId, dir = Rv.REVIEW_DIR) {
    return reviewVerdicts(dir).get(weaponId) ?? null
}

/** The newest good/wrong verdict of every asset id over all review items, reading each review.json once. */
function reviewVerdicts(dir) {
    const best = new Map()
    if (!existsSync(dir)) return best
    for (const key of readdirSync(dir)) {
        let weapons; try { weapons = JSON.parse(readFileSync(path.join(dir, key, 'review.json'), 'utf8')).weapons } catch { continue }
        for (const [id, w] of Object.entries(weapons || {})) {
            if (w && (w.verdict === 'good' || w.verdict === 'wrong') && w.at) best.set(id, newer({ state: w.verdict, note: w.note || '', at: w.at, by: w.by || '', source: 'review', item: key }, best.get(id)))
        }
    }
    return best
}

/** Write a verdict onto a row: rederive flags, score, pass and the verdict column from the stored audit record. */
export function setRowVerdict(db, row, verdict) {
    const data = JSON.parse(row.data)
    const status = applyJudge(data, row.kind, verdict)
    db.prepare('UPDATE AssetWeapon SET data=?, score=?, pass=?, flagCount=?, flagCodes=?, verdict=?, updatedAt=? WHERE id=?')
        .run(JSON.stringify(data), Math.round(data.score), data.pass ? 1 : 0, data.flags.length, [...new Set(data.flags.map((f) => f.code))].join(' '), status, new Date().toISOString(), row.id)
    return status
}

/** Pull the newest review-item verdict into every judged row of that id whose stored verdict is older. Returns the rows changed. */
export function syncReviews(db, { dir = Rv.REVIEW_DIR } = {}) {
    let n = 0
    const verdicts = reviewVerdicts(dir)
    for (const row of db.prepare('SELECT id, pack, weaponId, kind, data FROM AssetWeapon').all()) {
        if (!isJudged(row.kind)) continue
        const rv = verdicts.get(row.weaponId)
        if (!rv) continue
        const cur = storedVerdict(JSON.parse(row.data))
        if (cur && String(cur.at) >= String(rv.at)) continue
        setRowVerdict(db, row, rv); n++
    }
    return n
}

/** The asset rows a verdict file names: `asset`/`assets` ("pack/weapon_id", an id or a weapon id) and `map`/`maps` (a map's name; `pack` narrows it).
 *  A map name only ever matches map rows (kind map/level), so a prop of the same name is never judged by a map roam. */
export function verdictTargets(db, j) {
    const strs = (...xs) => xs.flatMap((x) => (Array.isArray(x) ? x : [x])).filter((r) => typeof r === 'string' && r)
    const rows = []
    for (const ref of new Set(strs(j?.asset, j?.assets))) {
        rows.push(...(/^\d+$/.test(ref) ? db.prepare('SELECT id, kind, data FROM AssetWeapon WHERE id = ?').all(+ref)
            : ref.includes('/') ? db.prepare('SELECT id, kind, data FROM AssetWeapon WHERE pack = ? AND weaponId = ?').all(ref.split('/')[0], ref.split('/').slice(1).join('/'))
            : db.prepare('SELECT id, kind, data FROM AssetWeapon WHERE weaponId = ?').all(ref)))
    }
    const pack = typeof j?.pack === 'string' ? j.pack : ''
    for (const m of new Set(strs(j?.map, j?.maps))) {
        const sql = `SELECT id, kind, data FROM AssetWeapon WHERE kind IN ('map','level') AND weaponId = ?${pack ? ' AND pack = ?' : ''}`
        rows.push(...db.prepare(sql).all(...(pack ? [m, pack] : [m])))
    }
    return [...new Map(rows.map((r) => [r.id, r])).values()]
}

/** Apply one verdict.json to the rows it names (a map roam writes {map, production_ready, defects}). Dated by its `at`, else the file's mtime;
 *  a row whose stored verdict is as new or newer is left alone. Returns the rows changed. */
export function applyVerdictFile(db, f) {
    if (!f || !existsSync(f)) return 0
    let j; try { j = JSON.parse(readFileSync(f, 'utf8')) } catch { return 0 }
    let v; try { v = fromVerdictJson(j, { by: j.by || 'visual-judge', at: typeof j.at === 'string' ? j.at : statSync(f).mtime.toISOString() }) } catch { return 0 }
    let n = 0
    for (const row of verdictTargets(db, j)) {
        if (!isJudged(row.kind)) continue
        const cur = storedVerdict(JSON.parse(row.data))
        if (cur && String(cur.at) >= String(v.at)) continue
        setRowVerdict(db, row, v); n++
    }
    return n
}

/** The audit directory's verdict.json (the judge's output, next to the audit.json it was run on) becomes the verdict of the assets it names
 *  (asset, assets, map, maps: see verdictTargets). Re-ingesting an old audit never undoes a later verdict. Returns the rows changed. */
export const syncDirVerdict = (db, dir, { file = 'verdict.json' } = {}) => (dir ? applyVerdictFile(db, path.join(dir, file)) : 0)

/** `assets verdict ASSET --file verdict.json | --state good|wrong [--note ..]` */
export function recordVerdict(db, row, { state, file, note = '', by } = {}) {
    let v
    if (file) v = fromVerdictJson(JSON.parse(readFileSync(path.resolve(file), 'utf8')), { by: by || 'visual-judge' })
    else if (state === 'good' || state === 'wrong') v = { state, note, at: new Date().toISOString(), by: by || 'cli', source: 'cli' }
    else if (state === 'clear') v = null
    else throw new Error('give --file verdict.json, or --state good|wrong|clear')
    return setRowVerdict(db, row, v)
}

/** Rows of a judged kind that carry no verdict state yet (the kind joined the judged set, or the row was re-kinded): derive it now. Returns the rows changed. */
export function settleJudged(db) {
    let n = 0
    for (const row of db.prepare("SELECT id, kind, data FROM AssetWeapon WHERE verdict = ''").all()) {
        if (!isJudged(row.kind)) continue
        setRowVerdict(db, row, storedVerdict(JSON.parse(row.data))); n++
    }
    return n
}

/** Re-derive every judged row from its stored verdict (a database from before verdicts: every judged row becomes unverified). */
export function rejudgeAll(db) {
    let n = 0
    for (const row of db.prepare('SELECT id, kind, data FROM AssetWeapon').all()) {
        if (!isJudged(row.kind) && !JSON.parse(row.data).judge) continue
        setRowVerdict(db, row, storedVerdict(JSON.parse(row.data))); n++
    }
    return n
}
