// A game's weapon row that is a copy of a pack's weapon plays the pack's clips and sounds in game. When the copy has none of its own,
// it takes the pack row's, marked in data.inherited so the next pass takes them again (the pack may have changed) or drops them.
import * as S from './assets-sources.mjs'

const tail = (id) => id.split('__').pop()
/** Clips are baked for one model: a donor found by name must have the same mesh (triangle counts, when both are known). */
const sameModel = (a, b) => !a.rec.model?.tris || !b.rec.model?.tris || a.rec.model.tris === b.rec.model.tris
const donorPack = (src) => src?.config?.adapter === 'fc-art'

/** Plan for every weapon row: [{ row, rec, files }] that changed. Pure on the rows. */
export function plan(rows, sources) {
    const srcs = new Map(sources.map((s) => [s.name, s]))
    const all = rows.map((row) => { const rec = JSON.parse(row.data), files = rec._files ?? {}; delete rec._files; return { row, rec, files } })
    const byRef = new Map(all.map((x) => [`${x.row.pack}/${x.row.weaponId}`, x]))
    const byName = new Map()
    for (const x of all) if (donorPack(srcs.get(x.row.pack))) for (const k of new Set([x.row.weaponId, tail(x.row.weaponId)])) byName.set(k, [...(byName.get(k) ?? []), x])
    const own = (x, what) => (x.rec.inherited?.[what] ? [] : x.rec[what === 'anim' ? 'animations' : 'sounds'] ?? [])
    const out = []
    for (const x of all) {
        const { row, rec, files } = x
        const linked = srcs.get(row.pack)?.config?.eventTable?.linkedSources ?? []
        const rank = (d) => { const i = linked.indexOf(d.row.pack); return i < 0 ? linked.length : i }
        const c = rec.compare
        const vendored = byRef.get(rec.vendored_from || row.vendoredFrom || '')
        const donors = [
            vendored,
            c?.pack && byRef.get(`${c.pack}/${c.weapon_id}`),
            ...(donorPack(srcs.get(row.pack)) ? [] : [...(byName.get(row.weaponId) ?? []), ...(byName.get(tail(row.weaponId)) ?? [])].sort((a, b) => rank(a) - rank(b))),
        ].filter((d) => d && d !== x)
        const before = JSON.stringify([rec.animations, rec.sounds, rec.inherited])
        const next = { ...rec }, nextFiles = { ...files }, inherited = {}
        if (rec.inherited?.anim) { next.animations = []; delete nextFiles.anim }
        if (rec.inherited?.sounds) { next.sounds = []; nextFiles.sounds = [] }
        const a = !(next.animations ?? []).length && donors.find((d) => own(d, 'anim').length && (d === vendored || sameModel(x, d)))
        if (a) { next.animations = a.rec.animations; if (a.files.anim) nextFiles.anim = a.files.anim; inherited.anim = `${a.row.pack}/${a.row.weaponId}` }
        const s = !(next.sounds ?? []).length && donors.find((d) => own(d, 'sounds').length)
        if (s) { next.sounds = s.rec.sounds; nextFiles.sounds = s.files.sounds ?? []; inherited.sounds = `${s.row.pack}/${s.row.weaponId}` }
        if (Object.keys(inherited).length) next.inherited = inherited
        else delete next.inherited
        if (JSON.stringify([next.animations, next.sounds, next.inherited]) !== before) out.push({ row, rec: next, files: nextFiles })
    }
    return out
}

/** Apply the plan through `upsert` (which keeps the counts and verdict right). Returns the number of rows changed. */
export function inherit(db, upsert) {
    const rows = db.prepare("SELECT pack, weaponId, source, vendoredFrom, data FROM AssetWeapon WHERE kind = 'weapon'").all()
    const changed = plan(rows, S.list(db))
    for (const { row, rec, files } of changed) upsert(db, rec, files, { source: row.source, kind: rec.kind })
    return changed.length
}
