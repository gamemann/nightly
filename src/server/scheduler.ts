import { execFile } from 'node:child_process'
import path from 'node:path'
import { db } from './db'

// The built-in scheduler: while the panel runs, `bin/nightly tick` runs at the top of every
// minute, so no crontab entry is needed. tick is a separate process on purpose -- it reads the
// database with node:sqlite, which must never be opened inside this process (see db.ts and
// CLAUDE.md) -- and it claims each schedule's minute atomically, so a crontab ticking as well
// is harmless. Runs it starts are detached: restarting the panel does not stop them.
const g = globalThis as unknown as { nightlyScheduler?: NodeJS.Timeout; nightlyContentScan?: NodeJS.Timeout }

let ticking = false

function tick() {
    if (ticking) return   // a tick that outlives its minute is not stacked on
    ticking = true
    const bin = path.join(/*turbopackIgnore: true*/ process.cwd(), 'bin', 'nightly')
    execFile(bin, ['tick'], { timeout: 50_000, env: { ...process.env, NIGHTLY_TICK_SOURCE: 'panel' } }, (err, stdout, stderr) => {
        ticking = false
        if (stdout.trim()) console.log(`[scheduler] ${stdout.trim()}`)
        if (err) console.error(`[scheduler] tick failed: ${(stderr || err.message).trim()}`)
    })
}

// The content scan runs more often than the minute tick (setting contentScanSeconds, default 30, 0 = off), so it has its own
// timer. `content tick` only re-reads files that changed (lib/content-watch.mjs) and makes no Run record. The next pass is
// timed from the end of this one, so passes never stack.
function contentScan() {
    const again = (seconds: number) => { g.nightlyContentScan = setTimeout(contentScan, seconds * 1000) }
    db.setting.findMany({ where: { key: { in: ['contentScanSeconds', 'contentWeaponPacks'] } } }).then((rows) => {
        const get = (k: string) => rows.find((r) => r.key === k)?.value
        const n = Number(get('contentScanSeconds') || 30)
        const every = Number.isFinite(n) && n >= 0 ? n : 30
        if (every === 0 || !get('contentWeaponPacks')) return again(60)   // off or nothing to read: look again later
        const bin = path.join(/*turbopackIgnore: true*/ process.cwd(), 'bin', 'nightly')
        execFile(bin, ['content', 'tick'], { timeout: 120_000 }, (err, stdout, stderr) => {
            if (stdout.trim()) console.log(`[scheduler] ${stdout.trim()}`)
            if (err) console.error(`[scheduler] content scan failed: ${(stderr || err.message).trim()}`)
            again(every)
        })
    }).catch((e: Error) => { console.error(`[scheduler] content scan: ${e.message}`); again(60) })
}

export function startScheduler() {
    if (g.nightlyScheduler) return   // dev reloads re-run module code; one ticker per process
    const schedule = () => {
        // A couple of seconds past the minute, so the clock has clearly entered it.
        const wait = 60_000 - (Date.now() % 60_000) + 2_000
        g.nightlyScheduler = setTimeout(() => { tick(); schedule() }, wait)
    }
    schedule()
    contentScan()
    console.log('[scheduler] built in: schedules are checked every minute while the panel runs (NIGHTLY_SCHEDULER=off to disable)')
}
