#!/usr/bin/env node
// Steps of the map originals job (scripts/map-originals.sh runs them on the right hosts; the logic is lib/map-originals.mjs). No database.
//   plan  <config.json> <originals.json>   host with the checkouts: the source BSP of every map on the board. The inputs are `nightly assets config
//                                          --all --json` and `nightly assets originals --json`. Prints the plan ({ schema, entries }).
//                                          Searches every source's mapOriginalRoots plus MAP_ORIGINAL_ROOTS (colon list); MAP_ORIGINALS_HASHES
//                                          names a file that keeps the hashes between runs.
//   todo  <plan.json> <store>              host with the store: the sha256 of each original that is missing or out of date, one a line
//   build <plan.json> <bsp dir> <store>    host with the game content: builds those, from <bsp dir>/<sha256>.bsp and the map's own loose files in
//                                          <bsp dir>/<sha256>/ (materials/, models/), when the plan names some. Exit 1 when one failed.
//   env for todo and build: MAP_CONVERTER (the converter's bsp.py), MAP_GAME_CONTENT (directory of the games' content), MAP_EXTRA_CONTENT (colon list),
//   MAP_ORIGINALS_WORK (scratch, default a temp directory), MAP_ORIGINALS_JOBS (4), MAP_ORIGINALS_MEM_KB (address-space cap of a converter run,
//   0 = none), MAP_ORIGINALS_TEX_MAX (1024), MAP_ORIGINALS_TEX_BUDGET_MB (256)
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildOriginal, contentKey, converterFormat, isCurrent, makeIndex, planOriginals } from '../lib/map-originals.mjs'

const env = process.env, [cmd, ...args] = process.argv.slice(2)
const json = (f) => JSON.parse(readFileSync(f, 'utf8'))
const list = (v) => String(v ?? '').split(':').filter(Boolean)
const say = (m) => process.stderr.write(`map-originals: ${m}\n`)
const setup = () => {
    const bspPy = env.MAP_CONVERTER
    if (!bspPy || !existsSync(bspPy)) throw new Error('MAP_CONVERTER must name the converter (gs-map-convert/bsp.py)')
    if (!converterFormat(bspPy)) throw new Error(`${bspPy} has no \`original\` command: update the converter`)
    const basegame = env.MAP_GAME_CONTENT ?? '', contentDirs = list(env.MAP_EXTRA_CONTENT)
    return { bspPy, basegame, contentDirs, content: contentKey([basegame, ...contentDirs]), format: converterFormat(bspPy) }
}
/** The settings for one original: what is loose beside its BSP counts as content too, so a map is built again when that changes. */
const forMap = (s, key) => (key ? { ...s, content: `${s.content}+${key}` } : s)
const keys = (plan) => new Map(plan.entries.filter((e) => e.content).map((e) => [e.sha, e.content.key]))
const todo = (plan, store, s, beside = keys(plan)) => [...new Set(plan.entries.map((e) => e.sha).filter(Boolean))].filter((sha) => {
    const f = path.join(store, `${sha}.json`)
    let rec = null
    try { rec = json(f) } catch { /* not built */ }
    return !isCurrent(rec, forMap(s, beside.get(sha))) || (!rec.error && !existsSync(path.join(store, `${sha}.glb`)))
})

if (cmd === 'plan') {
    const cfg = json(args[0]), board = json(args[1])
    const rootOf = Object.fromEntries((cfg.sources ?? []).map((s) => [s.name, s.root]))
    const roots = new Set(list(env.MAP_ORIGINAL_ROOTS))
    for (const s of cfg.sources ?? []) for (const r of s.mapOriginalRoots ?? []) roots.add(path.resolve(s.root || '.', r))
    let hashes = {}
    try { hashes = json(env.MAP_ORIGINALS_HASHES) } catch { /* first run */ }
    const index = makeIndex([...roots], { hashes }), maps = [], absent = []
    for (const m of board.maps) {
        const manifest = path.join(rootOf[m.pack] ?? '', m.rel)
        if (rootOf[m.pack] && m.rel && existsSync(manifest)) maps.push({ pack: m.pack, id: m.id, manifest }); else absent.push(`${m.pack}/${m.id}`)
    }
    const plan = planOriginals(maps, index)
    if (env.MAP_ORIGINALS_HASHES) writeFileSync(env.MAP_ORIGINALS_HASHES, JSON.stringify(hashes))
    say(`${index.files.length} BSPs in ${roots.size} directories; ${plan.entries.filter((e) => e.sha).length} of ${maps.length} maps resolved${absent.length ? `; ${absent.length} not checked out here, left as they are: ${absent.slice(0, 5).join(' ')}` : ''}`)
    process.stdout.write(JSON.stringify(plan))
} else if (cmd === 'todo') {
    const l = todo(json(args[0]), args[1], setup())
    if (l.length) process.stdout.write(l.join('\n') + '\n')
} else if (cmd === 'build') {
    const s = setup(), [planFile, bspDir, store] = args, plan = json(planFile), beside = keys(plan), shas = todo(plan, store, s, beside), jobs = Math.max(1, Number(env.MAP_ORIGINALS_JOBS) || 4)
    const work = env.MAP_ORIGINALS_WORK || mkdtempSync(path.join(os.tmpdir(), 'map-originals-'))
    mkdirSync(work, { recursive: true })
    let bad = 0, n = 0
    // one process per original: a map that exhausts its memory takes down only itself
    const one = (sha) => new Promise((done) => {
        const p = spawn(process.execPath, ['--no-warnings', fileURLToPath(import.meta.url), 'one', sha, path.join(bspDir, `${sha}.bsp`), store, beside.get(sha) ?? ''], { env: { ...env, MAP_ORIGINALS_WORK: work }, stdio: ['ignore', 'inherit', 'inherit'] })
        p.on('close', (code) => { n++; if (code) { bad++; say(`${sha.slice(0, 12)} failed (${n}/${shas.length})`) } done() })
    })
    const queue = [...shas]
    await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, async () => { while (queue.length) await one(queue.shift()) }))
    say(`${shas.length - bad} built, ${bad} failed`)
    process.exitCode = bad ? 1 : 0
} else if (cmd === 'one') {
    const [sha, bsp, store, key] = args, s = forMap(setup(), key), loose = bsp.replace(/\.bsp$/, ''), work = env.MAP_ORIGINALS_WORK
    if (!existsSync(bsp)) { say(`${sha.slice(0, 12)}: ${bsp} is not here`); process.exit(1) }
    if (key && !existsSync(loose)) { say(`${sha.slice(0, 12)}: ${loose} is not here`); process.exit(1) }
    const r = buildOriginal(sha, bsp, store, {
        ...s, contentDirs: [...(key ? [loose] : []), ...s.contentDirs], workDir: path.join(work, 'out'), cacheDir: path.join(work, 'cache'), memKb: Number(env.MAP_ORIGINALS_MEM_KB) || 0,
        texMax: Number(env.MAP_ORIGINALS_TEX_MAX) || 1024, texBudgetMb: Number(env.MAP_ORIGINALS_TEX_BUDGET_MB) || 256,
    })
    if (r.error) say(`${sha.slice(0, 12)}: ${r.error}`)
    else say(`${sha.slice(0, 12)}: ${r.tris} tris, ${r.textured}/${r.materials} materials, ${r.placementsDrawn}/${r.placements} props, ${(r.bytes / 1e6).toFixed(1)} MB`)
    process.exit(r.error ? 1 : 0)
} else { say('plan <config.json> <originals.json> | todo <plan.json> <store> | build <plan.json> <bsp dir> <store>'); process.exit(2) }
