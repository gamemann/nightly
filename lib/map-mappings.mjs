// Maps > Mappings. What each converted map used (MapMappingUse, from the converter's <map>.mappings.json reports)
// and the mappings added in the panel (map_mapping, read by the converter with --mappings-db).
// No node:sqlite import: callers pass the handle, so the panel can import the row checks.
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'

export const REPORT_FORMAT = 'gs-bsp-mappings'
export const USE_KINDS = ['texture', 'material', 'model', 'sound', 'sky', 'entity']
/** The same kinds, scopes and licences as the converter's gsbsp/mappings_db.py. */
export const EDIT_KINDS = ['texture', 'free', 'model', 'sound', 'class', 'material', 'role']
export const SCOPES = ['global', 'game', 'map']
export const LICENCES = ['CC0-1.0', 'MIT', 'Public Domain', 'CC-BY-4.0']
/** The editable kind for a used kind (null: the converter takes no row for it). */
export const EDIT_KIND_OF = { texture: 'texture', model: 'model', sound: 'sound', material: 'material', entity: 'class', sky: null }
const CREDITED = ['free', 'model', 'sound']

/** Why the converter would refuse this map_mapping row, or null. */
export function checkRow(r) {
    if (!EDIT_KINDS.includes(r.kind)) return `kind must be one of ${EDIT_KINDS.join(', ')}`
    if (!SCOPES.includes(r.scope)) return `scope must be one of ${SCOPES.join(', ')}`
    if (r.scope !== 'global' && !r.game) return `a ${r.scope} row names its game`
    if (r.scope === 'map' && !r.map) return 'a map row names its map'
    if (!r.original) return 'no original'
    if (r.kind === 'texture' && !r.replacement) return 'no replacement'
    if ((r.kind === 'model' || r.kind === 'sound') && r.matching === 'pattern') { try { new RegExp(r.original) } catch (e) { return `bad pattern: ${e.message}` } }
    if (CREDITED.includes(r.kind) && (r.kind === 'free' || r.replacement) && !LICENCES.includes(r.licence)) return `licence must be one of ${LICENCES.join(', ')}`
    return null
}

/** Replaces one map's rows with the report's entries. Returns how many rows the map now has. */
export function ingestReport(db, report, { pack, mapId }) {
    if (report?.format !== REPORT_FORMAT || !Array.isArray(report.entries)) throw new Error('not a mapping report')
    if (!pack || !mapId) throw new Error('a report needs its pack and map')
    const at = new Date().toISOString()
    const ins = db.prepare(`INSERT INTO MapMappingUse (pack, mapId, kind, original, replacement, rule, source, url, author, licence, unmapped, count, data, reportedAt)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(pack, mapId, kind, original, replacement) DO UPDATE SET count = count + excluded.count`)
    const s = (v) => String(v ?? '')
    db.exec('BEGIN')
    try {
        db.prepare('DELETE FROM MapMappingUse WHERE pack = ? AND mapId = ?').run(pack, mapId)
        for (const e of report.entries) {
            const extra = {}
            for (const k of ['file', 'treatment']) if (e[k]) extra[k] = e[k]
            ins.run(pack, mapId, s(e.kind), s(e.original), s(e.replacement), s(e.rule), s(e.source), s(e.url), s(e.author), s(e.licence), e.unmapped ? 1 : 0, Number(e.count) || 0, JSON.stringify(extra), at)
        }
        db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }
    return db.prepare('SELECT COUNT(*) c FROM MapMappingUse WHERE pack = ? AND mapId = ?').get(pack, mapId).c
}

const REPORT_END = '.mappings.json'
/** Ingests `<dir>/<pack>/<game>.<map>.mappings.json`; returns totals. */
export function ingestDir(db, dir, { log = () => {} } = {}) {
    const out = { maps: 0, rows: 0, failed: 0 }
    for (const p of readdirSync(dir, { withFileTypes: true })) {
        if (!p.isDirectory()) continue
        for (const f of readdirSync(path.join(dir, p.name))) {
            if (!f.endsWith(REPORT_END)) continue
            try {
                const report = JSON.parse(readFileSync(path.join(dir, p.name, f), 'utf8'))
                out.rows += ingestReport(db, report, { pack: p.name, mapId: report.map })
                out.maps++
            } catch (e) { out.failed++; log(`${p.name}/${f}: ${e.message}`) }
        }
    }
    return out
}

/** Converted manifests (those with a coverage report beside them) under one maps repo. */
export function manifestsUnder(root, depth = 4) {
    const out = []
    const walk = (d, left) => {
        for (const e of readdirSync(d, { withFileTypes: true })) {
            if (e.isDirectory()) { if (left && !e.name.startsWith('.')) walk(path.join(d, e.name), left - 1) }
            else if (e.name.endsWith('.coverage.json')) {
                const m = path.join(d, `${e.name.slice(0, -'.coverage.json'.length)}.json`)
                if (existsSync(m)) out.push(m)
            }
        }
    }
    walk(root, depth)
    return out.sort()
}

/** Has the converter write the reports of already converted maps into `<out>/<pack>/`. */
export function writeReports(roots, outDir, { converter, log = () => {} }) {
    let maps = 0
    const real = new Set()
    for (const root of roots) {
        if (existsSync(root)) real.add(realpathSync(root))   // a renamed repo's old name is a link to the new one
        else log(`no such folder: ${root}`)
    }
    for (const root of real) {
        const manifests = manifestsUnder(root)
        const dir = path.join(outDir, path.basename(root))
        for (let i = 0; i < manifests.length; i += 100) {
            mkdirSync(dir, { recursive: true })
            const r = spawnSync('python3', ['-P', path.join(converter, 'bsp.py'), 'mappings', ...manifests.slice(i, i + 100), '--out-dir', dir], { encoding: 'utf8', timeout: 600_000, maxBuffer: 32 * 1024 * 1024 })
            if (r.status !== 0) throw new Error(`bsp.py mappings failed in ${root}: ${(r.stderr || r.error?.message || '').slice(-600)}`)
        }
        maps += manifests.length
        log(`${path.basename(root)}: ${manifests.length} maps`)
    }
    return maps
}

export const SOUND_EXT = ['.ogg', '.wav', '.mp3']
const safeRel = (name) => {
    const n = path.posix.normalize(String(name).toLowerCase().replace(/\\/g, '/')).replace(/^\/+/, '')
    return n && !n.startsWith('..') ? n : null
}

/** A copied sound for the players: side `original` (a path under sound/) or `replacement` (a stand-in's name). */
export function soundFile(dataDir, side, name) {
    const rel = safeRel(name)
    if (!rel || !['original', 'replacement'].includes(side)) return null
    const base = path.join(dataDir, 'map-mappings', 'sounds', side, rel)
    for (const f of [base, ...SOUND_EXT.map((x) => base + x)]) if (SOUND_EXT.includes(path.extname(f)) && existsSync(f) && statSync(f).isFile()) return f
    return null
}

/** Copies the sounds the ingested maps name into the panel's data folder (private: served only when signed in). */
export function copySounds(db, dataDir, { original = [], replacement = [] }) {
    const out = { original: 0, replacement: 0, missing: 0 }
    const rows = db.prepare("SELECT DISTINCT original, replacement FROM MapMappingUse WHERE kind = 'sound'").all()
    const copy = (side, dirs, name) => {
        const rel = safeRel(name)
        if (!rel || !dirs.length || soundFile(dataDir, side, rel)) return
        const names = SOUND_EXT.includes(path.extname(rel)) ? [rel] : SOUND_EXT.map((x) => rel + x)
        const hit = dirs.flatMap((d) => names.map((n) => [path.join(d, n), n])).find(([f]) => existsSync(f))
        if (!hit) { out.missing++; return }
        const to = path.join(dataDir, 'map-mappings', 'sounds', side, hit[1])
        mkdirSync(path.dirname(to), { recursive: true })
        copyFileSync(hit[0], to)
        out[side]++
    }
    for (const r of rows) { copy('original', original, r.original); if (r.replacement) copy('replacement', replacement, r.replacement) }
    return out
}
