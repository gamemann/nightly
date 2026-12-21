// Parts of `nightly brief`: items that sit in review, and one status line per game. Read only.
import * as S from './store.mjs'

export const DEFAULT_REVIEW_AGE_DAYS = 7
const DAY = 86_400_000

/** Setting reviewAgeDays: an item untouched in review for this many days is aged (0 = off). */
export function reviewAgeDays(db) {
    const v = S.getSetting(db, 'reviewAgeDays'), n = Number(v)
    return v === null || v === '' || !Number.isFinite(n) || n < 0 ? DEFAULT_REVIEW_AGE_DAYS : n
}

/** Split the review items: aged ones oldest first with `days`, the others in their given order. Closes nothing. */
export function splitReview(items, limit, now = Date.now()) {
    const all = items.map((it) => ({ ...it, days: Math.floor((now - Date.parse(it.updatedAt)) / DAY) }))
    const aged = limit ? all.filter((it) => it.days >= limit).sort((a, b) => b.days - a.days) : []
    return { aged, fresh: all.filter((it) => !aged.includes(it)) }
}

/** Per game project: open items, newest release and its CI, newest playtest, open crash groups. A missing feed table reads as empty. */
export function gameStatus(db) {
    const rows = (sql, ...a) => { try { return db.prepare(sql).all(...a) } catch (e) { if (/no such table/.test(e.message)) return []; throw e } }
    const open = S.OPEN_STATUSES.map(() => '?').join(',')
    return rows("SELECT id, slug, name FROM Project WHERE type = 'game' AND archived = 0 ORDER BY sort, slug").map((p) => {
        // feeds use the short perf slug (fc) or the project slug
        const slugs = [...new Set([p.slug, ...rows('SELECT slug FROM PerfGame WHERE name = ? OR repo = ?', p.name, p.slug).map((g) => g.slug)])]
        const q = slugs.map(() => '?').join(',')
        const items = rows(`SELECT i.status, i.kind FROM ItemProject ip JOIN Item i ON i.id = ip.itemId WHERE ip.projectId = ? AND i.kind != 'check' AND i.status IN (${open})`, p.id, ...S.OPEN_STATUSES)
        const rel = rows('SELECT version, ci, at FROM "Release" WHERE repo = ? ORDER BY at DESC, id DESC LIMIT 1', p.slug)[0] ?? null
        const pt = rows(`SELECT tags, text, at FROM Playtest WHERE game IN (${q}) ORDER BY at DESC, id DESC LIMIT 1`, ...slugs)[0]
        const result = pt && (/\bresult=([\w-]+)/.exec(pt.text)?.[1] ?? pt.tags.split(',').find((t) => t === 'pass' || t === 'fail') ?? 'note')
        const crashes = rows(`SELECT COUNT(*) n FROM CrashGroup WHERE status = 'open' AND game IN (${q})`, ...slugs)[0]?.n ?? 0
        return { slug: p.slug, name: p.name, open: items.length, issues: items.filter((i) => i.kind === 'issue').length, blocked: items.filter((i) => i.status === 'blocked').length,
            release: rel, playtest: pt ? { result, at: pt.at } : null, crashes }
    })
}

export function gameLine(g) {
    const d = (t) => String(t).slice(0, 10)
    return `- ${g.name}: ${g.open} open (${g.issues} issues, ${g.blocked} blocked); ` +
        `${g.release ? `${g.release.version} ${d(g.release.at)} CI ${g.release.ci}` : 'no release'}; ` +
        `${g.playtest ? `playtest ${g.playtest.result} ${d(g.playtest.at)}` : 'no playtest'}; ${g.crashes} open crash groups`
}
