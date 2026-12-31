// Maps > Mappings. What each converted map used (MapMappingUse, from the converter's <map>.mappings.json reports)
// and the mappings added in the panel (map_mapping, read by the converter with --mappings-db).
// No node:sqlite import: callers pass the handle, so the panel can import the row checks.
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { packGlb } from './map-glb-slice.mjs'

export const REPORT_FORMAT = 'gs-bsp-mappings'
export const USE_KINDS = ['texture', 'material', 'model', 'sound', 'sky', 'entity']
/** The same kinds, scopes and licences as the converter's gsbsp/mappings_db.py. */
export const EDIT_KINDS = ['texture', 'free', 'model', 'sound', 'class', 'material', 'role']
export const SCOPES = ['global', 'game', 'map']
/** What a class row's replacement may be: the converter's gsbsp/_classes.py TREATMENTS. */
export const TREATMENTS = ['world', 'drawn', 'mover', 'volume', 'point', 'data', 'dropped']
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
    if (r.kind === 'class' && !TREATMENTS.includes(r.replacement)) return `the replacement of a class is one of ${TREATMENTS.join(', ')}`
    if ((r.kind === 'model' || r.kind === 'sound') && r.matching === 'pattern') { try { new RegExp(r.original) } catch (e) { return `bad pattern: ${e.message}` } }
    if (CREDITED.includes(r.kind) && (r.kind === 'free' || r.replacement) && !LICENCES.includes(r.licence)) return `licence must be one of ${LICENCES.join(', ')}`
    return null
}

const bare = (name) => name.toLowerCase().replace(/\\/g, '/').replace(/^models\//, '')
/** True when a map_mapping row is used for this original name (the converter's matching: globs for textures, regexes for models and sounds). */
export function rowApplies(row, name) {
    if (row.original === name) return true
    if (row.kind === 'class') return row.original.endsWith('*') && name.startsWith(row.original.slice(0, -1))
    if (row.matching !== 'pattern') return (row.kind === 'model' || row.kind === 'sound') && bare(row.original) === bare(name)
    try {
        if (row.kind === 'texture') return new RegExp(`^${row.original.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.').replace(/\[!/g, '[^')}$`, 'i').test(name)
        if (row.kind === 'model') return new RegExp(row.original.replace(/^\^models(\/|\\\/)/, '^')).test(bare(name))
        if (row.kind === 'sound') return new RegExp(row.original).test(name.toLowerCase().replace(/\\/g, '/'))
    } catch { /* a pattern only Python reads */ }
    return false
}

/** The `data` column of a saved row: what the row already had, with the tint, class or material fields of the form on top. Throws on a bad tint. */
export function rowData(kind, before, { tint = '', replacement = '' } = {}) {
    let data = {}
    try { data = JSON.parse(before || '{}') ?? {} } catch { /* start again */ }
    if (typeof data !== 'object' || Array.isArray(data)) data = {}
    if (kind === 'texture') {
        delete data.tint
        const t = tint.trim(), n = t.split(',').map((x) => Number(x))
        if (/^#?[0-9a-f]{6}$/i.test(t)) data.tint = `#${t.replace('#', '').toLowerCase()}`
        else if (/^[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+$/.test(t) && n.every((x) => x >= 0 && x <= 1)) data.tint = n.join(',')
        else if (t) throw new Error('tint must be #rrggbb or three numbers from 0 to 1')
    }
    if (kind === 'material' && replacement) data.kind = replacement
    return JSON.stringify(data)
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
const isDir = (d) => existsSync(d) && statSync(d).isDirectory()
const reportsIn = (dir) => (isDir(dir) ? readdirSync(dir).filter((f) => f.endsWith(REPORT_END)) : [])
const BUNDLE = 'bundle.json'
/** Folders of a bundle that hold files, not reports. */
const FILE_DIRS = ['sounds', 'models']

/** Regular files under `dir` as paths relative to it (links are left out). */
function filesUnder(dir) {
    if (!isDir(dir)) return []
    return readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name)))
}
const contents = (dir) => ({
    packs: Object.fromEntries(readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !FILE_DIRS.includes(e.name)).map((e) => [e.name, reportsIn(path.join(dir, e.name)).length]).filter(([, n]) => n)),
    originalSounds: filesUnder(path.join(dir, 'sounds', 'original')).length,
    replacementSounds: filesUnder(path.join(dir, 'sounds', 'replacement')).length,
    models: filesUnder(path.join(dir, 'models')).length,
})

/** Why `dir` cannot be ingested, or null: no reports, or a copy that lost files against its bundle.json. */
export function checkBundle(dir) {
    if (!isDir(dir)) return `no such folder: ${dir}`
    const have = contents(dir)
    if (!Object.keys(have.packs).length) return `no <pack>/*${REPORT_END} in ${dir}: make it with "map-mappings reports <maps repo...> --out DIR"`
    const file = path.join(dir, BUNDLE)
    if (!existsSync(file)) return null
    const want = JSON.parse(readFileSync(file, 'utf8'))
    const short = []
    for (const [p, n] of Object.entries(want.packs ?? {})) if ((have.packs[p] ?? 0) !== n) short.push(`${p} ${have.packs[p] ?? 0} of ${n} reports`)
    for (const k of ['originalSounds', 'replacementSounds', 'models']) if (have[k] !== (want[k] ?? 0)) short.push(`${k} ${have[k]} of ${want[k] ?? 0}`)
    return short.length ? `${dir} is not a complete copy (${short.join('; ')}): copy it again` : null
}

/** Ingests `<dir>/<pack>/<game>.<map>.mappings.json`; returns totals. Maps a whole pack (one bundle.json lists) no longer has are dropped. */
export function ingestDir(db, dir, { log = () => {} } = {}) {
    const out = { maps: 0, rows: 0, failed: 0, dropped: 0 }
    const whole = existsSync(path.join(dir, BUNDLE)) ? JSON.parse(readFileSync(path.join(dir, BUNDLE), 'utf8')).packs ?? {} : {}
    for (const p of readdirSync(dir, { withFileTypes: true })) {
        if (!p.isDirectory() || FILE_DIRS.includes(p.name)) continue
        const seen = new Set()
        for (const f of reportsIn(path.join(dir, p.name))) {
            try {
                const report = JSON.parse(readFileSync(path.join(dir, p.name, f), 'utf8'))
                out.rows += ingestReport(db, report, { pack: p.name, mapId: report.map })
                out.maps++
                seen.add(report.map)
            } catch (e) { out.failed++; log(`${p.name}/${f}: ${e.message}`) }
        }
        if (!seen.size || seen.size !== whole[p.name]) continue
        for (const { mapId } of db.prepare('SELECT DISTINCT mapId FROM MapMappingUse WHERE pack = ?').all(p.name)) {
            if (seen.has(mapId)) continue
            db.prepare('DELETE FROM MapMappingUse WHERE pack = ? AND mapId = ?').run(p.name, mapId)
            out.dropped++
        }
    }
    return out
}

/** Converted manifests (those with a coverage report beside them) under one maps repo, one per map: the copy nearest the
 *  root, since old build output (`maps/<id>/worlds/<id>/`) repeats the map the repo ships in `worlds/<id>/`. */
export function manifestsUnder(root, depth = 4) {
    const found = new Map()
    const walk = (d, level) => {
        for (const e of readdirSync(d, { withFileTypes: true })) {
            if (e.isDirectory()) { if (level < depth && !e.name.startsWith('.')) walk(path.join(d, e.name), level + 1) }
            else if (e.name.endsWith('.coverage.json')) {
                const id = e.name.slice(0, -'.coverage.json'.length), file = path.join(d, `${id}.json`)
                if (existsSync(file) && !(found.get(id)?.level <= level)) found.set(id, { level, file })
            }
        }
    }
    walk(root, 0)
    return [...found.values()].map((x) => x.file).sort()
}

const bsp = (converter, args, what) => {
    const r = spawnSync('python3', ['-P', path.join(converter, 'bsp.py'), ...args], { encoding: 'utf8', timeout: 1_800_000, maxBuffer: 64 * 1024 * 1024 })
    if (r.status !== 0) throw new Error(`bsp.py ${what} failed: ${(r.stderr || r.error?.message || '').slice(-600)}`)
    return r.stdout
}

/** Has the converter write the reports of already converted maps into `<out>/<pack>/` (in place of older ones). Returns the reports written. */
export function writeReports(roots, outDir, { converter, log = () => {} }) {
    let maps = 0
    const real = new Set()
    for (const root of roots) {
        if (!isDir(root)) throw new Error(`no such folder: ${root}`)
        real.add(realpathSync(root))   // a renamed repo's old name is a link to the new one
    }
    for (const root of real) {
        const manifests = manifestsUnder(root)
        const dir = path.join(outDir, path.basename(root))
        for (const f of reportsIn(dir)) rmSync(path.join(dir, f))
        for (let i = 0; i < manifests.length; i += 100) {
            mkdirSync(dir, { recursive: true })
            bsp(converter, ['mappings', ...manifests.slice(i, i + 100), '--out-dir', dir], `mappings in ${root}`)
        }
        const n = reportsIn(dir).length
        if (n !== manifests.length) log(`${path.basename(root)}: ${manifests.length} converted maps but ${n} reports`)
        maps += n
        log(`${path.basename(root)}: ${n} maps`)
    }
    return maps
}

export const SOUND_EXT = ['.ogg', '.wav', '.mp3']
const inside = (name) => {
    const n = path.posix.normalize(String(name).replace(/\\/g, '/')).replace(/^\/+/, '')
    return n && n !== '.' && n !== '..' && !n.startsWith('../') && !n.includes('\0') ? n : null
}
const safeRel = (name) => inside(String(name).toLowerCase())

/** Where a stand-in's model is kept under `models/`: library models by their library file, the converter's own ones by name. Always a GLB. */
export function modelRel(replacement, file) {
    return file ? inside(`${file.replace(/\.(glb|gltf)$/i, '')}.glb`) : replacement ? inside(`stand-in/${replacement}.glb`) : null
}

const entriesOf = (outDir, kind) => {
    const all = new Map()
    for (const p of Object.keys(contents(outDir).packs)) {
        for (const f of reportsIn(path.join(outDir, p))) {
            for (const e of JSON.parse(readFileSync(path.join(outDir, p, f), 'utf8')).entries ?? []) if (e.kind === kind && e.replacement) all.set(`${e.replacement}\n${e.file ?? ''}`, e)
        }
    }
    return [...all.values()]
}
const newer = (from, to) => !existsSync(to) || statSync(from).mtimeMs > statSync(to).mtimeMs

/** Adds the files the panel plays and shows beside the reports: `sounds/original` (from the game files, by the converter),
 *  `sounds/replacement` and `models` (the stand-ins), and bundle.json with the counts `ingest` checks. */
export function bundleFiles(roots, outDir, { converter, originalRoots = [], basegame = '', standIns = [], log = () => {} }) {
    const real = [...new Set(roots.map((r) => realpathSync(r)))]
    const addons = [...new Set(real.map((r) => path.dirname(r)))]
    const dirs = [...standIns, ...addons.flatMap((d) => ['gs-map/addons/gs_map/sounds', 'gs-map/addons/gs_map/props', 'gs-audio/addons/gs_audio/stock/ambience'].map((x) => path.join(d, x)))].filter(isDir)
    const libraries = real.flatMap((r) => ['.stores/model-library', 'model-library'].map((x) => path.join(r, x))).filter(isDir)
    const first = (where, names) => where.flatMap((d) => names.map((n) => path.join(d, n))).find((f) => existsSync(f))
    const missing = { originalSounds: [], replacementSounds: [], models: [] }

    if (originalRoots.length || basegame) {
        const r = JSON.parse(bsp(converter, ['mapsounds', outDir, '--out', path.join(outDir, 'sounds', 'original'), ...originalRoots.flatMap((d) => ['--root', d]), ...(basegame ? ['--basegame', basegame] : []), '--json'], 'mapsounds'))
        missing.originalSounds = r.missing
        log(`original sounds: ${r.found} found, ${r.missing.length} missing`)
    } else log('original sounds: skipped (give --original-roots and --basegame, or set MAP_ORIGINAL_ROOTS and MAP_GAME_CONTENT)')

    for (const { replacement } of entriesOf(outDir, 'sound')) {
        const rel = safeRel(replacement), from = rel && first(dirs, SOUND_EXT.map((x) => rel + x))
        if (!from) { missing.replacementSounds.push(replacement); continue }
        const to = path.join(outDir, 'sounds', 'replacement', rel + path.extname(from))
        mkdirSync(path.dirname(to), { recursive: true })
        if (newer(from, to)) copyFileSync(from, to)
    }
    for (const { replacement, file } of entriesOf(outDir, 'model')) {
        const rel = modelRel(replacement, file), src = file ? inside(file) : inside(`${replacement}.glb`)
        const from = rel && src && first(file ? libraries : dirs, [src])
        if (!from) { missing.models.push(file ? `${replacement} (${file})` : replacement); continue }
        const to = path.join(outDir, 'models', rel)
        if (!newer(from, to)) continue
        mkdirSync(path.dirname(to), { recursive: true })
        try { writeFileSync(to, packGlb(from)) } catch (e) { missing.models.push(`${replacement} (${e.message})`) }
    }
    const have = contents(outDir)
    writeFileSync(path.join(outDir, BUNDLE), JSON.stringify({ format: 'nightly-map-mappings', ...have, missing }, null, 1))
    log(`stand-ins: ${have.replacementSounds} sounds (${missing.replacementSounds.length} missing), ${have.models} models (${missing.models.length} without a model file)`)
    return { ...have, missing }
}

const filesDir = (dataDir, ...x) => path.join(dataDir, 'map-mappings', ...x)
const indexes = new Map()
/** The converter's index of original sounds: the name in the map (a file or a soundscript entry) to the file under sound/. */
function soundIndex(dataDir) {
    const file = filesDir(dataDir, 'sounds', 'original', 'index.json')
    if (!existsSync(file)) return {}
    const at = statSync(file).mtimeMs, hit = indexes.get(file)
    if (hit?.at === at) return hit.map
    let map = {}
    try { map = JSON.parse(readFileSync(file, 'utf8')) } catch { /* copied half way: names still find files */ }
    indexes.set(file, { at, map })
    return map
}

/** A copied sound for the players: side `original` (a name as the map has it) or `replacement` (a stand-in's name). */
export function soundFile(dataDir, side, name) {
    if (!['original', 'replacement'].includes(side)) return null
    const index = side === 'original' ? soundIndex(dataDir) : {}
    const key = [name, String(name).toLowerCase()].find((k) => Object.hasOwn(index, k))
    const rel = safeRel(key === undefined ? name : index[key])
    if (!rel) return null
    const base = filesDir(dataDir, 'sounds', side, rel)
    for (const f of [base, ...SOUND_EXT.map((x) => base + x)]) if (SOUND_EXT.includes(path.extname(f)) && existsSync(f) && statSync(f).isFile()) return f
    return null
}

/** The copied model of a stand-in, or null. */
export function modelFile(dataDir, replacement, file) {
    const rel = modelRel(replacement, file)
    const f = rel && filesDir(dataDir, 'models', rel)
    return f && existsSync(f) && statSync(f).isFile() ? f : null
}

/** Copies a bundle's sounds and models into the panel's data folder (private: served only when signed in), and empties the preview cache. */
export function copyFiles(dataDir, dir) {
    const out = { sounds: 0, models: 0 }
    for (const [key, sub, ok] of [['sounds', 'sounds/original', SOUND_EXT], ['sounds', 'sounds/replacement', SOUND_EXT], ['models', 'models', ['.glb']]]) {
        for (const f of filesUnder(path.join(dir, sub))) {
            if (!ok.includes(path.extname(f)) && f !== 'index.json') continue
            const from = path.join(dir, sub, f), to = filesDir(dataDir, sub, f)
            if (existsSync(to) && statSync(to).size === statSync(from).size && !newer(from, to)) continue
            mkdirSync(path.dirname(to), { recursive: true })
            copyFileSync(from, to)
            if (f !== 'index.json') out[key]++
        }
    }
    rmSync(filesDir(dataDir, 'cache'), { recursive: true, force: true })
    return out
}

/** Rows whose sound or stand-in model the panel has no file for. */
export function missingFiles(db, dataDir) {
    const rows = db.prepare("SELECT DISTINCT kind, original, replacement, json_extract(data, '$.file') file FROM MapMappingUse WHERE kind IN ('sound', 'model')").all()
    const set = { originalSounds: new Set(), replacementSounds: new Set(), models: new Set() }
    for (const r of rows) {
        if (r.kind === 'sound' && !soundFile(dataDir, 'original', r.original)) set.originalSounds.add(r.original)
        if (r.kind === 'sound' && r.replacement && !soundFile(dataDir, 'replacement', r.replacement)) set.replacementSounds.add(r.replacement)
        if (r.kind === 'model' && r.replacement && !modelFile(dataDir, r.replacement, r.file)) set.models.add(r.replacement)
    }
    return { originalSounds: set.originalSounds.size, replacementSounds: set.replacementSounds.size, models: set.models.size }
}
