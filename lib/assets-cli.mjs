// ASSETS: the `nightly assets source|kind|config|scan` commands (arguments in, text out; the logic is in assets-sources/kinds/scan).
import * as C from './assets-captures.mjs'
import { readFileSync } from 'node:fs'
import * as AS from './assets.mjs'
import * as K from './assets-kinds.mjs'
import * as S from './assets-sources.mjs'
import * as COV from './asset-coverage.mjs'
import * as R from './asset-ratings.mjs'
import { coverageText, ingestOriginals, originalsCoverage } from './map-originals.mjs'

const csv = (v) => String(v).split(',').map((x) => x.trim()).filter(Boolean)
/** The config keys the flags can set; a key given as "none" is removed. */
function configFrom(opt, die) {
    let cfg = {}
    if (opt.config) { try { cfg = JSON.parse(opt.config) } catch (e) { die(`--config is not JSON: ${e.message}`) } }
    const lists = { models: 'models', textures: 'textures', sounds: 'sounds', exclude: 'exclude', soundKinds: 'soundKinds' }
    for (const [flag, key] of Object.entries(lists)) if (opt[flag] != null) cfg[key] = opt[flag] === 'none' ? null : csv(opt[flag])
    if (opt.defaultKind != null) cfg.defaultKind = opt.defaultKind === 'none' ? null : String(opt.defaultKind)
    if (opt.soundMatch != null) cfg.soundMatch = String(opt.soundMatch)
    return cfg
}
const line = (s) => `${s.name.padEnd(24)} ${s.type.padEnd(5)} ${s.enabled ? 'on ' : 'off'} ${s.root || s.repo}  ${s.lastScanAt ? 'scanned ' + s.lastScanAt.slice(0, 16) : 'never scanned'}${S.rootExists(s) ? '' : s.lastScanAt ? '  (checkout is on the audit host)' : '  (root missing)'}`

export function sourceCmd(db, pos, opt, out, die) {
    AS.ready(db)
    const sub = pos.shift() ?? 'list'
    try {
        if (sub === 'list' || sub === 'ls') { const r = S.list(db); return out(r, () => r.map(line).join('\n') || '(no sources: nightly assets source add <name> --root DIR)') }
        if (sub === 'show') { const r = S.get(db, pos[0] ?? die('assets source show <name>')); return out(r, () => `${line(r)}\n${JSON.stringify(S.effective(r.config, K.list(db)), null, 2)}`) }
        if (sub === 'add') {
            const r = S.add(db, { name: pos[0] ?? die('assets source add <name> --root DIR'), type: opt.type, root: opt.root, repo: opt.repo, enabled: !opt.disable, config: cleanNulls(configFrom(opt, die)) })
            return out(r, () => `added source ${r.name}; scan it with: nightly assets scan ${r.name}`)
        }
        if (sub === 'set') {
            const r = S.set(db, pos[0] ?? die('assets source set <name> [flags]'), { type: opt.type, root: opt.root, repo: opt.repo, enabled: opt.disable ? false : opt.enable ? true : undefined, config: configFrom(opt, die) })
            return out(r, () => `updated source ${r.name}`)
        }
        if (sub === 'rm' || sub === 'remove') { const r = S.remove(db, pos[0] ?? die('assets source rm <name> [--purge]'), { purge: !!opt.purge }); return out(r, () => `removed${opt.purge ? `, ${r.rows} asset rows deleted` : ' (its asset rows stay; --purge deletes them)'}`) }
        if (sub === 'scan') return scanCmd(db, pos, opt, out)
    } catch (e) { die(e.message) }
    die('assets source list|show|add|set|rm|scan')
}
const cleanNulls = (c) => Object.fromEntries(Object.entries(c).filter(([, v]) => v !== null))

export function kindCmd(db, pos, opt, out, die) {
    AS.ready(db)
    const sub = pos.shift() ?? 'list'
    try {
        if (sub === 'list' || sub === 'ls') { const r = K.list(db); return out(r, () => r.map((k) => `${k.key.padEnd(10)} ${String(k.sort).padStart(3)}  ${k.label.padEnd(12)} ${(k.tab || 'models').padEnd(8)} ${k.sounds ? 'sounds ' : '       '}budget ${JSON.stringify(k.budget)}`).join('\n')) }
        if (sub === 'set' || sub === 'add') {
            const key = pos[0] ?? die('assets kind set <key> [--label L] [--sort N] [--match REGEX] [--budget JSON] [--tab entities|avatars|maps|models] [--sounds 0|1]')
            let budget
            if (opt.budget) { try { budget = JSON.parse(opt.budget) } catch (e) { die(`--budget is not JSON: ${e.message}`) } }
            const tab = opt.tab == null ? undefined : opt.tab === 'models' || opt.tab === true ? '' : String(opt.tab)
            const r = K.save(db, { key, label: opt.label, sort: opt.sort, match: opt.match, budget, tab, sounds: opt.sounds == null ? undefined : String(opt.sounds) })
            return out({ key, result: r }, () => `${r} kind ${key}`)
        }
        if (sub === 'rm') { const key = pos[0] ?? die('assets kind rm <key>'); const n = K.remove(db, key); return out({ removed: n }, () => (n ? `removed ${key}` : `no such kind ${key}`)) }
    } catch (e) { die(e.message) }
    die('assets kind list|set|rm')
}

/** `all` keeps sources whose root is missing here: the DB host (the panel) is not the host the packs live on, and the audit tool skips a missing root itself. */
export const config = (db, { all = false } = {}) => { AS.ready(db); return S.exportConfig(db, { all }) }

/** `assets rate <ref> <1-100> [--note TEXT]` adds a rating; `assets ratings [ref]` shows one asset's history, or every rated asset. */
export function rateCmd(db, pos, opt, out, die) {
    try {
        const row = AS.show(db, pos[0] ?? die('assets rate <ref> <1-100> [--note TEXT]'))
        const n = R.addRating(db, { pack: row.pack, weaponId: row.weaponId, rating: pos[1], note: opt.note ?? '', userName: opt.by ?? 'cli' })
        return out({ pack: row.pack, weaponId: row.weaponId, rating: n }, () => `rated ${row.pack}/${row.weaponId} ${n}`)
    } catch (e) { die(e.message) }
}
export function ratingsCmd(db, pos, opt, out, die) {
    try {
        if (pos[0]) { const row = AS.show(db, pos[0]); return out(row.ratings, () => row.ratings.map((r) => `${r.at.slice(0, 16)}  ${String(r.rating).padStart(3)}  ${r.userName}  ${r.note}`).join('\n') || '(not rated)') }
        AS.ready(db)
        const all = R.rated(db)
        return out(all, () => all.map((r) => `${String(r.rating).padStart(3)}  ${r.pack}/${r.weaponId}`).join('\n') || '(nothing rated)')
    } catch (e) { die(e.message) }
}

/** `assets captures` counts them, `plan <game>` lists weapons to (re)capture, `attach` reads the capture folders again. */
export function capturesCmd(db, pos, opt, out, die) {
    try {
        const sub = pos.shift() ?? 'list'
        if (sub === 'plan') { const r = C.capturePlan(db, pos[0] ?? die('assets captures plan <game>')); return out(r, () => r.map((x) => `${x.id}\t${x.why}`).join('\n')) }
        if (sub === 'attach') { const n = C.attachCaptures(db); return out({ attached: n }, () => `${n} weapon rows have a captured view model`) }
        if (sub !== 'list') die('assets captures [list|plan <game>|attach]')
        const r = C.captureCounts(db)
        return out(r, () => Object.entries(r).map(([p, v]) => `${p.padEnd(24)} ${v.captured}/${v.weapons} captured${v.stale ? `, ${v.stale} stale` : ''}`).join('\n'))
    } catch (e) { die(e.message) }
}

export function scanCmd(db, pos, opt, out) {
    const only = pos.length ? pos : opt.packs ? csv(opt.packs) : undefined
    const r = AS.scanInto(db, { only, onLog: (m) => process.stderr.write(`scan: ${m}\n`) })
    return out(r, () => `scanned ${r.sources} sources: ${r.added} added, ${r.updated} updated, ${r.kept} audited rows kept`)
}

/** `assets scan-ingest <file|->`: the map entries the audit host exported (scripts/assets-scan-export.mjs) into this database. */
export function scanIngestCmd(db, pos, opt, out, die) {
    AS.ready(db)
    const f = pos[0] ?? die('assets scan-ingest <scan.json|->')
    const r = AS.ingestScan(db, JSON.parse(readFileSync(f === '-' ? 0 : f, 'utf8')))
    return out(r, () => `scan ingested: ${r.added} added, ${r.updated} updated, ${r.pruned} pruned, ${r.kept} audited rows kept`)
}

/** `assets originals-ingest <file|->`: point the map rows at the originals a plan names (scripts/map-originals.sh built them in the asset directory). */
export function originalsIngestCmd(db, pos, opt, out, die) {
    AS.ready(db)
    const f = pos[0] ?? die('assets originals-ingest <plan.json|->')
    const r = ingestOriginals(db, JSON.parse(readFileSync(f === '-' ? 0 : f, 'utf8')), { auditDir: AS.AUDIT_DIR() })
    return out(r, () => `originals ingested: ${r.withOriginal} maps with an original, ${r.without} without (${r.notBuilt} not built yet), ${r.updated} rows changed, ${r.noRow} not on the board`)
}

/** `assets originals [pack...] [--check]`: which maps have their original and what each still misses. --json adds the maps themselves, the input of
 *  scripts/map-originals.mjs plan. --check exits 1 when a map can be improved. */
export function originalsCmd(db, pos, opt, out) {
    AS.ready(db)
    const r = originalsCoverage(db, { only: pos.length ? pos : opt.packs ? csv(opt.packs) : null })
    if (opt.check && r.flags.length) process.exitCode = 1
    return out(r, () => coverageText(r))
}

/** `assets coverage [pack...]`: recompute and print the model/texture/sound/anim/icon/licence matrix (--json for the aggregate). */
export function coverageCmd(db, pos, opt, out) {
    AS.ready(db)
    const moved = opt.reclassify ? AS.reclassify(db) : 0
    const m = COV.refresh(db), empty = COV.emptySources(db)
    const only = pos.length ? pos : opt.packs ? csv(opt.packs) : null
    const shown = only ? { ...m, packs: m.packs.filter((p) => only.includes(p.pack)) } : m
    return out({ ...shown, emptySources: empty, reclassified: moved }, () => (opt.reclassify ? `${moved} rows re-kinded by their source kindRules\n` : '') + COV.text(shown, only ? [] : empty))
}
