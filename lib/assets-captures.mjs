// In-game view model captures (gs-game docs/viewmodel-capture.md). A game's capture run leaves manifest.json and
// <weapon>/<clip>.mp4; scripts/assets-captures.sh syncs that folder to <audit dir>/captures/<game>/ and every scan attaches it
// to the rows of that game and of the packs it plays: data.captures (what the panel shows) and data._files.videos (served).
// state.json beside the manifest keeps the row signature each weapon was captured at; a different one means the weapon's model,
// clips or sounds changed since, so it is listed for re-capture.
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { AUDIT_DIR } from './assets-files.mjs'
import * as S from './assets-sources.mjs'
import { normId } from './assets-events.mjs'

export const CAPTURE_DIR = () => path.join(AUDIT_DIR(), 'captures')
export const CLIP_ORDER = ['idle', 'draw', 'fire', 'ads', 'reload_tactical', 'reload_empty', 'bolt', 'melee', 'throw', 'sprint', 'inspect', 'holster']
const rank = (c) => (CLIP_ORDER.indexOf(c) + 1) || CLIP_ORDER.length + 1
const tail = (id) => id.split('__').pop()

/** What a capture shows: the model, its textures, its clips and its sounds. Independent of the host's paths. */
export function signature(rec) {
    const m = rec.model ?? {}
    const list = (a) => (a ?? []).map((x) => [x.name, x.len ?? 0, x.bytes ?? 0]).sort((p, q) => String(p[0]).localeCompare(String(q[0])))
    return createHash('sha1').update(JSON.stringify([m.tris ?? 0, m.verts ?? 0, m.bbox ?? [], list(rec.animations), list(rec.sounds), (rec.textures ?? []).map((t) => [t.name, t.w ?? 0, t.h ?? 0, t.bytes ?? 0]).sort((p, q) => String(p[0]).localeCompare(String(q[0])))])).digest('hex').slice(0, 16)
}

/** A manifest's clip file inside its own game folder, or null: a manifest may not point the panel at any other file. */
const clipPath = (gdir, file) => {
    const p = path.resolve(gdir, String(file ?? ''))
    return p.startsWith(gdir + path.sep) && p.endsWith('.mp4') && existsSync(p) ? p : null
}

const readJson = (f, d) => { try { return JSON.parse(readFileSync(f, 'utf8')) } catch { return d } }

/** The capture folders: [{ game, dir, items }]. */
export function manifests(dir = CAPTURE_DIR()) {
    if (!existsSync(dir)) return []
    return readdirSync(dir).map((game) => ({ game, dir: path.join(dir, game), items: readJson(path.join(dir, game, 'manifest.json'), null)?.items })).filter((m) => m.items)
}

/** The sources whose weapons a game plays: its own and the packs its event table links. */
export function gamePacks(sources, game) {
    const s = sources.find((x) => x.name === `game-${game}` || x.name === game)
    return s ? [s.name, ...(s.config.eventTable?.linkedSources ?? [])] : []
}

const weapons = (db) => db.prepare("SELECT id, pack, weaponId, data FROM AssetWeapon WHERE kind IN ('weapon', 'grenade')").all()

/** Writes data.captures on every weapon row a capture covers and removes it from the others. Returns rows covered. */
export function attachCaptures(db, { dir = CAPTURE_DIR() } = {}) {
    const found = manifests(dir), sources = S.list(db), want = new Map()
    const rows = weapons(db).map((row) => ({ ...row, rec: JSON.parse(row.data) }))
    for (const { game, dir: gdir, items } of found) {
        const packs = gamePacks(sources, game)
        // a weapon's id first, then the model file the game drew it with (the beamer is the plasma_rifle model)
        const byId = new Map([...Object.keys(items).filter((k) => items[k].model).map((k) => [normId(items[k].model), k]), ...Object.keys(items).map((k) => [normId(k), k])])
        const stateFile = path.join(gdir, 'state.json'), state = readJson(stateFile, {})
        let dirty = false
        // the game's own rows first, so the signature a capture is pinned to is theirs
        for (const pack of packs) for (const x of rows.filter((r) => r.pack === pack)) {
            const item = byId.get(normId(x.weaponId)) ?? byId.get(normId(tail(x.weaponId)))
            if (!item || want.has(x.id)) continue
            const e = items[item]
            const clips = Object.entries(e.clips ?? {}).map(([name, c]) => ({ name, ...c, path: clipPath(path.resolve(gdir), c.file) })).filter((c) => c.path).sort((a, b) => rank(a.name) - rank(b.name))
            if (!clips.length) continue
            const key = `${x.pack}/${x.weaponId}`, sig = signature(x.rec)
            if (state[key]?.capturedAt !== e.capturedAt) { state[key] = { capturedAt: e.capturedAt, sig, item }; dirty = true }
            want.set(x.id, {
                captures: { game, item, capturedAt: e.capturedAt, build: e.build ?? '', stale: state[key].sig !== sig, clips: clips.map(({ name, frames, fps, peakDb }) => ({ name, frames, fps, peakDb })), skipped: e.skipped ?? {} },
                videos: clips.map((c) => ({ name: c.name, kind: 'file', path: c.path })),
            })
        }
        if (dirty) writeFileSync(stateFile, JSON.stringify(state, null, 1))
    }
    const set = db.prepare('UPDATE AssetWeapon SET data = ? WHERE id = ?')
    for (const x of rows) {
        const w = want.get(x.id)
        if (!w && !x.rec.captures) continue
        const next = { ...x.rec, _files: { ...x.rec._files } }
        delete next.captures; delete next._files.videos
        if (w) { next.captures = w.captures; next._files.videos = w.videos }
        const json = JSON.stringify(next)
        if (json !== x.data) set.run(json, x.id)
    }
    return want.size
}

/** Weapons to (re)capture in one game, from its own rows and the packs it plays: no capture, or one of this game's gone stale. Ids as the capture script takes them. */
export function capturePlan(db, game) {
    const sources = S.list(db), packs = gamePacks(sources, game)
    if (!packs.length) throw new Error(`no asset source for game '${game}' (expected game-${game})`)
    const rows = weapons(db), plan = new Map()
    for (const pack of packs) for (const r of rows.filter((x) => x.pack === pack)) {
        const c = JSON.parse(r.data).captures
        // a pack several games play is captured once: another game's stale capture is that game's to redo
        if (c && (!c.stale || c.game !== game)) continue
        const id = c?.item ?? tail(r.weaponId)
        if (!plan.has(normId(id))) plan.set(normId(id), { id, why: c ? 'changed since capture' : 'never captured' })
    }
    return [...plan.values()]
}

/** Per pack: weapon rows, rows with a capture, stale ones. */
export function captureCounts(db) {
    const out = {}
    for (const r of weapons(db)) {
        const c = JSON.parse(r.data).captures, p = (out[r.pack] ??= { weapons: 0, captured: 0, stale: 0 })
        p.weapons++
        if (c) p.captured++
        if (c?.stale) p.stale++
    }
    return out
}
