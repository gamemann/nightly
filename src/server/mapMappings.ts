// Maps > Mappings: what the converted maps used (MapMappingUse), the rows added in the panel (map_mapping) and the preview files.
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { resolveFile, setExtraRoots } from '../../lib/assets-files.mjs'
import { mimeOf } from '../../lib/glb.mjs'
import { materialImage, propMatch, sliceProp } from '../../lib/map-glb-slice.mjs'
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
    if (f.q) { sql.push('(original LIKE ? OR replacement LIKE ?)'); args.push(`%${f.q}%`, `%${f.q}%`) }
    return { sql: sql.length ? `WHERE ${sql.join(' AND ')}` : '', args }
}

export async function groups(f: Filter, page: number): Promise<{ rows: Group[]; total: number }> {
    const w = where(f)
    const rows = await db.$queryRawUnsafe<Group[]>(`SELECT kind, original, replacement, MAX(rule) rule, MAX(source) source, MAX(url) url, MAX(author) author, MAX(licence) licence,
        MAX(unmapped) unmapped, COUNT(DISTINCT pack || '/' || mapId) maps, SUM(count) uses FROM MapMappingUse ${w.sql}
        GROUP BY kind, original, replacement ORDER BY maps DESC, uses DESC, original LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`, ...w.args)
    const [{ c }] = await db.$queryRawUnsafe<{ c: bigint }[]>(`SELECT COUNT(*) c FROM (SELECT 1 FROM MapMappingUse ${w.sql} GROUP BY kind, original, replacement)`, ...w.args)
    return { rows: rows.map((r) => ({ ...r, unmapped: Number(r.unmapped), maps: Number(r.maps), uses: Number(r.uses) })), total: Number(c) }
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

/** Preview, kept in the data folder so a list of thumbnails does not reread large GLBs; a new report makes a new key. */
export async function preview(type: 'texture' | 'model', side: 'original' | 'converted', k: Key): Promise<Preview> {
    const [{ at }] = await db.$queryRawUnsafe<{ at: string | null }[]>('SELECT MAX(reportedAt) at FROM MapMappingUse WHERE kind = ? AND original = ? AND replacement = ?', k.kind, k.original, k.replacement)
    if (!at) return null
    const file = path.join(dataDir(), 'map-mappings', 'cache', createHash('sha1').update(JSON.stringify([type, side, k.kind, k.original, k.replacement, at])).digest('hex'))
    try {
        const b = await readFile(file)
        return { bytes: b, mime: type === 'model' ? 'model/gltf-binary' : mimeOf(b) }
    } catch { /* not cached */ }
    const x = await extract(type, side, k)
    if (x?.bytes) {
        await mkdir(path.dirname(file), { recursive: true })
        await writeFile(`${file}.tmp`, x.bytes)
        await rename(`${file}.tmp`, file)
    }
    return x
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
        if (file) return { bytes: await readFile(file), mime: 'model/gltf-binary' }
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

export async function panelRows(f: { kind?: string; original?: string; q?: string }) {
    return db.map_mapping.findMany({
        where: { ...(f.kind ? { kind: f.kind } : {}), ...(f.original ? { original: f.original } : {}), ...(f.q ? { original: { contains: f.q } } : {}) },
        orderBy: { id: 'desc' }, take: 100,
    })
}
