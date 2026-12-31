// Incremental content scan, cheap enough to run every few seconds (setting contentScanSeconds, default 30, 0 = off; the panel's
// scheduler runs `nightly content tick`). One pass lists the weapon files of every pack (name, mtime, size), re-reads only the
// files that changed since the last pass, and takes directories longest-unchecked first, so a pass that runs out of time
// leaves the freshest ones for later. Directories that are not on this box are read over ssh from NIGHTLY_RUNNER_HOST (the
// box the jobs run on), one listing for all of them and one read for the changed files.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import * as S from './store.mjs'
import { parsePacks, parseWeapon, record } from './content-scan.mjs'

const BUDGET_MS = 20_000

export function ensure(db) {
    db.exec('CREATE TABLE IF NOT EXISTS content_scan_dir (game TEXT NOT NULL, dir TEXT NOT NULL, checked_at INTEGER NOT NULL DEFAULT 0, files TEXT NOT NULL DEFAULT \'{}\', error TEXT NOT NULL DEFAULT \'\', PRIMARY KEY (game, dir))')
}

const quote = (s) => `'${String(s).replaceAll("'", `'\\''`)}'`

function ssh(env, script) {
    const key = env.NIGHTLY_RUNNER_KEY
    const args = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', ...(key ? ['-i', key, '-o', 'IdentitiesOnly=yes'] : []), env.NIGHTLY_RUNNER_HOST, script]
    return execFileSync('ssh', args, { encoding: 'utf8', timeout: 30_000, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
}

const local = {
    list(dirs) {
        return dirs.map((dir) => {
            try {
                const wdir = path.join(dir, 'weapons'), files = {}
                for (const f of readdirSync(wdir)) {
                    if (!f.endsWith('.tres')) continue
                    const st = statSync(path.join(wdir, f))
                    files[f] = `${st.mtimeMs} ${st.size}`
                }
                return { files }
            } catch (e) { return { error: e.message } }
        })
    },
    read: (files) => files.map(({ dir, name }) => { try { return readFileSync(path.join(dir, 'weapons', name), 'utf8') } catch { return null } }),
}

const remote = (env) => ({
    list(dirs) {
        const script = dirs.map((dir, i) => `if cd ${quote(path.posix.join(dir, 'weapons'))} 2>/dev/null; then echo "D ${i}"; find . -maxdepth 1 -name '*.tres' -printf '%T@ %s %f\\n'; else echo "E ${i}"; fi`).join('; ')
        const res = dirs.map(() => ({ error: 'no answer' }))
        let cur = null
        for (const line of ssh(env, script).split('\n')) {
            const head = line.match(/^([DE]) (\d+)$/)
            if (head) { cur = head[1] === 'D' ? (res[head[2]] = { files: {} }) : null; if (!cur) res[head[2]] = { error: 'no weapons directory' }; continue }
            const m = cur && line.match(/^([\d.]+) (\d+) \.?\/?(.+)$/)
            if (m) cur.files[m[3]] = `${m[1]} ${m[2]}`
        }
        return res
    },
    read(files) {
        // NUL never occurs in a .tres, so it separates the files.
        const script = files.map(({ dir, name }) => `cat ${quote(path.posix.join(dir, 'weapons', name))} 2>/dev/null; printf '\\0'`).join('; ')
        const parts = ssh(env, script).split('\0')
        return files.map((_, i) => parts[i] || null)
    },
})

/** One pass. `io` overrides the file access (tests). Returns { dirs, changed, stats, pending, log }. */
export function tick(db, { env = process.env, now = () => Date.now(), budgetMs = BUDGET_MS, io } = {}) {
    const out = { dirs: 0, changed: 0, stats: 0, pending: 0, log: [] }
    const spec = S.getSetting(db, 'contentWeaponPacks')
    if (!spec) return out
    ensure(db)
    const start = now()
    const get = db.prepare('SELECT checked_at, files, error FROM content_scan_dir WHERE game = ? AND dir = ?')
    const put = db.prepare('INSERT INTO content_scan_dir (game, dir, checked_at, files, error) VALUES (?,?,?,?,?) ON CONFLICT(game, dir) DO UPDATE SET checked_at = excluded.checked_at, files = excluded.files, error = excluded.error')
    const packs = parsePacks(spec)
        .map((p) => { const row = get.get(p.game, p.dir); return { ...p, checkedAt: row?.checked_at ?? 0, seen: JSON.parse(row?.files ?? '{}'), lastError: row?.error ?? '' } })
        .sort((a, b) => a.checkedAt - b.checkedAt)

    const source = (p) => io ?? (env.NIGHTLY_RUNNER_HOST && !existsSync(p.dir) ? remote(env) : local)
    const groups = new Map()
    for (const p of packs) {
        const s = source(p)
        const key = s === local || s === io ? s : 'remote'
        if (!groups.has(key)) groups.set(key, { io: s, packs: [] })
        groups.get(key).packs.push(p)
    }
    for (const g of groups.values()) {
        let listed
        try { listed = g.io.list(g.packs.map((p) => p.dir)) } catch (e) { listed = g.packs.map(() => ({ error: (e.stderr || e.message).toString().trim().split('\n').pop() })) }
        g.packs.forEach((p, i) => { p.io = g.io; p.listed = listed[i] })
    }

    for (const p of packs) {
        if (now() - start > budgetMs) { out.pending++; continue }
        const fail = (error) => {
            if (error !== p.lastError) out.log.push(`content: ${p.game} ${p.dir}: ${error}`)   // once per new error, not every pass
            put.run(p.game, p.dir, now(), JSON.stringify(p.seen), error)
        }
        if (p.listed.error) { fail(p.listed.error); continue }
        const names = Object.keys(p.listed.files).filter((f) => p.seen[f] !== p.listed.files[f])
        let texts = []
        try { if (names.length) texts = p.io.read(names.map((name) => ({ dir: p.dir, name }))) } catch (e) { fail(e.message); continue }
        const files = {}
        for (const f of Object.keys(p.listed.files)) if (p.seen[f] === p.listed.files[f]) files[f] = p.seen[f]
        let stats = 0
        names.forEach((name, i) => {
            if (texts[i] === null) return   // unreadable or gone: not marked as seen, so the next pass tries again
            const w = parseWeapon(texts[i])
            if (w) stats += record(db, p.game, w, new Date(now()))
            files[name] = p.listed.files[name]
        })
        put.run(p.game, p.dir, now(), JSON.stringify(files), '')
        out.dirs++
        out.changed += names.length
        out.stats += stats
        if (names.length) out.log.push(`content: ${p.game}: ${names.length} changed file(s), ${stats} stats`)
    }
    return out
}
