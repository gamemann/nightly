// ASSETS: weapon definitions and game sound events, both read from a source's own files as its config says (lib/assets-sources.mjs).
// A game's gun sounds can be events, not files: its audio script maps a weapon-use kind (shot, swing, ...) to an event id, and the
// weapon packs the game links resolve through it, so the asset page lists the event a gun plays.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { AUDIT_DIR, underRoots } from './assets-files.mjs'
import { globToRe } from './assets-sources.mjs'

export const DEFAULT_ID_RE = '\\[resource\\][\\s\\S]*?\\nid = &?"([^"]+)"'
export const DEFAULT_BEHAVIOUR_RE = '\\nbehaviour_path = "[^"]*?([^/"]+)\\.gd"'
export const DEFAULT_BEHAVIOUR_KINDS = [['beam', 'beam'], ['melee|shield', 'swing'], ['projectile', 'spawn'], ['thrown', 'throw']]

export const normId = (id) => id.toLowerCase().replace(/[-\s]/g, '_')
/** Does sound `stem` belong to asset `wid`? (stem starts with the id, or the id starts with the stem's first token) */
export function soundMatches(stem, wid, dirName = '') {
    const s = normId(stem), w = normId(wid)
    if (dirName && dirName.toLowerCase() === w) return true
    if (s.startsWith(w + '_') || s === w) return true
    const tok = s.split('_')[0]
    return tok.length >= 3 && (w === tok || w.startsWith(tok + '_'))
}

/** Assets declared by a source's definition files (config.weaponDefs): [{id, behaviour}]. */
export function defInfo(root, spec) {
    if (!spec?.glob) return []
    const re = globToRe(spec.glob), dir = path.dirname(spec.glob).replace(/\*.*/, '') || '.'
    const base = path.join(root, dir)
    if (!existsSync(base)) return []
    const idRe = new RegExp(spec.idRegex || DEFAULT_ID_RE), bRe = new RegExp(spec.behaviourRegex || DEFAULT_BEHAVIOUR_RE)
    const out = []
    for (const f of readdirSync(base)) {
        const rel = dir === '.' ? f : `${dir}/${f}`
        if (!re.test(rel)) continue
        let txt
        try { txt = readFileSync(path.join(root, rel), 'utf8') } catch { continue }
        const m = idRe.exec(txt)
        if (m) out.push({ id: m[1], behaviour: bRe.exec(txt)?.[1] ?? '' })
    }
    return out
}

export const kindOfBehaviour = (b, table = DEFAULT_BEHAVIOUR_KINDS) => table.find(([re]) => new RegExp(re).test(b))?.[1] ?? 'shot'

/** Parse a game's audio table: { kind -> { event, voice, file, maxDistance, concurrent } }. Pure on the source text. */
export function parseEventTable(src) {
    const ids = {}
    for (const m of src.matchAll(/^const (\w+) := &"(\w+)"/gm)) ids[m[1]] = m[2]
    const voices = {}
    for (const m of src.matchAll(/^\s*(\w+): \w+\.Voice\.(\w+),/gm)) voices[m[1]] = m[2]
    const placed = {}
    for (const m of src.matchAll(/_placed\((\w+),\s*([\d.]+),\s*[\d.]+,\s*(\d+),[^)]*?"([^"]*)"\)/g)) placed[m[1]] = { maxDistance: +m[2], concurrent: +m[3], file: m[4] }
    const table = {}
    const fn = /static func weapon_sound\([^)]*\)[^:]*:\n([\s\S]*?)(?:\n\S|$)/.exec(src)?.[1] ?? ''
    for (const m of fn.matchAll(/KIND_(\w+):\s*\n\s*return (\w+)/g)) {
        const c = m[2]
        if (!ids[c]) continue
        table[m[1].toLowerCase()] = { event: ids[c], voice: voices[c] ?? '', file: placed[c]?.file ?? '', maxDistance: placed[c]?.maxDistance ?? 0, concurrent: placed[c]?.concurrent ?? 0 }
    }
    return table
}


/** Parse GDScript constants and one dictionary constant into id -> value, resolving `Ns.NAME` and bare NAME keys/values through
 *  the `const NAME := &"x"` lines of the given texts (the block's own file first). Pure on the texts. */
export function parseClassBlock(texts, block) {
    const consts = {}
    for (const t of texts) for (const m of t.matchAll(/^const (\w+)\s*:?=\s*&?"([^"]*)"/gm)) consts[m[1]] = m[2]
    const lit = (tok) => { const t = tok.trim(), q = /^&?"([^"]*)"$/.exec(t); return q ? q[1] : consts[t.split('.').pop()] ?? '' }
    const body = new RegExp(`^const ${block}\\s*(?::[^=]*)?:?=\\s*\\{([\\s\\S]*?)\\n\\}`, 'm').exec(texts[0] ?? '')?.[1] ?? ''
    const out = new Map()
    for (const m of body.matchAll(/([&\w."]+)\s*:\s*([&\w."]+)\s*,/g)) { const k = lit(m[1]), v = lit(m[2]); if (k && v) out.set(k, v) }
    return out
}
/** Parse a sound-class -> stock sound name table (`const FIRE := { &"light": &"light_fire", ... }`). */
export function parseStockMap(text, block = 'FIRE') {
    const body = new RegExp(`^const ${block}\\s*(?::[^=]*)?:?=\\s*\\{([\\s\\S]*?)\\n\\}`, 'm').exec(text)?.[1] ?? ''
    return new Map([...body.matchAll(/&"(\w+)":\s*&"(\w+)"/g)].map((m) => [m[1], m[2]]))
}
/** Resolve a fallback event's class to its stock files, from the source's own config (never guessed):
 *  fallback.classes [{file, block, ids?}] id -> class, fallback.kindClass use kind -> class when no table names the id,
 *  fallback.stock {dir, mapFile, block?} where the class's `<name>_N.ogg` variants live (paths relative to the source root). */
export function buildFallback(root, fb) {
    const rd = (f) => { try { return readFileSync(path.resolve(root, f), 'utf8') } catch { return '' } }
    const classMap = new Map()
    for (const c of fb.classes ?? []) for (const [k, v] of parseClassBlock([rd(c.file), ...(c.ids ? [rd(c.ids)] : [])], c.block)) classMap.set(k, v)
    let stockIdx = null
    if (fb.stock?.dir) {
        const dir = path.resolve(root, fb.stock.dir)
        let files = []
        try { files = readdirSync(dir) } catch { /* not checked out */ }
        stockIdx = { dir, files: new Set(files), map: fb.stock.mapFile ? parseStockMap(rd(fb.stock.mapFile), fb.stock.block) : new Map() }
    }
    return { ...fb, classMap, stockIdx }
}
/** The class an id sounds like and the stock file its report resolves to. A class with no stock file keeps its baked voice (synth). */
export function fallbackSound(fb, cands, kind) {
    if (!fb.classMap) return null
    const cls = cands.map((c) => fb.classMap.get(c)).find(Boolean) ?? fb.kindClass?.[kind] ?? ''
    if (!cls) return null
    const st = fb.stockIdx, name = st?.map.get(cls) ?? cls
    const f = st && [`${name}_0.ogg`, `${name}.ogg`].find((x) => st.files.has(x))
    if (f) { const abs = path.join(st.dir, f); let bytes = 0; try { bytes = statSync(abs).size } catch { /* gone since the listing */ } return { cls, file: abs, bytes, synth: '' } }
    return { cls, file: '', bytes: 0, synth: cls }
}

/** id -> class tables the packs and the game publish themselves, found by name (`*weapon_sound(s).gd`: every `const X := { &"id": &"class" }`
 *  block, later blocks winning), so a new pack needs no source config. */
export function ownClasses(roots) {
    const out = new Map()
    const list = (d) => { try { return readdirSync(d) } catch { return [] } }
    for (const root of roots.filter(Boolean)) {
        const dirs = [path.join(root, 'game'), ...list(path.join(root, 'addons')).map((a) => path.join(root, 'addons', a, 'view'))]
        for (const d of dirs) for (const f of list(d).filter((n) => /weapon_sounds?\.gd$/.test(n))) {
            let text = ''
            try { text = readFileSync(path.join(d, f), 'utf8') } catch { continue }
            for (const m of text.matchAll(/^const \w+\b[^\n=]*=\s*\{([^{}]*)\}/gm)) for (const e of m[1].matchAll(/&"(\w+)"\s*:\s*&"(\w+)"/g)) out.set(e[1], e[2])
        }
    }
    return out
}

/** One eventGames entry as JSON (kept in the source's root snapshot), with only the stock files its classes resolve to; and back. */
export function snapshotEvents(g) {
    const fb = g.fallback, st = fb?.stockIdx
    const names = new Set([...(fb?.classMap?.values() ?? []), ...Object.values(fb?.kindClass ?? {})].map((c) => st?.map.get(c) ?? c))
    return { ...g, defs: [...g.defs].map(([n, m]) => [n, [...m]]), fallback: fb && { ...fb, classMap: [...(fb.classMap ?? [])],
        stockIdx: st && { dir: st.dir, map: [...st.map], files: [...st.files].filter((f) => names.has(f.replace(/(_0)?\.ogg$/, ''))) } } }
}
export function restoreEvents(j) {
    const fb = j.fallback, st = fb?.stockIdx
    return { ...j, defs: new Map(j.defs.map(([n, m]) => [n, new Map(m)])), fallback: fb && { ...fb, classMap: new Map(fb.classMap), stockIdx: st && { dir: st.dir, map: new Map(st.map), files: new Set(st.files) } } }
}

/** The event tables of the sources that declare one: [{ game, file, table, behaviourKinds, defs: Map(sourceName -> Map(id -> behaviour)) }]. */
export function eventGames(sources) {
    const byName = new Map(sources.map((s) => [s.name, s]))
    const out = []
    for (const s of sources) {
        const et = s.config.eventTable
        // the panel has no checkouts: the audit host's snapshot (snapshotEvents) answers instead of a guess from the id
        const snap = s.config.rootSnapshot?.events
        if (et && snap && !existsSync(s.root || '/nonexistent')) { out.push(restoreEvents(snap)); continue }
        if ((!et?.file && !et?.fallback) || !s.root) continue
        let table = {}
        if (et.file) try { table = parseEventTable(readFileSync(path.join(s.root, et.file), 'utf8')) } catch { /* not checked out */ }
        const defs = new Map()
        const linked = et.linkedSources ?? []
        for (const n of linked) { const l = byName.get(n); if (l) defs.set(n, new Map(defInfo(l.root, l.config.weaponDefs).map((d) => [d.id, d.behaviour]))) }
        const fallback = et.fallback && s.root ? buildFallback(s.root, et.fallback) : et.fallback
        if (fallback?.classMap) for (const [k, v] of ownClasses([...linked.map((n) => byName.get(n)?.root), s.root])) if (!fallback.classMap.has(k)) fallback.classMap.set(k, v)
        out.push({ game: s.name, linked, file: et.file ?? et.fallback.file, fallback, table, behaviourKinds: et.behaviourKinds ?? DEFAULT_BEHAVIOUR_KINDS, defs })
    }
    return out
}
/** Ids an audited record can be known by in a definition file: its id, the definition id the scan bound, the last `__` segment of a
 *  path-derived id (assets__low-poly-guns__bullpup -> bullpup) and the model file's stem. */
export function idCandidates(rec) {
    const tail = (s) => (s ? s.split('__').pop() : '')
    const stem = rec.model?.glb ? rec.model.glb.split('/').pop().replace(/\.[^.]+$/, '') : ''
    return [...new Set([rec.weapon_id, rec.def_id, tail(rec.weapon_id), stem].filter(Boolean))]
}
/** The use kind a weapon id suggests when no definition says (a grenade is thrown, a blade swings, anything else fires). */
export function kindOfName(id) {
    const w = normId(id).split('__').pop()
    if (/(^|_)(frag|grenade|smoke|flash|molotov|sticky|incendiary|thrown)(_|$)/.test(w) && !/launcher/.test(w)) return 'throw'
    if (/(^|_)(knife(?:round)?|sword|axe|bat|club|mace|hammer|spear|machete|katana|dagger|pickaxe|shovel|crowbar|wrench|scythe|halberd|sabre|saber|cleaver|fist|baton|shield)(_|$)/.test(w)) return 'swing'
    if (/(^|_)(beam|laser|plasma)(_|$)/.test(w)) return 'beam'
    return 'shot'
}
/** Sound entries for the events the games' tables resolve for this asset record. A game's own row is a vendored copy of a linked pack's
 *  model: it plays what that pack's definition of the same id plays. An id no definition names plays the game's fallback class. */
export function eventSounds(rec, games) {
    const out = []
    for (const g of games) {
        const own = g.defs.get(rec.pack), cands = idCandidates(rec)
        let defs = own, id = cands.find((i) => own?.has(i))
        if (!id && rec.pack === g.game) for (const d of g.defs.values()) { id = cands.find((i) => d.has(i)); if (id) { defs = d; break } }
        if (!id && (rec.pack !== g.game || !g.fallback)) continue
        const kind = id ? kindOfBehaviour(defs.get(id), g.behaviourKinds) : kindOfName(rec.weapon_id)
        if (!id || (!g.table[kind] && g.fallback)) {
            const f = g.fallback, ev = `${f.event}:${kind}`, r = fallbackSound(f, cands, kind)
            out.push({ name: ev, event: ev, game: g.game, kind, synth: r?.synth ?? '', file: r?.file ?? '', ...(r ? { sound_class: r.cls } : {}), max_distance: 0, concurrent: 0, source: `${g.game}/${f.file}`, len: 0, rate: 0, bytes: r?.bytes ?? 0 })
            continue
        }
        const ev = g.table[kind]
        if (!ev) continue
        out.push({ name: ev.event, event: ev.event, game: g.game, kind, synth: ev.file ? '' : ev.voice, file: ev.file, max_distance: ev.maxDistance, concurrent: ev.concurrent, source: `${g.game}/${g.file}`, len: 0, rate: 0, bytes: 0 })
    }
    if (!out.length) {
        // a linked pack's weapon no table names (a pack without definitions): the game still reports it, by its class
        const cands2 = idCandidates(rec), users = games.filter((g) => g.fallback && g.linked?.includes(rec.pack))
        const g = users.find((x) => cands2.some((c) => x.fallback.classMap?.has(c)))
        if (g) {
            const f = g.fallback, kind = kindOfName(rec.weapon_id), ev = `${f.event}:${kind}`, r = fallbackSound(f, cands2, kind)
            if (r) out.push({ name: ev, event: ev, game: g.game, kind, synth: r.synth, file: r.file, sound_class: r.cls, max_distance: 0, concurrent: 0, source: `${g.game}/${g.file}` })
        }
    }
    return out
}
/** The recording behind an event, when this host may serve it: the stock file itself, or the copy assets-sounds-sync.sh made for a panel without checkouts. */
function eventFile(s) {
    if (!path.isAbsolute(s.file ?? '')) return null
    return [s.file, path.join(AUDIT_DIR(), 'sounds', s.game, 'event-stock', path.basename(s.file))].find(underRoots) ?? null
}
export function withEvents(rec, files, games) {
    const recorded = rec.sounds.some((x) => !x.event)   // a gun with its own recordings does not play its class's shared one
    for (const s of eventSounds(rec, games)) { if ((recorded && s.sound_class) || rec.sounds.some((x) => x.event === s.event && x.game === s.game)) continue; const f = eventFile(s); rec.sounds.push(f ? { ...s, playable: true } : s); files.sounds.push(f ? { kind: 'file', path: f } : { kind: 'event' }) }
}
