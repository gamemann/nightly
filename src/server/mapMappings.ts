// Maps > Mappings: what the converted maps used (MapMappingUse), the rows added in the panel (map_mapping) and the preview files.
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { resolveFile, setExtraRoots } from '../../lib/assets-files.mjs'
import { mimeOf } from '../../lib/glb.mjs'
import { materialImage, packGlb, propMatch, sliceProp } from '../../lib/map-glb-slice.mjs'
import { EDIT_KIND_OF, modelFile, rowApplies } from '../../lib/map-mappings.mjs'
import { db } from './db'

export const PAGE = 50
export type Filter = { kind?: string; game?: string; map?: string; state?: string; q?: string }
export type Group = { kind: string; original: string; replacement: string; rule: string; source: string; url: string; author: string; licence: string; unmapped: number; maps: number; uses: number }
export type Key = { kind: string; original: string; replacement: string }

export const dataDir = () => path.dirname(process.env.NIGHTLY_DB || path.join(/*turbopackIgnore: true*/ process.cwd(), 'data', 'nightly.db'))

function where(f: Filter) {
    const sql: string[] = [], args: string[] = []
    for (const [col, v] of [['kind', f.kind], ['pack', f.game], ['mapId', f.map]] as const) if (v) { sql.push(`${col} = ?`); args.push(v) }
    if (f.state === 'unmapped') sql.push('unmapped = 1')
    if (f.state === 'mapped') sql.push('unmapped = 0')
    // instr, not LIKE: `_` and `%` are ordinary characters in texture names
    if (f.q) { sql.push('(instr(lower(original), lower(?)) OR instr(lower(replacement), lower(?)))'); args.push(f.q, f.q) }
    return { sql: sql.length ? `WHERE ${sql.join(' AND ')}` : '', args }
}

// a map has one row per mapping, so the rows of a group are its maps
const GROUP = `SELECT kind, original, replacement, MAX(rule) rule, MAX(source) source, MAX(url) url, MAX(author) author, MAX(licence) licence,
        MAX(unmapped) unmapped, COUNT(*) maps, SUM(count) uses FROM MapMappingUse`
const asGroup = (r: Group): Group => ({ ...r, unmapped: Number(r.unmapped), maps: Number(r.maps), uses: Number(r.uses) })

/** A page number from the address bar: a whole number from 1. */
export const pageNo = (v: string) => Math.min(1_000_000, Math.max(1, Math.trunc(Number(v)) || 1))

export async function groups(f: Filter, page: number): Promise<{ rows: Group[]; total: number }> {
    const w = where(f)
    const rows = await db.$queryRawUnsafe<Group[]>(`${GROUP} ${w.sql} GROUP BY kind, original, replacement ORDER BY maps DESC, uses DESC, original LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`, ...w.args)
    const [{ c }] = await db.$queryRawUnsafe<{ c: bigint }[]>(`SELECT COUNT(*) c FROM (SELECT 1 FROM MapMappingUse ${w.sql} GROUP BY kind, original, replacement)`, ...w.args)
    return { rows: rows.map(asGroup), total: Number(c) }
}

/** The totals of one mapping, or null when no map uses it. */
export async function group(k: Key): Promise<(Group & { treatment: string | null }) | null> {
    const [r] = await db.$queryRawUnsafe<(Group & { treatment: string | null })[]>(`${GROUP.replace(' FROM', ", MAX(json_extract(data, '$.treatment')) treatment FROM")} WHERE kind = ? AND original = ? AND replacement = ? GROUP BY kind, original, replacement`, k.kind, k.original, k.replacement)
    return r ? { ...asGroup(r), treatment: r.treatment } : null
}

export async function packs(): Promise<string[]> {
    return (await db.$queryRawUnsafe<{ pack: string }[]>('SELECT DISTINCT pack FROM MapMappingUse ORDER BY pack')).map((r) => r.pack)
}

/** The maps using one mapping, with the id of each map's page. */
export async function usedBy(k: Key) {
    const rows = await db.$queryRawUnsafe<{ pack: string; mapId: string; count: number; id: number | null }[]>(
        `SELECT u.pack, u.mapId, u.count, a.id FROM MapMappingUse u LEFT JOIN AssetWeapon a ON a.pack = u.pack AND a.weaponId = u.mapId
         WHERE u.kind = ? AND u.original = ? AND u.replacement = ? ORDER BY u.pack, u.mapId LIMIT 500`, k.kind, k.original, k.replacement)
    return rows.map((r) => ({ ...r, count: Number(r.count), id: r.id == null ? null : Number(r.id) }))
}

type Preview = { bytes?: Uint8Array; mime?: string; color?: number[] } | null

const FRESH_MS = 3_600_000

/** Preview, kept in the data folder so a list of thumbnails does not reread large GLBs. A new report makes a new key and an ingest
 *  empties the folder. A colour, or no preview, is kept as a small JSON file for an hour (the map may get its original later). */
export async function preview(type: 'texture' | 'model', side: 'original' | 'converted', k: Key): Promise<Preview> {
    const [{ at }] = await db.$queryRawUnsafe<{ at: string | null }[]>('SELECT MAX(reportedAt) at FROM MapMappingUse WHERE kind = ? AND original = ? AND replacement = ?', k.kind, k.original, k.replacement)
    if (!at) return null
    if (type === 'model' && side === 'converted') {
        const file = await standIn(k)
        if (file) return { bytes: await readFile(file), mime: 'model/gltf-binary' }
    }
    const file = path.join(dataDir(), 'map-mappings', 'cache', createHash('sha1').update(JSON.stringify([type, side, k.kind, k.original, k.replacement, at])).digest('hex'))
    try {
        const b = await readFile(file)
        return { bytes: b, mime: type === 'model' ? 'model/gltf-binary' : mimeOf(b) }
    } catch { /* not cached */ }
    try {
        if (Date.now() - (await stat(`${file}.json`)).mtimeMs < FRESH_MS) return JSON.parse(await readFile(`${file}.json`, 'utf8')) as Preview
    } catch { /* not cached */ }
    const x = await extract(type, side, k)
    const to = x?.bytes ? file : `${file}.json`, tmp = `${to}.${randomUUID()}.tmp`
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(tmp, x?.bytes ?? JSON.stringify(x))
    await rename(tmp, to)
    return x
}

/** The stand-in's own model, copied in with the reports. */
async function standIn(k: Key) {
    const files = await db.$queryRawUnsafe<{ file: string | null }[]>("SELECT DISTINCT json_extract(data, '$.file') file FROM MapMappingUse WHERE kind = ? AND original = ? AND replacement = ?", k.kind, k.original, k.replacement)
    for (const { file } of files) { const f = modelFile(dataDir(), k.replacement, file); if (f) return f }
    return null
}

/** The original or converted look of a texture or model, cut from the GLBs of the maps that use it (the first few that have it). */
async function extract(type: 'texture' | 'model', side: 'original' | 'converted', k: Key): Promise<Preview> {
    setExtraRoots((await db.assetSource.findMany({ select: { root: true } })).map((s) => s.root))
    const fileOf = (data: string, kind: 'glb' | 'orig') => { try { return resolveFile(JSON.parse(data), kind, 0)?.file } catch { return undefined } }
    // A replacement model from the map repo's library has its own asset row.
    const name = k.replacement.replace(/^lib\//, '')
    if (type === 'model' && side === 'converted' && /^[\w.-]+$/.test(name)) {
        const lib = await db.assetWeapon.findFirst({ where: { weaponId: { startsWith: 'model-library__', endsWith: `__${name}` } }, select: { data: true } })
        const file = lib && fileOf(lib.data, 'glb')
        if (file) { try { return { bytes: packGlb(file), mime: 'model/gltf-binary' } } catch { /* cut it from a map */ } }
    }
    const rows = await db.$queryRawUnsafe<{ data: string }[]>(
        `SELECT a.data FROM MapMappingUse u JOIN AssetWeapon a ON a.pack = u.pack AND a.weaponId = u.mapId
         WHERE u.kind = ? AND u.original = ? AND u.replacement = ? ${side === 'original' ? `AND a.data LIKE '%"original":%'` : ''} LIMIT 8`, k.kind, k.original, k.replacement)
    let color: Preview = null
    for (const r of rows) {
        const file = fileOf(r.data, side === 'original' ? 'orig' : 'glb')
        if (!file) continue
        try {
            if (type === 'model') {
                const bytes = sliceProp(file, propMatch(side, side === 'original' ? k.original : k.replacement))
                if (bytes) return { bytes, mime: 'model/gltf-binary' }
                continue
            }
            const x = materialImage(file, k.original) ?? (side === 'converted' && k.replacement ? materialImage(file, k.replacement) : null)
            if (x?.bytes) return x
            if (x) color ??= x
        } catch { /* an unreadable GLB: try the next map */ }
    }
    return color
}

/** The rows added in the panel, newest first; `kind` is a used kind (an entity's rows are of kind class). */
export async function panelRows(f: { kind?: string; q?: string }) {
    const kind = f.kind ? EDIT_KIND_OF[f.kind] ?? f.kind : ''
    return db.map_mapping.findMany({ where: { ...(kind ? { kind } : {}), ...(f.q ? { original: { contains: f.q } } : {}) }, orderBy: { id: 'desc' }, take: 100 })
}

/** The panel rows, patterns included, that are used for one original in some game or map; the most specific scope and exact rows first. */
export async function panelRowsFor(usedKind: string, original: string) {
    const kind = EDIT_KIND_OF[usedKind]
    if (!kind) return []
    const rank = (r: { scope: string; matching: string }) => ['map', 'game', 'global'].indexOf(r.scope) * 2 + (r.matching === 'exact' ? 0 : 1)
    return (await db.map_mapping.findMany({ where: { kind }, orderBy: { id: 'desc' } })).filter((r) => rowApplies(r, original)).sort((a, b) => rank(a) - rank(b))
}
