// RSI board, the database side (CLI, node:sqlite). Detect -> judge -> fix -> remeasure for every asset domain:
//  * `syncDoc` turns an audit document (rsi_asset_audit.py, schema rsi-assets/2) into findings: one per failing flag, created
//    when the flag appears and closed (state remeasured, with the score before and after) when the audit no longer raises it.
//  * `refresh` runs the audit tool for each texture tier, ingests the result and syncs the findings; `maybeRefresh` is the
//    scheduled call from `tick`, so nobody runs `assets ingest` by hand.
//  * Every finding carries its next action; a pack with open findings gets a fix item (rsi-assets-<pack>) queued for agents.
// The process side (stale / duplicate / blocked items) is lib/rsi-blockers.mjs.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import * as S from './store.mjs'
import * as AS from './assets.mjs'
import { syncBlockers } from './rsi-blockers.mjs'
import * as F from './rsi-flags.mjs'
import { syncMaps, scanLogs } from './rsi-maps.mjs'
import { copySubjects, COPY_TEXT, isRowFinding, syncPackRules, vendoredSubjects } from './assets-packrules.mjs'
import * as AK from './assets-sources.mjs'
import { AUDIT_DIR } from './assets-files.mjs'
import * as G from './rsi-group.mjs'
import * as K from './assets-kinds.mjs'
import { filerBudget } from './filers.mjs'

/** Texture codes whose verdict depends on the tier's budget; every other texture flag is the same on each tier and is
 *  stored once (tier ''), judged on the primary run, so one missing texture is one finding, not one per tier. */
export const TIER_CODES = new Set(['LOW_TEX', 'LOSSY_TEX'])
const tierOf = (domain, code, tier) => (domain === 'textures' && TIER_CODES.has(code) ? tier : '')

export const SETTINGS = {
    rsiRefreshHours: 6,          // audit refresh interval in hours, 0 = never auto-refresh
    rsiTiers: 'low,medium,high', // video-settings texture tiers the audit judges; the last one is the one stored on the asset rows
    rsiAuditScript: '',          // path to rsi_asset_audit.py; empty = NIGHTLY_RSI_AUDIT (the tool lives in whichever repo you keep it in)
    rsiAuditDir: '',             // audit output dir; empty = NIGHTLY_ASSETS_DIR, then <checkout>/data/rsi-assets (the panel serves NIGHTLY_ASSETS_DIR or the default only)
    rsiMeshBudget: 600,          // maps auditor: visible mesh instances over this raise MESH_OVER_BUDGET, 0 = off
    rsiAlphaBoxBudget: 50,       // maps auditor: alpha-blended BoxMesh instances over this raise ALPHA_BOXES, 0 = off
    rsiCensusDir: '',            // empty = no map census; else the directory where perf_bench --mesh-census logs are written
    rsiCensusLogs: 'draws-bench.*\\.log$', // regex over file names in rsiCensusDir that are census logs
    rsiCensusGame: 'game',       // game name for a census log that does not print its game (`inf <game> <game> starting`)
    assetForbidPaths: '',        // comma-separated regexes on model paths no source may hold (FORBIDDEN_PATH); sources add their own forbidPaths
    rsiAuditMaxHours: 36,        // the newest ingested audit is older than this: raises AUDIT_STALE and files the item rsi-audit-stale, 0 = off
    rsiStaleDays: 30,            // an open, untouched item older than this is stale (non-owner items are closed), 0 = off
    rsiOwnerWait: '',            // regex (case-insensitive) for a note that waits on the owner; empty = built-in phrasing plus NIGHTLY_OWNER's name
    rsiOwnerOnly: '',            // regex for the work that may wait on the owner (matched on title and note); empty = the prod website deploy
}
export const SETTING_KEYS = Object.keys(SETTINGS)
export const setting = (db, k) => { const v = S.getSetting(db, k); return v == null ? SETTINGS[k] : typeof SETTINGS[k] === 'number' ? Number(v) : v }

const MIGRATION = path.join(S.ROOT, 'prisma', 'migrations', '20261124000000_rsi_findings', 'migration.sql')
export function ensure(db) {
    const sql = readFileSync(MIGRATION, 'utf8').split('\n').filter((l) => !l.trim().startsWith('--')).join('\n')
    for (const st of sql.split(/;\s*(?:\n|$)/).map((x) => x.trim()).filter(Boolean)) db.exec(st)
    F.ensure(db)
    collapseTiers(db)
}

/** Idempotent: fold the per-tier copies of tier-independent texture findings into one row (tier ''). Keeps the copy of the
 *  last tier (else the newest) and closes nothing else; the dropped copies were the same finding counted again. */
function collapseTiers(db) {
    const codes = [...TIER_CODES].map((c) => `'${c}'`).join(',')
    const W = `domain = 'textures' AND tier != '' AND code NOT IN (${codes})`
    if (!db.prepare(`SELECT 1 FROM RsiFinding WHERE ${W} LIMIT 1`).get()) return
    db.exec('BEGIN')
    try {
        db.exec(`DELETE FROM RsiFinding WHERE ${W} AND EXISTS (SELECT 1 FROM RsiFinding o WHERE o.subject = RsiFinding.subject AND o.code = RsiFinding.code AND o.tier = '')`)
        db.exec(`DELETE FROM RsiFinding WHERE ${W} AND id NOT IN (SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY subject, code ORDER BY status = 'open' DESC, tier = 'high' DESC, lastSeenAt DESC, id DESC) rn FROM RsiFinding WHERE ${W}) WHERE rn = 1)`)
        db.exec(`UPDATE RsiFinding SET tier = '' WHERE ${W}`)
        db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }
}

/** The board domain and next action of an audit flag come from the RsiFlag rows (lib/rsi-flags.mjs); these use the generic seed. */
export const domainOf = (code, rules) => F.domainOf(code, rules)
export const nextActionFor = (code, rules) => F.actionOf(code, rules)

const nowIso = () => new Date().toISOString()
const push = (hist, ev) => JSON.stringify([...JSON.parse(hist || '[]'), ev].slice(-20))

/** Create or update the finding for one raised flag. */
export function raise(db, f, t) {
    const old = db.prepare('SELECT * FROM RsiFinding WHERE subject = ? AND code = ? AND tier = ?').get(f.subject, f.code, f.tier)
    if (!old) {
        db.prepare('INSERT INTO RsiFinding (domain, subject, assetId, code, tier, severity, msg, nextAction, state, status, beforeScore, afterScore, itemKey, firstSeenAt, lastSeenAt, history) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
            .run(f.domain, f.subject, f.assetId ?? null, f.code, f.tier, f.severity, f.msg, f.nextAction, 'found', 'open', f.score, f.score, f.itemKey, t, t, '[]')
        return 'added'
    }
    const reopened = old.status === 'resolved'
    db.prepare('UPDATE RsiFinding SET domain=?, assetId=?, severity=?, msg=?, nextAction=?, state=?, status=\'open\', afterScore=?, itemKey=?, lastSeenAt=?, beforeScore=?, fixedAt=?, history=? WHERE id=?')
        .run(f.domain, f.assetId ?? old.assetId, f.severity, f.msg, f.nextAction, 'found', f.score, f.itemKey || old.itemKey, t,
            reopened ? f.score : old.beforeScore, reopened ? null : old.fixedAt,
            reopened ? push(old.history, { regressed: t, fixedAt: old.fixedAt, before: old.beforeScore, after: old.afterScore }) : old.history, old.id)
    return reopened ? 'reopened' : 'updated'
}

/** Close findings of the audited subjects whose flag the audit no longer raises (remeasured). */
function settle(db, subjects, seen, tier, primary, t, copies = new Map()) {
    let closed = 0
    const open = db.prepare("SELECT * FROM RsiFinding WHERE status = 'open' AND domain != 'process'").all()
    for (const r of open) {
        if (!subjects.has(r.subject) || seen.has(`${r.subject}|${r.code}|${r.tier}`)) continue
        if (r.tier ? r.tier !== tier : !primary) continue
        const score = subjects.get(r.subject)
        db.prepare("UPDATE RsiFinding SET status='resolved', state='remeasured', afterScore=?, fixedAt=?, lastSeenAt=?, nextAction=?, history=? WHERE id=?")
            .run(score, t, t, copies.has(r.subject) && !isRowFinding(r.code, r.domain) ? COPY_TEXT : 'Passes the audit: nothing to do', push(r.history, { remeasured: t, before: r.beforeScore, after: score }), r.id)
        closed++
    }
    return closed
}

/** Sync findings from an audit doc. `primary` = the tier whose run also judges the non-texture flags. */
export function syncDoc(db, doc, { tier = doc?.thresholds?.tier ?? 'high', primary = true } = {}) {
    ensure(db)
    const t = nowIso()
    const res = { added: 0, updated: 0, reopened: 0, closed: 0 }
    const subjects = new Map(), seen = new Set(), vendored = vendoredSubjects(db), copies = copySubjects(db)
    const rules = F.compile(F.list(db))
    const routed = new Map()
    const itemFor = (pack) => { if (!routed.has(pack)) routed.set(pack, routeKey(db, `rsi-assets-${pack}`)); return routed.get(pack) }
    const hasKinds = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='AssetKind'").get()
    const needSound = new Set((hasKinds ? K.list(db) : []).filter((k) => k.budget?.require_sounds).map((k) => k.key))
    db.exec('BEGIN')
    try {
        // "nobody has judged it yet" is the asset row's status (AssetWeapon.verdict), not a defect: rows an older version raised for it are closed
        res.closed += Number(db.prepare(`UPDATE RsiFinding SET status='resolved', state='remeasured', fixedAt=?, lastSeenAt=?, nextAction='Not a defect: waiting for a visual verdict is shown as the asset''s status'
            WHERE code = 'UNVERIFIED' AND status = 'open'`).run(t, t).changes)
        for (const w of doc.assets ?? doc.weapons ?? []) {
            const subject = `${w.pack}/${w.weapon_id}`
            if (vendored.has(subject)) continue                  // a copy of a pack asset: judged once, on the pack row
            subjects.set(subject, w.score ?? AS.scoreOf(w.flags ?? []))
            const row = db.prepare('SELECT * FROM AssetWeapon WHERE pack = ? AND weaponId = ?').get(w.pack, w.weapon_id)
            // sounds are attached on this side (sidecar / event attach), so the audit tool cannot raise NO_SOUNDS: judge it here
            if (primary && row && needSound.has(row.kind) && !row.soundCount) {
                seen.add(`${subject}|NO_SOUNDS|`)
                res[raise(db, { domain: domainOf('NO_SOUNDS', rules), subject, assetId: row.id, code: 'NO_SOUNDS', tier: '', severity: 'warn', score: subjects.get(subject),
                    msg: `no sounds matched to this ${row.kind}`, nextAction: nextActionFor('NO_SOUNDS', rules), itemKey: itemFor(w.pack) }, t)]++
            }
            // an asset that passes raises nothing: its open findings are closed below (settle), so the board never reopens and recloses them
            if (row ? row.pass : w.pass) continue
            for (const fl of w.flags ?? []) {
                if (fl.code === 'UNVERIFIED') continue
                const domain = domainOf(fl.code, rules)
                if (copies.has(subject) && !isRowFinding(fl.code, domain)) continue   // the same file is judged on another row
                const ft = tierOf(domain, fl.code, tier)
                if (!ft && !primary) continue
                seen.add(`${subject}|${fl.code}|${ft}`)
                res[raise(db, { domain, subject, assetId: row?.id, code: fl.code, tier: ft, severity: fl.severity, score: subjects.get(subject),
                    msg: fl.msg ?? '', nextAction: nextActionFor(fl.code, rules), itemKey: itemFor(w.pack) }, t)]++
            }
        }
        res.closed += settle(db, subjects, seen, tier, primary, t, copies)
        db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }
    return res
}

/** The key an item was merged into, read from its newest "Merged into X" / "Duplicate of X" note; null when it was closed for another reason. */
function mergedInto(db, it) {
    if (it.status !== 'wontfix') return null
    for (const n of db.prepare('SELECT body FROM Note WHERE itemId = ? ORDER BY id DESC').all(it.id)) {
        const m = /\b(?:merged into|duplicate of) ([a-z0-9][a-z0-9._-]*)/i.exec(n.body)
        const key = m?.[1].replace(/[._-]+$/, '')
        if (key && key !== it.key && S.getItem(db, key)) return key
    }
    return null
}
/** Where findings for `key` belong: the item itself, or the end of its merge chain. A loop of merges stays on `key`. */
export function routeKey(db, key) {
    const seen = new Set()
    for (let k = key; ;) {
        if (seen.has(k)) return key
        seen.add(k)
        const it = S.getItem(db, k), next = it && mergedInto(db, it)
        if (!next) return k
        k = next
    }
}
/** The board may reopen a done item whose check fails again. wontfix is a decision and is never reopened. */
function reopenDone(db, it, note) {
    if (it.status !== 'done') return false
    S.updateItem(db, it.key, { status: 'queue' })
    S.addNote(db, it.key, note)
    return true
}

/** Queue (or refresh) one fix item per pack that has open asset findings, so fix agents are fed from the board. */
export function queueFixItems(db) {
    const rows = db.prepare("SELECT subject, code, tier, severity FROM RsiFinding WHERE status = 'open' AND domain NOT IN ('process', 'maps')").all()
    const byPack = new Map()
    for (const r of rows) { const p = r.subject.split('/')[0]; byPack.set(p, [...(byPack.get(p) ?? []), r]) }
    const made = [], budget = filerBudget(db)
    for (const [pack, fl] of byPack) {
        const key = routeKey(db, `rsi-assets-${pack}`), it = S.getItem(db, key)
        const worst = db.prepare("SELECT subject, afterScore FROM RsiFinding WHERE status = 'open' AND subject LIKE ? GROUP BY subject ORDER BY afterScore LIMIT 5").all(`${pack}/%`)
        const body = `Auto-filed from the RSI board: ${fl.length} open findings in ${pack} (${fl.filter((x) => x.severity === 'error').length} errors). Worst: ${worst.map((w) => `${w.subject.split('/')[1]} ${Math.round(w.afterScore)}`).join(', ')}.\nSee /assets and the home board; re-run \`nightly assets refresh\` after each fix. Free/own assets only; no per-game forks.`
        if (!it) {
            if (!budget.take()) continue   // over the cap: the next run files it
            S.addItem(db, { key, title: `RSI assets ${pack}: ${fl.length} open audit findings`, body, kind: 'task', addedBy: 'nightly', repos: pack, doneWhen: `audit: ${pack} has no open findings`, priority: 'bottom' })
            made.push(key)
        }
        else if (reopenDone(db, it, `Reopened by the RSI board: the audit raises ${fl.length} findings in ${pack} again.`)) made.push(key)
    }
    return made
}

// ---------- audit tool ----------
function auditScript(db) {
    const cfg = setting(db, 'rsiAuditScript') || process.env.NIGHTLY_RSI_AUDIT
    return cfg && existsSync(cfg) ? cfg : null
}

function toolMissing(db, on) {
    const t = nowIso()
    const k = ['rsi-audit-tool', 'NO_AUDIT_TOOL', '']
    if (!on) { db.prepare("UPDATE RsiFinding SET status='resolved', state='remeasured', fixedAt=? WHERE subject=? AND code=? AND tier=? AND status='open'").run(t, ...k); return }
    const old = db.prepare('SELECT id FROM RsiFinding WHERE subject=? AND code=? AND tier=?').get(...k)
    const vals = ['process', k[0], k[1], 'error', 'rsi_asset_audit.py not found: the scheduled audit cannot run',
        'Set the rsiAuditScript setting or NIGHTLY_RSI_AUDIT to the path of rsi_asset_audit.py']
    if (old) db.prepare("UPDATE RsiFinding SET status='open', state='found', msg=?, nextAction=?, lastSeenAt=? WHERE id=?").run(vals[4], vals[5], t, old.id)
    else db.prepare('INSERT INTO RsiFinding (domain, subject, code, severity, msg, nextAction, firstSeenAt, lastSeenAt) VALUES (?,?,?,?,?,?,?,?)').run(vals[0], k[0], k[1], vals[3], vals[4], vals[5], t, t)
}

/**
 * Fail loudly when the audit has not landed for rsiAuditMaxHours: an open process finding plus the item rsi-audit-stale
 * (the job `rsi-audit.sh` is the intended source of audits; a panel on another host than the packs cannot refresh by itself).
 * The age is the newest AssetAuditHistory row, i.e. the last ingest, from any path.
 */
export function auditStale(db, at = new Date()) {
    const hours = setting(db, 'rsiAuditMaxHours')
    if (!hours) return null
    AS.ready(db); ensure(db)
    const last = AS.history(db, { limit: 1 }).at(-1)?.at ?? null
    const age = last ? (at - Date.parse(last)) / 3600_000 : Infinity
    const key = routeKey(db, 'rsi-audit-stale'), t = at.toISOString(), k = ['rsi-audit-stale', 'AUDIT_STALE', '']
    const old = db.prepare('SELECT id, status FROM RsiFinding WHERE subject=? AND code=? AND tier=?').get(...k)
    if (age <= hours) {
        if (old?.status === 'open') db.prepare("UPDATE RsiFinding SET status='resolved', state='remeasured', fixedAt=? WHERE id=?").run(t, old.id)
        const it = S.getItem(db, key)
        if (it && key === 'rsi-audit-stale' && it.status !== 'done' && it.status !== 'wontfix') { S.updateItem(db, key, { status: 'done' }); S.addNote(db, key, `Audit ingested ${last}: fresh again.`) }
        return null
    }
    const msg = last ? `the newest audit ingest is ${Math.round(age)} h old (limit ${hours} h): last at ${last}` : 'no audit has ever been ingested'
    const next = 'Check the Nightly "RSI audit" schedule: `nightly runs`, then `nightly start "RSI audit"`; the job runs rsi_asset_audit.py where the packs live and ingests into this database'
    if (old) db.prepare("UPDATE RsiFinding SET status='open', state='found', msg=?, nextAction=?, lastSeenAt=? WHERE id=?").run(msg, next, t, old.id)
    else db.prepare('INSERT INTO RsiFinding (domain, subject, code, severity, msg, nextAction, firstSeenAt, lastSeenAt) VALUES (?,?,?,?,?,?,?,?)').run('process', k[0], k[1], 'error', msg, next, t, t)
    const it = S.getItem(db, key), body = `Auto-filed: ${msg}.\n${next}.`
    if (!it) S.addItem(db, { key, title: `RSI audit is stale: ${last ? Math.round(age) + ' h since the last ingest' : 'never ingested'}`, body, kind: 'task', addedBy: 'nightly', repos: 'nightly', doneWhen: `an audit ingest newer than ${hours} h (nightly assets history)`, priority: 'top' })
    else reopenDone(db, it, `Reopened: ${msg}.`)
    return msg
}

/** Run the audit for every tier, ingest the stored tier, sync findings, queue fix items. Returns a summary. */
export function refresh(db, { onLog = () => {} } = {}) {
    AS.ready(db); ensure(db)
    const script = auditScript(db)
    toolMissing(db, !script)
    if (!script) throw new Error('rsi_asset_audit.py not found (set rsiAuditScript or NIGHTLY_RSI_AUDIT)')
    const tiers = String(setting(db, 'rsiTiers')).split(',').map((x) => x.trim()).filter(Boolean)
    const out = setting(db, 'rsiAuditDir') || AUDIT_DIR()
    mkdirSync(out, { recursive: true })
    const sum = { tiers: {}, ingested: null, made: [] }
    const cfgFile = path.join(out, 'rsi-config.json')   // sources, kinds and budgets come from the database, never from the tool
    const cfg = AK.exportConfig(db, { tiers })
    if (!cfg.sources.length) throw new Error('no asset sources: add one with `nightly assets source add` (or the /assets/sources page)')
    writeFileSync(cfgFile, JSON.stringify(cfg, null, 2))
    tiers.forEach((tier, i) => {
        const last = i === tiers.length - 1
        const r = spawnSync('python3', ['-I', script, '--config', cfgFile, '--out', out, '--tier', tier, ...(last ? [] : ['--no-glb'])], { encoding: 'utf8', timeout: 20 * 60_000, maxBuffer: 16 << 20 })
        if (r.status !== 0) throw new Error(`audit tier ${tier} failed: ${(r.stderr || r.stdout || '').trim().split('\n').pop()}`)
        const file = path.join(out, tier === 'high' ? 'audit.json' : `audit-${tier}.json`)
        const doc = JSON.parse(readFileSync(file, 'utf8'))
        onLog(`tier ${tier}: ${doc.summary?.assets ?? doc.summary?.weapons} assets, ${doc.summary?.pass} pass`)
        applyTier(db, doc, tier, last, sum, out)
    })
    finishRefresh(db, sum)
    return sum
}

/** One tier's audit document into the database: the last (stored) tier also ingests the rows; every tier syncs its findings. */
export function applyTier(db, doc, tier, last, sum = { tiers: {} }, auditDir = AUDIT_DIR()) {
    AS.ready(db); ensure(db)
    if (last) {
        sum.ingested = AS.ingestAudit(db, doc, { auditDir })
        sum.packRules = syncPackRules(db)
    }
    sum.tiers[tier] = syncDoc(db, doc, { tier: doc.thresholds?.tier ?? tier, primary: last })
    return sum
}

/** The census data `reconcile` judges maps by: the latest census per map under the configured budgets (empty when no census directory is set). */
export function mapsOpt(db) {
    const dir = setting(db, 'rsiCensusDir')
    return { censuses: dir ? scanLogs(dir, { logs: setting(db, 'rsiCensusLogs'), game: setting(db, 'rsiCensusGame') }) : [], budget: setting(db, 'rsiMeshBudget'), alphaBudget: setting(db, 'rsiAlphaBoxBudget') }
}
export const reconcile = (db, o = {}) => G.reconcile(db, { ...o, maps: mapsOpt(db) })

/** After the last tier: board fix-ups, fix items, blockers, maps; stamps rsiLastRefreshAt. */
export function finishRefresh(db, sum = {}) {
    db.exec("UPDATE RsiFinding SET domain = 'models' WHERE domain = 'weapons'")
    db.exec("UPDATE RsiFinding SET assetId = (SELECT id FROM AssetWeapon WHERE pack || '/' || weaponId = subject) WHERE assetId IS NULL AND domain != 'process'")
    sum.reconciled = reconcile(db)
    sum.made = queueFixItems(db)
    sum.blockers = syncBlockers(db)
    sum.maps = syncMaps(db, { budget: setting(db, 'rsiMeshBudget'), alphaBudget: setting(db, 'rsiAlphaBoxBudget'), dir: setting(db, 'rsiCensusDir'), logs: setting(db, 'rsiCensusLogs'), game: setting(db, 'rsiCensusGame') })
    auditStale(db)
    S.setSetting(db, 'rsiLastRefreshAt', nowIso())
    return sum
}

/** From `tick`: start a refresh detached when the last one is older than rsiRefreshHours. */
export function maybeRefresh(db, at = new Date()) {
    const hours = setting(db, 'rsiRefreshHours')
    if (!hours || AS.pending(db) || !auditScript(db)) return null   // no tool on this host (a panel away from the packs): the scheduled job `rsi-audit.sh` does the audit, auditStale() shouts if it stops
    const last = S.getSetting(db, 'rsiLastRefreshAt')
    if (last && at - Date.parse(last) < hours * 3600_000) return null
    S.setSetting(db, 'rsiLastRefreshAt', at.toISOString())   // claim it, so overlapping ticks do not start two
    spawn(process.execPath, [path.join(S.ROOT, 'bin', 'nightly.mjs'), 'rsi', 'refresh'], { detached: true, stdio: 'ignore', env: process.env }).unref()
    return 'rsi audit refresh started'
}

/** From `tick`: the cheap process pass (stale / duplicate / blocked) at most every 30 minutes, then the audit refresh when due. */
export function tickHook(db, at = new Date()) {
    const lines = []
    const last = S.getSetting(db, 'rsiBlockersAt')
    if (!last || at - Date.parse(last) >= 30 * 60_000) {
        S.setSetting(db, 'rsiBlockersAt', at.toISOString())
        ensure(db)
        const r = syncBlockers(db)
        if (r.closed) lines.push(`rsi: ${r.closed} stale/duplicate items auto-closed`)
        const g = reconcile(db)
        if (g.gone + g.passes) lines.push(`rsi: ${g.passes} findings of passing assets and ${g.gone} of gone assets auto-closed`)
    }
    const m = maybeRefresh(db, at)
    if (m) lines.push(m)
    const st = auditStale(db, at)
    if (st) lines.push(`rsi: audit stale: ${st}`)
    return lines
}

/** Per domain: open and resolved findings (raw counts, one row per asset and flag), plus the grouped counts (causes, assets). */
export function board(db) {
    ensure(db)
    const g = new Map(G.summary(db).map((d) => [d.domain, d]))
    return db.prepare("SELECT domain, SUM(status='open') AS open, SUM(status='resolved') AS resolved FROM RsiFinding GROUP BY domain ORDER BY domain").all()
        .map((d) => ({ ...d, causes: g.get(d.domain)?.causes ?? 0, assets: g.get(d.domain)?.assets ?? 0 }))
}

/** The grouped board: one entry per root cause (domain, flag, pack) with its asset count; `assets` lists the individual findings of the causes matching the filters. */
export function boardCauses(db, filter = {}) {
    ensure(db)
    return G.causes(db, filter)
}
