// RSI board noise control: findings are filed per (asset, flag, tier), thousands of them. This module
//  * rolls open findings up by root cause (domain + flag code + pack): one entry with the asset count and a drill-down link;
//  * reconciles: a finding whose asset now passes the audit, or whose asset is gone, is closed (status resolved, history kept).
// Nothing is deleted: a closed finding keeps its row and gets a history event, and a later audit can reopen it (rsi.raise).
import * as F from './rsi-flags.mjs'

const ASSET_DOMAINS = ['models', 'textures', 'animations', 'sounds', 'weapons']
const IN = ASSET_DOMAINS.map((d) => `'${d}'`).join(',')
const SEV = { error: 0, warn: 1, info: 2 }
const nowIso = () => new Date().toISOString()
export const packOf = (subject) => String(subject).split('/')[0]

/** Link to the individual assets behind one cause (the /tools/rsi drill-down). */
export const causeHref = (c, tier = '') => `/tools/rsi?view=assets&domain=${c.domain}&code=${encodeURIComponent(c.code)}&pack=${encodeURIComponent(c.pack)}${c.domain === 'textures' && tier ? `&tier=${tier}` : ''}`

/**
 * Open asset findings grouped by root cause. Texture findings are per video tier, so `tier` picks one (default: all tiers,
 * counted as distinct assets). Worst cause first: errors, then asset count.
 */
export function causes(db, { domain = '', pack = '', code = '', tier = '' } = {}) {
    const w = [`status = 'open'`, `domain IN (${IN})`], a = []
    if (domain) { w.push('domain = ?'); a.push(domain) }
    if (code) { w.push('code = ?'); a.push(code) }
    if (tier) { w.push("(domain != 'textures' OR tier = ?)"); a.push(tier) }
    const rows = db.prepare(`SELECT domain, code, subject, severity, nextAction FROM RsiFinding WHERE ${w.join(' AND ')}`).all(...a)
    const rules = F.compile(F.list(db))
    const by = new Map()
    for (const r of rows) {
        const p = packOf(r.subject)
        if (pack && p !== pack) continue
        const k = `${r.domain}|${r.code}|${p}`
        let c = by.get(k)
        if (!c) by.set(k, c = { domain: r.domain, code: r.code, pack: p, severity: r.severity, nextAction: r.nextAction, assets: new Set(), findings: 0 })
        c.findings++
        c.assets.add(r.subject)
        if ((SEV[r.severity] ?? 3) < (SEV[c.severity] ?? 3)) c.severity = r.severity
    }
    return [...by.values()].map((c) => {
        const subjects = [...c.assets].sort()
        const label = rules.find((x) => x.label && x.re.test(c.code))?.label ?? ''
        return { domain: c.domain, code: c.code, pack: c.pack, label, severity: c.severity, nextAction: c.nextAction, assets: subjects.length, findings: c.findings, samples: subjects.slice(0, 3), href: causeHref(c, tier) }
    }).sort((x, y) => (SEV[x.severity] ?? 3) - (SEV[y.severity] ?? 3) || y.assets - x.assets || x.domain.localeCompare(y.domain) || x.code.localeCompare(y.code) || x.pack.localeCompare(y.pack))
}

/** Per-domain totals of the grouped view: causes, assets (summed over causes) and raw findings. */
export function summary(db) {
    const by = new Map()
    for (const c of causes(db)) { const d = by.get(c.domain) ?? { domain: c.domain, causes: 0, assets: 0, findings: 0 }; d.causes++; d.assets += c.assets; d.findings += c.findings; by.set(c.domain, d) }
    return [...by.values()].sort((x, y) => x.domain.localeCompare(y.domain))
}

const REASONS = {
    gone: 'Asset is gone from the audited packs: closed automatically',
    passes: 'Asset passes the audit: closed automatically',
}
const hasCol = (db, t, c) => !!db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get(t, c)

/**
 * Close open asset findings whose asset is gone (no AssetWeapon row) or passes (AssetWeapon.pass = 1). Idempotent. The row stays,
 * with status resolved and a history event naming the reason, so nothing is lost; `dryRun` counts and changes nothing.
 * Returns { gone, passes, open, openAfter, byDomain: { <domain>: { gone, passes } }, sample }.
 */
export function reconcile(db, { dryRun = false } = {}) {
    const open = db.prepare(`SELECT COUNT(*) n FROM RsiFinding WHERE status = 'open' AND domain IN (${IN})`).get().n
    const res = { gone: 0, passes: 0, open, openAfter: open, byDomain: {}, sample: [] }
    const hasPass = hasCol(db, 'AssetWeapon', 'pass'), hasScore = hasCol(db, 'AssetWeapon', 'score')
    const rows = db.prepare(`SELECT f.id, f.domain, f.subject, f.code, f.beforeScore, f.afterScore, f.history, a.id AS aid, ${hasPass ? 'a.pass' : '0'} AS pass, ${hasScore ? 'a.score' : 'NULL'} AS score
        FROM RsiFinding f LEFT JOIN AssetWeapon a ON a.pack || '/' || a.weaponId = f.subject
        WHERE f.status = 'open' AND f.domain IN (${IN})`).all()
    const t = nowIso()
    const upd = db.prepare("UPDATE RsiFinding SET status='resolved', state='remeasured', fixedAt=?, lastSeenAt=?, afterScore=COALESCE(?, afterScore), nextAction=?, history=? WHERE id=?")
    if (!dryRun) db.exec('BEGIN')
    try {
        for (const r of rows) {
            const why = r.aid == null ? 'gone' : r.pass ? 'passes' : ''
            if (!why) continue
            res[why]++
            const d = (res.byDomain[r.domain] ??= { gone: 0, passes: 0 })
            d[why]++
            if (res.sample.length < 5) res.sample.push(`${r.subject} ${r.code} (${why})`)
            if (dryRun) continue
            const hist = JSON.stringify([...JSON.parse(r.history || '[]'), { closed: t, reason: why, before: r.beforeScore, after: r.score ?? r.afterScore }].slice(-20))
            upd.run(t, t, r.score, REASONS[why], hist, r.id)
        }
        if (!dryRun) db.exec('COMMIT')
    } catch (e) { if (!dryRun) db.exec('ROLLBACK'); throw e }
    res.openAfter = open - res.gone - res.passes
    return res
}
