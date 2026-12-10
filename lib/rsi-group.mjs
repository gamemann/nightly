// RSI board noise control: findings are filed per (asset, flag, tier), thousands of them. This module
//  * rolls open findings up by root cause (domain + flag code + pack): one entry with the asset count and a drill-down link;
//  * reconciles: a finding whose asset now passes the audit, or whose asset is gone, is closed (status resolved, history kept).
// Nothing is deleted: a closed finding keeps its row and gets a history event, and a later audit can reopen it (rsi.raise).
import * as F from './rsi-flags.mjs'
import { judge } from './rsi-maps.mjs'
import { betterOf } from './perf.mjs'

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
const hasTable = (db, t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t)
const parseJson = (s, d) => { try { return JSON.parse(s) } catch { return d } }

/** Open asset findings whose asset is gone (no AssetWeapon row) or passes (AssetWeapon.pass = 1): [{ id, why, ... }]. */
function assetClosures(db) {
    const hasPass = hasCol(db, 'AssetWeapon', 'pass'), hasScore = hasCol(db, 'AssetWeapon', 'score')
    const rows = db.prepare(`SELECT f.id, f.domain, f.subject, f.code, f.beforeScore, f.afterScore, f.history, a.id AS aid, ${hasPass ? 'a.pass' : '0'} AS pass, ${hasCol(db, 'AssetWeapon', 'soundCount') ? 'a.soundCount' : '0'} AS sounds, ${hasScore ? 'a.score' : 'NULL'} AS score
        FROM RsiFinding f LEFT JOIN AssetWeapon a ON a.pack || '/' || a.weaponId = f.subject
        WHERE f.status = 'open' AND f.domain IN (${IN})`).all()
    // NO_SOUNDS is judged on soundCount, not on the audit verdict (a visually passing weapon can still be silent)
    const ok = (r) => (r.code === 'NO_SOUNDS' ? r.sounds > 0 : !!r.pass)
    return rows.map((r) => ({ ...r, why: r.aid == null ? 'gone' : ok(r) ? 'passes' : '' })).filter((r) => r.why)
}

/**
 * Map findings: `censuses` are the latest census per map (rsi-maps scanLogs); null/empty = no census data, nothing is judged
 * (an unset census directory must not look like every map being gone). A map with no census left is gone; one whose census no
 * longer raises the code under the budgets passes.
 */
function mapClosures(db, censuses, budgets) {
    if (!censuses?.length) return []
    const by = new Map(censuses.map((c) => [c.subject, c]))
    const rows = db.prepare("SELECT id, domain, subject, code, beforeScore, afterScore, history FROM RsiFinding WHERE status = 'open' AND domain = 'maps'").all()
    const out = []
    for (const r of rows) {
        const c = by.get(r.subject)
        if (!c) out.push({ ...r, why: 'gone' })
        else if (!judge(c, budgets).some((f) => f.code === r.code)) out.push({ ...r, why: 'passes' })
    }
    return out
}

/**
 * Perf findings (their own table). Gone: the game is no longer registered. Passes: a budget finding whose metric the game's
 * latest run (same platform/role/map/bots as the finding's scope when it has one) now keeps within the limit. An open finding
 * that is already remeasured is only closed.
 */
function perfClosures(db) {
    if (!hasTable(db, 'PerfFinding') || !hasTable(db, 'PerfGame')) return []
    const games = new Set(db.prepare('SELECT slug FROM PerfGame').all().map((g) => g.slug))
    const latest = db.prepare('SELECT m.value v, r.id rid FROM PerfMetric m JOIN PerfRun r ON r.id = m.runId WHERE r.game = ? AND m.name = ? ORDER BY r.ranAt DESC, r.id DESC LIMIT 1')
    const scoped = db.prepare('SELECT m.value v, r.id rid FROM PerfMetric m JOIN PerfRun r ON r.id = m.runId WHERE r.game = ? AND m.name = ? AND r.platform = ? AND r.role = ? AND r.map = ? AND r.bots = ? ORDER BY r.ranAt DESC, r.id DESC LIMIT 1')
    const out = []
    for (const r of db.prepare("SELECT * FROM PerfFinding WHERE status = 'open'").all()) {
        const base = { id: r.id, subject: `${r.game}/${r.metric}`, code: r.metric, domain: 'perf', history: r.history, beforeScore: r.value }
        if (!games.has(r.game)) { out.push({ ...base, why: 'gone' }); continue }
        if (r.state === 'remeasured') { out.push({ ...base, why: 'passes' }); continue }
        if (r.kind !== 'budget') continue
        const s = parseJson(r.scope, {})
        const m = s.platform ? scoped.get(r.game, r.metric, s.platform, s.role ?? 'client', s.map ?? '', s.bots ?? 0) : latest.get(r.game, r.metric)
        if (m && (betterOf(r.metric) === 'higher' ? m.v >= r.limit : m.v <= r.limit)) out.push({ ...base, why: 'passes', after: m.v, runId: m.rid })
    }
    return out
}

/**
 * Close open findings whose subject is gone or passes now, in three domains: assets (AssetWeapon), maps (census) and perf
 * (PerfFinding). Idempotent. The row stays, with status resolved and a history event naming the reason, so nothing is lost;
 * `dryRun` counts and changes nothing. `maps` = { censuses, budget, alphaBudget } (omitted: maps are not judged).
 * Returns { gone, passes, open, openAfter, byDomain: { <domain>: { gone, passes } }, sample }; open counts the three domains.
 */
export function reconcile(db, { dryRun = false, maps = null } = {}) {
    const perfOpen = hasTable(db, 'PerfFinding') ? db.prepare("SELECT COUNT(*) n FROM PerfFinding WHERE status = 'open'").get().n : 0
    const open = db.prepare(`SELECT COUNT(*) n FROM RsiFinding WHERE status = 'open' AND domain IN (${IN}, 'maps')`).get().n + perfOpen
    const res = { gone: 0, passes: 0, open, openAfter: open, byDomain: {}, sample: [] }
    const t = nowIso()
    const asset = assetClosures(db), mp = mapClosures(db, maps?.censuses, { budget: maps?.budget, alphaBudget: maps?.alphaBudget }), perf = perfClosures(db)
    const updRsi = db.prepare("UPDATE RsiFinding SET status='resolved', state='remeasured', fixedAt=?, lastSeenAt=?, afterScore=COALESCE(?, afterScore), nextAction=?, history=? WHERE id=?")
    const updPerf = !perf.length ? null : db.prepare("UPDATE PerfFinding SET status='resolved', state='remeasured', afterValue=COALESCE(?, afterValue), remeasuredRunId=COALESCE(?, remeasuredRunId), remeasuredAt=?, fixedAt=COALESCE(fixedAt, ?), updatedAt=?, history=? WHERE id=?")
    if (!dryRun) db.exec('BEGIN')
    try {
        for (const r of [...asset, ...mp, ...perf]) {
            res[r.why]++
            const d = (res.byDomain[r.domain] ??= { gone: 0, passes: 0 })
            d[r.why]++
            if (res.sample.length < 5) res.sample.push(`${r.subject} ${r.code} (${r.why})`)
            if (dryRun) continue
            const hist = JSON.stringify([...parseJson(r.history || '[]', []), { closed: t, reason: r.why, before: r.beforeScore, after: r.score ?? r.after ?? r.afterScore }].slice(-20))
            if (r.domain === 'perf') updPerf.run(r.after ?? null, r.runId ?? null, t, t, t, hist, r.id)
            else updRsi.run(t, t, r.score ?? null, REASONS[r.why], hist, r.id)
        }
        if (!dryRun) db.exec('COMMIT')
    } catch (e) { if (!dryRun) db.exec('ROLLBACK'); throw e }
    res.openAfter = open - res.gone - res.passes
    return res
}
