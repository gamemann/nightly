// The ORIGINAL of a converted map: its source BSP with its own textures and models, for the Original tab and the map viewer's
// original / converted / split views. It is a job of its own (scripts/map-originals.sh), apart from the scan:
//   resolve   on the host with the checkouts: which .bsp each map was converted from (makeIndex, resolveOriginal)
//   build     on the host with the game content: gs-map-convert's `bsp.py original`, then one GLB per distinct BSP, <store>/<sha256>.glb,
//             with a record <sha256>.json beside it (buildOriginal)
//   ingest    in the database: `nightly assets originals-ingest` points each map's row at its GLB (ingestOriginals)
//   check     `nightly assets originals [--check]`: the maps with no original and the materials and models an original still misses (originalsCoverage)
// Originals hold other people's textures and models: they are for reference behind the panel's login, never for a repo, a pack or a CDN.
// Nothing here is host-specific: the directories to search are the sources' `mapOriginalRoots` plus what the job passes in.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { mapToGlb } from './map-glb.mjs'

export const PLAN_SCHEMA = 'map-originals/1'
/** Raise when the GLB or the record changes shape: every original is then built again. */
export const RECORD_VERSION = 1
/** Folder of the GLBs and records, under the panel's asset directory. */
export const STORE = 'map-originals'
const SHA = /^[0-9a-f]{64}$/
const LIST_MAX = 200
const CONTENT_DIR = /^(materials|models)$/i

// ---------- resolve ----------
export function sha256File(file) {
    const h = createHash('sha256'), fd = openSync(file, 'r'), buf = Buffer.allocUnsafe(1 << 22)
    try { for (let n; (n = readSync(fd, buf, 0, buf.length, null)) > 0;) h.update(buf.subarray(0, n)) } finally { closeSync(fd) }
    return h.digest('hex')
}
const PAGE = /(?:filedetails\/\?id=|gamebanana\.com\/(?:mods|maps)\/)(\d{4,})/g
const all = (re, text) => [...String(text).matchAll(re)].map((m) => m[1])

/** A map addon's own materials/ and models/, unpacked beside its BSP (in the BSP's folder, or next to its maps/ folder):
 *  { dir, key }, where key changes with the files. null when there are none. */
export function contentBeside(bsp) {
    const here = path.dirname(bsp), dirs = /^maps$/i.test(path.basename(here)) ? [path.dirname(here), here] : [here]
    for (const dir of dirs) {
        const h = createHash('sha256')
        let files = 0
        const visit = (d, rel) => {
            for (const n of readdirSync(d).sort()) {
                let st
                try { st = statSync(path.join(d, n)) } catch { continue }
                if (st.isDirectory()) visit(path.join(d, n), `${rel}/${n}`)
                else if (st.isFile()) { files++; h.update(`${rel}/${n}:${st.size}\n`) }
            }
        }
        try { for (const n of readdirSync(dir).sort()) if (CONTENT_DIR.test(n) && statSync(path.join(dir, n)).isDirectory()) visit(path.join(dir, n), n) } catch { continue }
        if (files) return { dir, key: h.digest('hex').slice(0, 16) }
    }
    return null
}

/** Every .bsp under `roots`, by name and (for folders named after a hash) by sha256, plus the SOURCE.txt notes beside them:
 *  a folder named for its map with lines `source: <file>`, `used by: <pack>:<map>, ...` and the page it came from.
 *  Symlinked folders are followed; a real folder is entered once. `hashes` ({path: [size, mtime, sha]}) saves reading a file twice. */
export function makeIndex(roots, { hashes = {} } = {}) {
    const files = [], byName = new Map(), byDirSha = new Map(), usedBy = new Map(), pages = new Map(), seen = new Set()
    const add = (m, k, v) => { if (!m.has(k)) m.set(k, []); if (!m.get(k).includes(v)) m.get(k).push(v) }
    const visit = (d) => {
        let ents
        try { const st = statSync(d), k = `${st.dev}:${st.ino}`; if (seen.has(k)) return; seen.add(k); ents = readdirSync(d).sort() } catch { return }
        for (const n of ents) {
            if (n === '.git' || n === 'node_modules') continue
            const f = path.join(d, n)
            let st
            try { st = statSync(f) } catch { continue }
            if (st.isDirectory()) { visit(f); continue }
            if (!st.isFile() || !st.size) continue
            if (/\.bsp$/i.test(n)) {
                const e = { file: f, size: st.size, mtime: Math.floor(st.mtimeMs) }, dir = path.basename(d)
                files.push(e); add(byName, n.toLowerCase().slice(0, -4), e)
                if (SHA.test(dir)) byDirSha.set(dir, e)
            } else if (n === 'SOURCE.txt') {
                const text = readFileSync(f, 'utf8'), map = path.basename(d).toLowerCase()
                for (const u of all(/^used by:(.*)$/gm, text)) for (const x of u.split(/[,\s]+/)) if (x.includes(':')) add(usedBy, x, map)
                for (const id of all(/(?:id=|workshop id: |mods\/|maps\/)(\d{4,})/g, text)) add(pages, id, map)
            }
        }
    }
    for (const r of roots) visit(r)
    const shaOf = (e) => {
        const c = hashes[e.file]
        if (c && c[0] === e.size && c[1] === e.mtime) return c[2]
        const sha = sha256File(e.file)
        hashes[e.file] = [e.size, e.mtime, sha]
        return sha
    }
    let hashed = null
    return {
        files, usedBy, pages, shaOf, hashes,
        named: (name) => byName.get(String(name).toLowerCase()) ?? [],
        /** The file with this hash: a folder named for it, then files named like the map, then every file (hashed once). */
        bySha(sha, names = []) {
            if (byDirSha.has(sha)) return byDirSha.get(sha)
            for (const n of names) for (const e of this.named(n)) if (shaOf(e) === sha) return e
            hashed ??= new Map(files.map((e) => [shaOf(e), e]))
            return hashed.get(sha) ?? null
        },
        /** The loose content beside any copy of this file: a bare copy of a BSP and its unpacked addon are often both kept. */
        contentOf(file, sha) {
            const own = files.find((e) => e.file === file), size = own?.size
            for (const e of [own, ...files.filter((x) => x !== own && x.size === size)]) {
                const c = e && contentBeside(e.file)
                if (c && (e === own || shaOf(e) === sha)) return c
            }
            return null
        },
    }
}

const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')) } catch { return null } }
const largest = (l) => l.reduce((a, b) => (b.size > a.size ? b : a))

/** Which BSP a converted map came from: { file, sha, how } or { reason, handmade? }. In order: the hash the manifest (or its coverage report)
 *  records; a SOURCE.txt that names this map; the file its credits say it was converted from; the page the credits link; a file of its name. */
export function resolveOriginal({ pack, id, manifest }, index) {
    const text = readFileSync(manifest, 'utf8'), stem = path.basename(manifest).replace(/\.json$/i, '')
    let j = {}
    try { j = JSON.parse(text) } catch { /* the text rules still apply */ }
    const srcName = [j?.source?.file, j?.source?.bsp, j?.source?.name, j?.source].find((x) => typeof x === 'string') ?? ''
    const srcStem = path.basename(srcName).replace(/\.bsp$/i, '')
    const names = [...new Set([srcStem, stem, id].filter(Boolean))]
    const hit = (e, how) => ({ file: e.file, sha: index.shaOf(e), how })
    const shas = [j?.source?.sha256, j?.source_frame?.sha256, readJson(manifest.replace(/\.json$/i, '.coverage.json'))?.sha256].filter((s) => SHA.test(s ?? ''))
    for (const s of shas) { const e = index.bySha(s, names); if (e) return { file: e.file, sha: s, how: 'sha' } }
    const tries = []
    for (const k of [stem, id]) for (const m of index.usedBy.get(`${pack}:${k}`) ?? []) tries.push([m, 'used-by'])
    const credit = /converted from ([\w.-]+?)(?:\.bsp)?[ ,]/i.exec(text)?.[1]
    if (credit && !/^(source|a|the)$/i.test(credit)) tries.push([credit, 'credits'])
    const linked = [...new Set(all(PAGE, text))]
    for (const p of linked) for (const m of index.pages.get(p) ?? []) tries.push([m, 'page'])
    if (/\.bsp$/i.test(srcName)) tries.push([srcStem, 'name'])
    tries.push([stem, 'name'], [id, 'name'])
    for (const [n, how] of tries) { const l = index.named(n); if (l.length) return hit(largest(l), how) }
    if (/\.vpk$/i.test(srcName)) return { reason: `its source ${path.basename(srcName)} is not a Source 1 BSP` }
    if (shas.length || linked.length || credit || /\.bsp$/i.test(srcName)) return { reason: `its source is known (${/\.bsp$/i.test(srcName) ? path.basename(srcName) : credit || (linked.length ? `page ${linked[0]}` : `sha256 ${shas[0].slice(0, 12)}`)}), but the BSP is in none of the searched directories` }
    return { reason: 'the map names no source BSP (made by hand)', handmade: true }
}

/** The plan for a list of maps ({ pack, id, manifest }): one entry per map, { pack, id, sha, source, how, file, content? } or { pack, id, reason }. */
export function planOriginals(maps, index) {
    const beside = new Map(), contentOf = (r) => { if (!beside.has(r.sha)) beside.set(r.sha, index.contentOf(r.file, r.sha)); const c = beside.get(r.sha); return c ? { content: c } : {} }
    const entries = maps.map((m) => {
        let r
        try { r = resolveOriginal(m, index) } catch (e) { r = { reason: `manifest unreadable: ${e.message}` } }
        return r.file ? { pack: m.pack, id: m.id, sha: r.sha, source: path.basename(r.file), how: r.how, file: r.file, ...contentOf(r) } : { pack: m.pack, id: m.id, ...r }
    })
    return { schema: PLAN_SCHEMA, entries }
}

// ---------- build ----------
/** The module a Python traceback says is missing, or ''. */
export const missingModule = (stderr) => /No module named ['"]?([\w.]+)/.exec(String(stderr ?? ''))?.[1] ?? ''
const depError = (cmd, mod) => `converter needs the Python module '${mod}', which ${cmd} cannot import: install it (${cmd} -m pip install ${mod.split('.')[0]})`

/** What decides whether a stored original is current: the converter's own output format, and the game content it can draw from. */
export function contentKey(dirs) {
    const h = createHash('sha256')
    const visit = (d, rel, depth) => {
        let l
        try { l = readdirSync(d).sort() } catch { return }
        for (const n of l) {
            let st
            try { st = statSync(path.join(d, n)) } catch { continue }
            if (st.isDirectory()) { if (depth < 3) visit(path.join(d, n), `${rel}/${n}`, depth + 1) } else if (/\.vpk$/i.test(n)) h.update(`${rel}/${n}:${st.size}\n`)
        }
    }
    for (const d of dirs.filter(Boolean)) visit(d, '', 0)
    return h.digest('hex').slice(0, 16)
}
export function converterFormat(bspPy) {
    try { return Number(/^FORMAT\s*=\s*(\d+)/m.exec(readFileSync(path.join(path.dirname(bspPy), 'gsbsp', 'original.py'), 'utf8'))?.[1] ?? 0) } catch { return 0 }
}
const isGap = (r) => !!r.error || !!r.noTextureCount || !!r.missingModelCount
/** Is a stored record good as it is? New game content only matters to an original that missed something; a failure is always tried again (it may have been an unreadable file or a full disk). */
export function isCurrent(rec, { format, content }) {
    return !!rec && rec.version === RECORD_VERSION && rec.format === format && !rec.error && (rec.content === content || !isGap(rec))
}

const cap = (o) => Object.entries(o ?? {}).slice(0, LIST_MAX).map(([k, v]) => `${k}: ${v}`)
/** Convert one BSP into <store>/<sha>.glb and <sha>.json. The record is always written ({ error } on failure), so a coverage check can say why.
 *  opts: { bspPy, python, basegame, contentDirs, workDir, cacheDir, texMax, texFormat, texBudgetMb, memKb, timeoutSec, keep, run } */
export function buildOriginal(sha, bsp, store, opts = {}) {
    const { bspPy, python = 'python3', basegame = '', contentDirs = [], workDir, cacheDir, memKb = 0, timeoutSec = 1800, run = execFileSync } = opts
    const base = { version: RECORD_VERSION, format: converterFormat(bspPy), content: opts.content ?? contentKey([basegame, ...contentDirs]), sha }
    mkdirSync(store, { recursive: true })
    const write = (name, data) => { const f = path.join(store, name); writeFileSync(f + '.part', data); renameSync(f + '.part', f) }
    const done = (rec) => { const r = { ...base, ...rec, builtAt: new Date().toISOString() }; write(`${sha}.json`, JSON.stringify(r)); return r }
    const dir = path.join(workDir, sha), prefix = path.join(dir, 'map')
    rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true })
    try {
        let argv = [python, '-P', bspPy, 'original', bsp, '--out', prefix, '--cache', cacheDir]
        if (basegame) argv.push('--basegame', basegame)
        for (const c of contentDirs) argv.push('--content', c)
        if (memKb) argv = ['bash', '-c', 'ulimit -v "$0" && exec "$@"', String(memKb), ...argv]
        try { run(argv[0], argv.slice(1), { stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutSec * 1000, maxBuffer: 1 << 26 }) }
        catch (e) {
            const mod = missingModule(e.stderr)
            return done({ error: mod ? depError(python, mod) : `converter failed: ${String(e.stderr || e.message).trim().split('\n').at(-1)}` })
        }
        const j = readJson(prefix + '.json')
        if (!j) return done({ error: 'converter wrote no manifest' })
        const r = mapToGlb(prefix + '.json', { sourceRoot: dir, original: true, cacheDir: path.join(cacheDir, 'webp'), texMax: opts.texMax, texFormat: opts.texFormat, texBudgetMb: opts.texBudgetMb })
        if (!r?.glb) return done({ error: r?.findings?.[0]?.msg ?? 'the original has no geometry' })
        const o = j.original ?? {}, noTexture = Object.entries(o.missing_textures ?? {}), models = Object.entries(o.missing_models ?? {})
        write(`${sha}.glb`, r.glb)
        return done({
            game: o.game, tris: r.stats.tris, surfaces: r.stats.surfaces, bounds: r.stats.bounds, bytes: r.glb.length, textureMb: r.stats.textureMb, textureMax: r.stats.textureMax,
            materials: (o.materials ?? 0) - Object.keys(o.no_texture ?? {}).length, textured: o.textured ?? 0, noTexture: cap(o.missing_textures), noTextureCount: noTexture.length,
            models: o.models, placements: o.placements, placementsDrawn: r.stats.propsPlaced, missingModels: cap(o.missing_models), missingModelCount: models.length,
            missingModelTextures: Object.keys(o.missing_model_textures ?? {}).length,
        })
    } finally { if (!opts.keep) rmSync(dir, { recursive: true, force: true }) }
}

// ---------- ingest and check ----------
/** Point the map rows of a plan at their originals. Records are read from <auditDir>/map-originals; only `map.original` and the file reference
 *  of rows that exist change. A map without an original keeps why, as `error`. */
export function ingestOriginals(db, doc, { auditDir }) {
    if (doc?.schema !== PLAN_SCHEMA || !Array.isArray(doc.entries)) throw new Error(`not an originals plan: expected {"schema": "${PLAN_SCHEMA}", "entries": [...]}`)
    const res = { updated: 0, withOriginal: 0, without: 0, notBuilt: 0, noRow: 0 }, store = path.join(auditDir, STORE)
    const get = db.prepare("SELECT id, data FROM AssetWeapon WHERE pack = ? AND weaponId = ? AND json_extract(data, '$.map') IS NOT NULL")
    const put = db.prepare('UPDATE AssetWeapon SET data = ?, updatedAt = ? WHERE id = ?')
    db.exec('BEGIN')
    try {
        for (const e of doc.entries) {
            const row = get.get(e.pack, e.id)
            if (!row) { res.noRow++; continue }
            const data = JSON.parse(row.data)
            let original, file = ''
            if (!e.sha) { original = { error: e.reason || 'no source BSP', none: e.handmade ? 'handmade' : 'missing' }; res.without++ }
            else {
                if (!SHA.test(e.sha)) throw new Error(`${e.pack}/${e.id}: bad sha256`)
                const rec = readJson(path.join(store, `${e.sha}.json`)), glb = path.join(store, `${e.sha}.glb`)
                const { version, format, content, ...show } = rec ?? { error: 'the original is not built yet', none: 'unbuilt' }
                original = { ...show, sha: e.sha, source: e.source, how: e.how }
                if (!rec) res.notBuilt++
                else if (!original.error && !existsSync(glb)) { original.error = 'the original file is missing from the store'; res.notBuilt++ }
                if (original.error) res.without++
                else { file = glb; res.withOriginal++ }
            }
            data.map.original = original
            data._files ??= {}
            if (file) data._files.original = file; else delete data._files.original
            const text = JSON.stringify(data)
            if (text !== row.data) { put.run(text, new Date().toISOString(), row.id); res.updated++ }
        }
        db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }
    return res
}

/** Per pack: maps, how many show an original, how many of those are complete, and one flag per gap a person can close. Maps made by hand have
 *  no original to find: they are counted, never flagged. An original without a `sha` predates this job (borrowed textures) and counts as a gap. */
export function originalsCoverage(db, { only } = {}) {
    const packs = {}, flags = [], maps = []
    for (const r of db.prepare("SELECT pack, weaponId, json_extract(data, '$.map.original') o, json_extract(data, '$.model.glb') rel FROM AssetWeapon WHERE json_extract(data, '$.map') IS NOT NULL ORDER BY pack, weaponId").all()) {
        if (only?.length && !only.includes(r.pack)) continue
        maps.push({ pack: r.pack, id: r.weaponId, rel: r.rel ?? '' })
        const p = (packs[r.pack] ??= { maps: 0, original: 0, complete: 0, handmade: 0, missing: 0 }), o = r.o ? JSON.parse(r.o) : null
        const flag = (code, msg) => flags.push({ code, pack: r.pack, id: r.weaponId, msg })
        p.maps++
        if (o?.none === 'handmade') { p.handmade++; continue }
        if (!o?.sha || o.error) { p.missing++; flag(o?.none === 'missing' ? 'original-no-bsp' : o?.error && !o.none ? 'original-failed' : 'original-not-built', o?.error ?? (o ? 'an old export without its own textures: run the originals job' : 'no original yet: run the originals job')); continue }
        p.original++
        if (!isGap(o)) { p.complete++; continue }
        const miss = [o.noTextureCount ? `${o.noTextureCount} material(s): ${(o.noTexture ?? []).slice(0, 4).join('; ')}` : '', o.missingModelCount ? `${o.missingModelCount} model(s): ${(o.missingModels ?? []).slice(0, 4).join('; ')}` : '']
        flag('original-incomplete', `misses ${miss.filter(Boolean).join(' and ')}`)
    }
    return { packs, flags, maps }
}
export function coverageText({ packs, flags }) {
    const rows = Object.entries(packs).map(([k, p]) => `${k.padEnd(24)} ${String(p.maps).padStart(4)} maps  ${String(p.original).padStart(4)} with original (${p.complete} complete)  ${p.missing} missing  ${p.handmade} made by hand`)
    return [...rows, ...flags.map((f) => `FLAG ${f.code}: ${f.pack}/${f.id} ${f.msg}`)].join('\n') || '(no maps)'
}
