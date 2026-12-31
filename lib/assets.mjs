// ASSETS (RSI) tab, the database side (CLI, node:sqlite; the panel only reads these tables through Prisma).
// One AssetWeapon row per asset (any kind) with its audit record in `data`. Rows come from `assets ingest` (audit.json from the
// shared rsi_asset_audit.py tool) or from `assets scan` (a directory scan of the configured sources, so every asset is listed
// before an audit exists). An audit row is never overwritten by a scan. Sources and kinds live in their own tables.
import { attachCaptures } from './assets-captures.mjs'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { imageBytes, readModel } from './glb.mjs'
import { AUDIT_DIR, SERVE_ROOTS, resolveFile, setExtraRoots, underRoots } from './assets-files.mjs'
import { attachSidecar } from './assets-anim.mjs'
import { ensureColumns, shapeOf } from './asset-cols.mjs'
import { inherit } from './assets-inherit.mjs'
import { ratingSql, ratingsOf } from './asset-ratings.mjs'
import * as COV from './asset-coverage.mjs'
import * as K from './assets-kinds.mjs'
import * as S from './assets-sources.mjs'
import { inOwnFolder, scan, walk, probeAudio, skipDir } from './assets-scan.mjs'
import { eventGames, idCandidates, normId, soundMatches, withEvents } from './assets-events.mjs'
import { SEVERITY_COST, passes, requireTextures, scoreOf } from './assets-checks.mjs'
import { applyJudge, rejudgeAll, setRowVerdict, settleJudged, storedVerdict, syncReviews, syncDirVerdict } from './assets-verdict.mjs'
export { AUDIT_DIR, SERVE_ROOTS, resolveFile, underRoots, scan, probeAudio, SEVERITY_COST, passes, scoreOf }
export { packMatch } from './assets-scan.mjs'
import { linkAttachments, prepareAttachment } from './assets-attach.mjs'
export { forAsset as attachmentsOf } from './assets-attach.mjs'

const MIGRATIONS = ['20261123000000_assets', '20261125000000_asset_sources_kinds', '20261126000000_asset_audit_history', '20261205000000_asset_attachments', '20261231000000_asset_ratings']
const MIG_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'prisma', 'migrations')
const safeJson = (t) => { try { return JSON.parse(t) } catch { return {} } }
const hasTable = (db, t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t)

// ---------- schema ----------
export function pending(db) { return !hasTable(db, 'AssetWeapon') || !hasTable(db, 'AssetSource') }
/** Create the tables and seed the generic kinds; with `backup` and work to do, copy the database first (VACUUM INTO, consistent under WAL). Returns the backup path or ''. */
export function migrate(db, { backup = false, dbPath = '' } = {}) {
    let bak = ''
    if (backup && pending(db)) {
        const dir = path.join(path.dirname(dbPath), 'backup')
        mkdirSync(dir, { recursive: true })
        bak = path.join(dir, `nightly-pre-assets-migrate-${new Date().toISOString().replace(/[:.]/g, '-')}.db`)
        db.exec(`VACUUM INTO '${bak.replace(/'/g, "''")}'`)
    }
    for (const m of MIGRATIONS) {
        if (m.endsWith('_assets') && hasTable(db, 'AssetWeapon')) continue
        if (m.endsWith('_sources_kinds') && hasTable(db, 'AssetSource')) continue
        if (m.endsWith('_audit_history') && hasTable(db, 'AssetAuditHistory')) continue
        if (m.endsWith('_asset_attachments') && hasTable(db, 'AssetAttachment')) continue
        apply(db, m)
    }
    ensureColumns(db)
    K.seed(db)
    K.seedMissing(db)
    return bak
}
function apply(db, m) {
    const sql = readFileSync(path.join(MIG_DIR, m, 'migration.sql'), 'utf8').split('\n').filter((l) => !l.trim().startsWith('--')).join('\n')
    for (const st of sql.split(/;\s*(?:\n|$)/).map((x) => x.trim()).filter(Boolean)) db.exec(st)
}
export function ready(db) {
    if (pending(db)) throw new Error('the assets tables are missing: run `nightly assets migrate` (it backs up the database first)')
    if (!hasTable(db, 'AssetRating')) apply(db, '20261231000000_asset_ratings')
    // the denormalised list columns are additive and idempotent, so a database from before them is upgraded in place
    const has = (c) => db.prepare("SELECT 1 FROM pragma_table_info('AssetWeapon') WHERE name=?").get(c)
    if (!has('coverage') || !has('vendoredFrom') || !has('verdict')) { const fresh = !has('verdict'); ensureColumns(db); if (fresh) rejudgeAll(db) }
}

// ---------- scan ----------
/** Sources and kinds as the scan wants them. */
export function context(db) { ready(db); return { sources: S.list(db), kinds: K.list(db) } }

// ---------- store ----------
/** A scan knows nothing of a map's original (the job in lib/map-originals.mjs attaches it), so a rescan keeps the one the row has. */
function keepOriginal(rec, files, old) {
    if (!old?.map?.original) return
    rec.map = { ...rec.map, original: old.map.original }
    if (old._files?.original) files.original = old._files.original
}
export function upsert(db, rec, files, { source = 'audit', kind } = {}) {
    kind ||= rec.kind || K.DEFAULT_KIND
    const old = db.prepare('SELECT id, source, data FROM AssetWeapon WHERE pack = ? AND weaponId = ?').get(rec.pack, rec.weapon_id)
    if (old && old.source === 'audit' && source === 'scan') return 'kept'
    attachSidecar(rec, files)
    if (old && rec.map && !rec.map.original) keepOriginal(rec, files, safeJson(old.data))
    // the judge's verdict outlives a re-audit; a judged kind with none is 'unverified' (assets-verdict.mjs)
    const verdict = applyJudge(rec, kind, old ? storedVerdict(safeJson(old.data)) : null)
    const flags = rec.flags ?? []
    const vals = [
        rec.game ?? '', kind, source, rec.model?.tris ?? 0, (rec.textures ?? []).length, (rec.animations ?? []).length, (rec.sounds ?? []).length,
        flags.length, [...new Set(flags.map((f) => f.code))].join(' '), Math.round(rec.score ?? 0), rec.pass ? 1 : 0,
        rec.audited_at ?? '', new Date().toISOString(), JSON.stringify({ ...rec, kind, _files: files }),
    ]
    const sh = shapeOf(rec, files)
    const shVals = [sh.hasModel, sh.verts, sh.materials, sh.texMax, sh.texBytes, sh.texMaps, sh.animLen, sh.soundLen, sh.soundBytes, verdict]
    const shCols = 'hasModel, verts, materials, texMax, texBytes, texMaps, animLen, soundLen, soundBytes, verdict, shape'
    if (old) {
        db.prepare('UPDATE AssetWeapon SET game=?, kind=?, source=?, tris=?, texCount=?, animCount=?, soundCount=?, flagCount=?, flagCodes=?, score=?, pass=?, auditedAt=?, updatedAt=?, data=?, hasModel=?, verts=?, materials=?, texMax=?, texBytes=?, texMaps=?, animLen=?, soundLen=?, soundBytes=?, verdict=?, shape=1 WHERE id=?').run(...vals, ...shVals, old.id)
        return 'updated'
    }
    db.prepare(`INSERT INTO AssetWeapon (pack, weaponId, game, kind, source, tris, texCount, animCount, soundCount, flagCount, flagCodes, score, pass, auditedAt, updatedAt, data, ${shCols}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${shVals.map(() => '?').join(', ')}, 1)`).run(rec.pack, rec.weapon_id, ...vals, ...shVals)
    return 'added'
}

/** Re-read each stored row's `.anim.json` sidecar (written next to its GLB by a pack's exporter) so baked clips show without a new audit. Returns the number of rows changed. */
export function attachAnim(db) {
    let n = 0
    const ctx = context(db), srcs = new Map(ctx.sources.map((x) => [x.name, x])), games = eventGames(ctx.sources)
    for (const r of db.prepare('SELECT pack, weaponId, source, data FROM AssetWeapon WHERE hasModel = 1').all()) {
        const rec = JSON.parse(r.data), files = rec._files ?? {}
        if (!attachSidecar(rec, files)) continue
        attachSounds(rec, files, srcs.get(rec.pack), games, ctx.kinds)
        if (JSON.stringify([rec.animations, rec.sounds]) === JSON.stringify([JSON.parse(r.data).animations, JSON.parse(r.data).sounds])) continue
        delete rec._files
        upsert(db, rec, files, { source: r.source, kind: rec.kind })
        n++
    }
    return n
}

/** Re-resolve the event sounds of stored rows against the sources' current event tables (a table, class table or stock folder changed) so
 *  the rows need no new audit. Files-backed sounds are kept; only entries an event table wrote are dropped and rebuilt. Returns rows changed. */
export function attachEvents(db) {
    let n = 0
    const ctx = context(db), srcs = new Map(ctx.sources.map((x) => [x.name, x])), games = eventGames(ctx.sources)
    if (!games.length && !ctx.sources.some((x) => x.config?.rootSnapshot?.sounds)) return 0
    const gameNames = new Set(games.map((g) => g.game))
    for (const r of db.prepare("SELECT pack, weaponId, source, data FROM AssetWeapon WHERE source = 'audit'").all()) {
        const src = srcs.get(r.pack)
        if (!src || !S.effective(src.config ?? {}, ctx.kinds).soundKinds.includes(JSON.parse(r.data).kind)) continue
        const rec = JSON.parse(r.data), files = rec._files ?? {}, before = JSON.stringify(rec.sounds ?? [])
        if (rec.inherited?.sounds) { rec.sounds = []; files.sounds = []; delete rec.inherited.sounds }   // another row's: rebuilt here or taken again by inherit()
        const keep = (rec.sounds ?? []).map((x) => !(x.event && gameNames.has(x.game)))
        files.sounds = (files.sounds ?? []).filter((_, i) => keep[i] ?? true)
        rec.sounds = (rec.sounds ?? []).filter((_, i) => keep[i])
        snapshotSounds(rec, files, src)
        withEvents(rec, files, games)
        if (JSON.stringify(rec.sounds) === before) continue
        delete rec._files
        upsert(db, rec, files, { source: r.source, kind: rec.kind })
        n++
    }
    return n
}

/** Resolve the open findings of asset rows that no longer exist (pruned or replaced by an audit): nothing is left to fix. */
export function closeOrphanFindings(db) {
    if (!hasTable(db, 'RsiFinding')) return 0
    const t = new Date().toISOString()
    return Number(db.prepare("UPDATE RsiFinding SET status='resolved', state='removed', fixedAt=?, lastSeenAt=?, nextAction='The asset row is gone: nothing to do' WHERE status='open' AND assetId IS NOT NULL AND assetId NOT IN (SELECT id FROM AssetWeapon) AND subject NOT IN (SELECT pack || '/' || weaponId FROM AssetWeapon)").run(t, t).changes)
}

/** Scan the enabled sources (or `only`), never overwriting audited rows. Rows of a scanned source that the scan no longer finds are dropped. */
export function scanInto(db, { only, tier = 'high', onLog } = {}) {
    const ctx = context(db)
    if (!ctx.sources.length) throw new Error('no asset sources: add one with `nightly assets source add <name> --root DIR`')
    const res = { added: 0, updated: 0, kept: 0, sources: 0, pruned: 0 }
    const covered = new Set()
    for (const r of db.prepare("SELECT pack, weaponId, data FROM AssetWeapon WHERE source = 'audit'").all()) {
        covered.add(`${r.pack}#${r.weaponId}`)
        try { covered.add(`${r.pack}|${JSON.parse(r.data).model?.glb}`) } catch { /* ignore */ }
    }
    const items = scan(ctx, { only, onLog, covered, tier })
    const names = new Set(items.map((e) => e.rec.pack))
    // a source whose root is not on this host (the panel) was not scanned: its rows are not ours to prune
    for (const s of ctx.sources.filter((x) => x.enabled && (!only?.length || only.includes(x.name)))) { if (s.root && existsSync(s.root)) names.add(s.name); S.touch(db, s.name); res.sources++ }
    db.exec('BEGIN')
    try {
        const keep = new Set(items.map((e) => `${e.rec.pack}#${e.rec.weapon_id}`))
        for (const r of db.prepare("SELECT id, pack, weaponId FROM AssetWeapon WHERE source = 'scan'").all()) if (names.has(r.pack) && !keep.has(`${r.pack}#${r.weaponId}`)) db.prepare('DELETE FROM AssetWeapon WHERE id = ?').run(r.id)
        for (const e of items) res[upsert(db, e.rec, e.files, { source: 'scan', kind: e.kind })]++
        res.events = attachEvents(db)
        // An audited row of a scanned source whose model file is gone from the source root is a deleted model: the audit that wrote it is not rerun on every scan.
        for (const s of ctx.sources.filter((x) => x.enabled && x.root && existsSync(x.root) && names.has(x.name))) {
            for (const r of db.prepare("SELECT id, data FROM AssetWeapon WHERE source = 'audit' AND pack = ?").all(s.name)) {
                let glb = ''
                try { glb = JSON.parse(r.data).model?.glb ?? '' } catch { /* keep an unreadable row */ }
                if (glb && (!existsSync(path.join(s.root, glb)) || glb.split('/').slice(0, -1).some((d) => skipDir(S.effective(s.config).exclude, d)))) { db.prepare('DELETE FROM AssetWeapon WHERE id = ?').run(r.id); res.pruned++ }
            }
        }
        res.closedFindings = closeOrphanFindings(db)
        db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }
    res.reclassified = reclassify(db, { only })
    res.inherited = inherit(db, upsert)
    res.captured = attachCaptures(db)
    res.judged = syncReviews(db)
    res.coverage = coverageTotals(db)
    return res
}
/** Apply each source's kindRules to its existing rows (audited ones too, whose kind the audit set when it last ran): a rule added
 *  for mis-kinded models takes effect now instead of at the next audit. Only rows a rule matches change. Returns how many moved. */
export function reclassify(db, { only } = {}) {
    let n = 0
    const kinds = K.list(db)
    const upd = db.prepare('UPDATE AssetWeapon SET kind = ? WHERE id = ?')
    for (const x of S.list(db).filter((y) => !only?.length || only.includes(y.name))) {
        const s = { ...x, config: S.effective(x.config, [], x.root) }          // the source's rules plus the ones its body manifest derives
        for (const r of db.prepare('SELECT id, pack, weaponId, kind, data FROM AssetWeapon WHERE pack = ?').all(s.name)) {
            let rel = '', data
            try { data = JSON.parse(r.data); rel = data.model?.glb ?? '' } catch { continue }
            const hit = (rules) => rules.find((k) => new RegExp(k.match, 'i').test(rel))
            const rule = rel && (hit(s.config.kindRules ?? []) ?? (r.kind === 'weapon' ? hit(S.PART_RULES) : undefined))
            if (!rule || rule.kind === r.kind) continue
            upd.run(rule.kind, r.id)
            // a row that became (or stopped being) a judged kind gets its verdict state now: avatar without a verdict = UNVERIFIED
            data.kind = rule.kind
            const base = { ...data, flags: (data.flags ?? []).filter((f) => f.code !== 'JUDGE_WRONG' && f.code !== 'UNVERIFIED'), score: data.base_score ?? data.score, pass: data.base_pass ?? data.pass }
            if (requireTextures(base, K.budgetOf(kinds, rule.kind))) Object.assign(data, base, { base_score: base.score, base_pass: base.pass })   // the new kind's budget: an untextured prop is NO_TEXTURES now, not a flat-colour warning
            setRowVerdict(db, { ...r, kind: rule.kind, data: JSON.stringify(data) }, storedVerdict(data)); n++
        }
    }
    settleJudged(db)
    return n
}
/** Store the audit host's root snapshots (asset-coverage.snapshotRoot, one per source), then apply what they carry: re-kind the rows by the
 *  derived body rules, resolve the event sounds from the class tables, inherit, and recompute coverage (the roots are missing on the panel host, so until now neither could see them). */
export function applySnapshots(db, snaps) {
    const sources = S.saveSnapshots(db, snaps)
    const events = attachEvents(db)
    const reclassified = reclassify(db, { only: Object.keys(snaps ?? {}) })
    const inherited = inherit(db, upsert)
    return { sources, events, reclassified, inherited, coverage: coverageTotals(db) }
}
/** Recompute every row's coverage (asset-coverage.mjs) after rows or links changed; returns {rows, complete, orphan}. */
function coverageTotals(db) { const t = COV.refresh(db).totals; return { rows: t.rows, complete: t.complete, orphan: t.orphan } }

/** One trend row per pack per ingest (created on first use, so an existing install needs no extra migrate). */
function recordHistory(db, packs) {
    if (!hasTable(db, 'AssetAuditHistory')) migrate(db)
    const at = new Date().toISOString()
    const q = db.prepare("SELECT COUNT(*) AS n, SUM(pass) AS pass, CAST(AVG(score) AS INTEGER) AS avg FROM AssetWeapon WHERE pack = ? AND source = 'audit'")
    const ins = db.prepare('INSERT INTO AssetAuditHistory (at, pack, total, pass, avgScore) VALUES (?,?,?,?,?)')
    for (const p of packs) { const r = q.get(p); if (r.n) ins.run(at, p, r.n, r.pass ?? 0, r.avg ?? 0) }
}
/** Audit history, oldest first: `[{ at, pack, total, pass, avgScore }]`; empty before the first ingest. */
export function history(db, { pack, limit = 60 } = {}) {
    if (!hasTable(db, 'AssetAuditHistory')) return []
    const rows = db.prepare(`SELECT at, pack, total, pass, avgScore FROM AssetAuditHistory ${pack ? 'WHERE pack = ?' : ''} ORDER BY at DESC, id DESC LIMIT ?`).all(...(pack ? [pack] : []), limit * (pack ? 1 : 40))
    return rows.reverse()
}

// ---------- ingest ----------
const idxCache = new Map()
function indexFiles(root, re) {
    const k = root + re
    if (!idxCache.has(k)) { const l = []; walk(root, ['.git', '.godot', '.import', 'node_modules'], (f) => { if (re.test(f)) l.push(f) }); idxCache.set(k, l) }
    return idxCache.get(k)
}
const stemOf = (f) => path.basename(f).replace(/\.[^.]+$/, '')

/** Locate the files of an audit record: the viewer glb (relative to the audit directory), the source glb in its source root, sounds by name. */
function auditFiles(rec, auditDir, src) {
    const repo = src?.root ?? ''
    const files = { glb: '', textures: [], sounds: [] }
    const viewer = rec.model?.viewer_glb && path.join(auditDir, rec.model.viewer_glb)
    const own = repo && rec.model?.glb && path.join(repo, rec.model.glb)
    files.glb = viewer && existsSync(viewer) ? viewer : own && existsSync(own) ? own : ''
    let m = null
    if (files.glb) { try { m = readModel(files.glb) } catch { /* unreadable */ } }
    const names = (m?.json.images ?? []).map((im, i) => im.name || (im.uri ? stemOf(decodeURI(im.uri)) : `image_${i}`))
    const idx = (rec.textures ?? []).map((t, i) => { const k = names.indexOf(t.name); return k >= 0 ? k : i < names.length ? i : -1 })
    let ext = null
    for (const [i, t] of (rec.textures ?? []).entries()) {
        if (idx[i] >= 0 && m && imageBytes(m, idx[i])) { files.textures.push({ kind: 'glb', index: idx[i] }); continue }
        const hit = repo && (ext ??= indexFiles(repo, /\.(png|jpe?g|webp)$/i)).find((f) => stemOf(f) === t.name)
        files.textures.push(hit ? { kind: 'file', path: hit } : { kind: 'none' })
    }
    let aud = null
    for (const s of rec.sounds ?? []) {
        const hit = repo && (aud ??= indexFiles(repo, /\.(ogg|wav|mp3)$/i)).find((f) => stemOf(f) === s.name)
        files.sounds.push(hit ? { kind: 'file', path: hit } : { kind: 'none' })
    }
    return files
}

/** On a panel without the checkout, the recordings the audit host found in the asset's own folder (root snapshot) replace the file sounds.
 *  They play once the job copies the files to `<audit dir>/sounds/<source>/`. */
function snapshotSounds(rec, files, src) {
    if (src.root && existsSync(src.root)) return
    const own = src.config?.rootSnapshot?.sounds
    const hit = own && idCandidates(rec).map((c) => own[normId(c)]).find(Boolean)
    if (!hit) return
    const ev = (rec.sounds ?? []).map((x, i) => [x, files.sounds?.[i]]).filter(([x]) => x.event)
    rec.sounds = [...hit.map(({ rel: _rel, ...s }) => s), ...ev.map(([x]) => x)]
    files.sounds = [...hit.map((s) => ({ kind: 'file', path: path.join(AUDIT_DIR(), 'sounds', src.name, s.rel) })), ...ev.map(([, f]) => f)]
}

/** The audit emits no sounds: attach the source's sounds by asset id, then the event table sounds (kinds in the source's soundKinds). */
function attachSounds(rec, files, src, games, kinds) {
    const cfg = S.effective(src?.config ?? {}, kinds)
    if (!src || cfg.soundMatch === 'none' || !cfg.soundKinds.includes(rec.kind)) return
    if (!rec.sounds?.length) {
        rec.sounds = []
        for (const f of indexFiles(src.root, /\.(ogg|wav|mp3)$/i)) {
            const dn = path.basename(path.dirname(f))
            if (cfg.soundMatch !== 'all' && !inOwnFolder(rec, dn) && !soundMatches(stemOf(f), rec.anim_weapon ?? rec.weapon_id, dn)) continue
            const p = probeAudio(f)
            rec.sounds.push({ name: stemOf(f), len: p.len, rate: p.rate, bytes: p.bytes, channels: p.channels, codec: p.codec })
            files.sounds.push({ kind: 'file', path: f })
        }
    }
    snapshotSounds(rec, files, src)
    if (games.length) withEvents(rec, files, games)
}

/** Scan entries exported by another host (schema rsi-scan/1, scripts/assets-scan-export.mjs): the panel has no checkouts, so the audit host
 *  scans the converted maps and ships them. Paths under the export's audit dir are written `@audit/...` and rebased onto this host's AUDIT_DIR.
 *  The scan rows with a `map` of the listed packs that the export no longer holds are dropped (a deleted world leaves the board). */
export function ingestScan(db, doc, { auditDir = AUDIT_DIR() } = {}) {
    if (doc?.schema !== 'rsi-scan/1' || !Array.isArray(doc.entries)) throw new Error('not a scan export: expected {"schema": "rsi-scan/1", "packs": [...], "entries": [...]}')
    const known = new Set(S.list(db).map((s) => s.name)), res = { added: 0, updated: 0, kept: 0, pruned: 0 }
    const rebase = (v) => (typeof v === 'string' && v.startsWith('@audit/') ? path.join(auditDir, v.slice(7)) : v)
    const fix = (o) => (Array.isArray(o) ? o.map(fix) : o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, fix(v)])) : rebase(o))
    const packs = new Set((doc.packs ?? []).filter((p) => known.has(p)))
    db.exec('BEGIN')
    try {
        const keep = new Set()
        for (const e of doc.entries) {
            if (!known.has(e.rec?.pack)) continue
            packs.add(e.rec.pack); keep.add(`${e.rec.pack}#${e.rec.weapon_id}`)
            res[upsert(db, e.rec, fix(e.files), { source: 'scan', kind: e.kind })]++
        }
        for (const r of db.prepare("SELECT id, pack, weaponId FROM AssetWeapon WHERE source = 'scan' AND json_extract(data, '$.map') IS NOT NULL").all()) if (packs.has(r.pack) && !keep.has(`${r.pack}#${r.weaponId}`)) { db.prepare('DELETE FROM AssetWeapon WHERE id = ?').run(r.id); res.pruned++ }
        res.closedFindings = closeOrphanFindings(db)
        db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }
    for (const p of packs) S.touch(db, p)
    res.reclassified = reclassify(db, { only: [...packs] })
    res.inherited = inherit(db, upsert)
    res.captured = attachCaptures(db)
    res.judged = syncReviews(db)
    res.coverage = coverageTotals(db)
    return res
}

/** An audit document: `assets` (or the older `weapons`) array of records; each record may carry `kind`. */
export function ingestAudit(db, doc, { auditDir = AUDIT_DIR() } = {}) {
    const ctx = context(db)
    const list = doc && (Array.isArray(doc.assets) ? doc.assets : Array.isArray(doc.weapons) ? doc.weapons : null)
    if (!list) throw new Error('not an audit file: expected {"assets": [...]} (schema rsi-assets/2) or {"weapons": [...]} (rsi-assets/1)')
    const byName = new Map(ctx.sources.map((s) => [s.name, s])), games = eventGames(ctx.sources)
    const res = { added: 0, updated: 0, kept: 0, skipped: 0 }
    db.exec('BEGIN')
    try {
        for (const w of list) {
            if (!w.pack || !w.weapon_id) { res.skipped++; continue }
            w.kind ||= 'weapon'
            w.flags ??= []
            w.score ??= scoreOf(w.flags)
            w.pass ??= passes(w.flags, w.score)
            requireTextures(w, K.budgetOf(ctx.kinds, w.kind))
            w.audited_at ??= doc.generated_at ?? new Date().toISOString()
            const src = byName.get(w.pack)
            const files = auditFiles(w, auditDir, src)
            if (w.kind === 'attachment') prepareAttachment(w, files)
            attachSounds(w, files, src, games, ctx.kinds)
            db.prepare("DELETE FROM AssetWeapon WHERE source = 'scan' AND pack = ? AND (weaponId = ? OR json_extract(data, '$.model.glb') = ?)").run(w.pack, w.weapon_id, w.model?.glb ?? '')
            res[upsert(db, w, files, { source: 'audit', kind: w.kind })]++
        }
        // The audit lists every model of the packs it covers: an audited row of such a pack that it no longer lists is a deleted model.
        const seen = new Set(list.map((w) => `${w.pack}#${w.weapon_id}`)), packs = new Set(list.map((w) => w.pack).filter((p) => byName.has(p)))
        for (const r of db.prepare("SELECT id, pack, weaponId FROM AssetWeapon WHERE source = 'audit'").all()) if (packs.has(r.pack) && !seen.has(`${r.pack}#${r.weaponId}`)) { db.prepare('DELETE FROM AssetWeapon WHERE id = ?').run(r.id); res.pruned = (res.pruned ?? 0) + 1 }
        res.closedFindings = closeOrphanFindings(db)
        db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }
    recordHistory(db, [...new Set(list.map((w) => w.pack).filter(Boolean))])
    if (Array.isArray(doc.attach_links)) res.links = linkAttachments(db, doc.attach_links)
    res.reclassified = reclassify(db, { only: [...new Set(list.map((w) => w.pack).filter((p) => byName.has(p)))] })   // a manifest or rule newer than the audit
    res.inherited = inherit(db, upsert)
    res.captured = attachCaptures(db)
    res.judged = syncDirVerdict(db, auditDir) + syncReviews(db)
    res.coverage = coverageTotals(db)
    return res
}

// ---------- read ----------
export function list(db, { pack, game, kind, flag, minScore, maxScore, q, verdict } = {}) {
    ready(db)
    const W = [], A = []
    if (verdict) { W.push('verdict = ?'); A.push(verdict) }
    if (pack) { W.push('pack = ?'); A.push(pack) }
    if (kind) { const ks = [].concat(kind); W.push(`kind IN (${ks.map(() => '?').join(',')})`); A.push(...ks) }   // one kind or a list
    if (game) { W.push("(',' || game || ',') LIKE ?"); A.push(`%,${game},%`) }
    if (flag) { W.push("(' ' || flagCodes || ' ') LIKE ?"); A.push(`% ${flag} %`) }
    if (minScore != null) { W.push('score >= ?'); A.push(minScore) }
    if (maxScore != null) { W.push('score <= ?'); A.push(maxScore) }
    if (q) { W.push('weaponId LIKE ?'); A.push(`%${q}%`) }
    return db.prepare(`SELECT id, pack, game, weaponId, kind, source, tris, texCount, animCount, soundCount, flagCount, flagCodes, score, pass, verdict, auditedAt, ${ratingSql('AssetWeapon')} AS rating FROM AssetWeapon ${W.length ? 'WHERE ' + W.join(' AND ') : ''} ORDER BY score ASC, pack, weaponId`).all(...A)
}
/** `ID` or `pack/asset_id` (or a bare asset id when unique). */
export function show(db, ref) {
    ready(db)
    let row = /^\d+$/.test(ref) ? db.prepare('SELECT * FROM AssetWeapon WHERE id = ?').get(+ref) : null
    if (!row && ref.includes('/')) { const [p, ...r] = ref.split('/'); row = db.prepare('SELECT * FROM AssetWeapon WHERE pack = ? AND weaponId = ?').get(p, r.join('/')) }
    if (!row) { const rows = db.prepare('SELECT * FROM AssetWeapon WHERE weaponId = ?').all(ref); if (rows.length > 1) throw new Error(`"${ref}" is in several sources: ${rows.map((r) => `${r.pack}/${r.weaponId}`).join(', ')}`); row = rows[0] }
    if (!row) throw new Error(`no such asset: ${ref}`)
    const ratings = ratingsOf(db, row.pack, row.weaponId)
    return { ...row, data: JSON.parse(row.data), ratings }
}
export function summary(db, { kind } = {}) {
    ready(db)
    return db.prepare(`SELECT pack, COUNT(*) AS weapons, SUM(pass) AS pass, CAST(AVG(score) AS INTEGER) AS avg_score, SUM(source='audit' OR (kind IN ('level','map') AND auditedAt != '')) AS audited FROM AssetWeapon ${kind ? 'WHERE kind = ?' : ''} GROUP BY pack ORDER BY pack`).all(...(kind ? [kind] : []))
}
export function kindCounts(db) {
    ready(db)
    return db.prepare('SELECT kind, COUNT(*) AS n, SUM(pass) AS pass FROM AssetWeapon GROUP BY kind ORDER BY kind').all()
}
export { setExtraRoots }
