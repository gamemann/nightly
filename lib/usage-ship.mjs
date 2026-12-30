// Count transcripts on one host, ship only the counted rows (ids and numbers, no message text) to the host
// that owns the Nightly DB. `usage export` prints JSON lines, `usage import` upserts them idempotently.
import * as S from './store.mjs'
import { MSG_COLS, TOOL_COLS, EVENT_COLS, TASK_COLS, ensure, chConfigFrom, pushToCh } from './usage-store.mjs'

const TABLES = { usage_message: MSG_COLS, usage_tool: TOOL_COLS, usage_event: EVENT_COLS, usage_task: TASK_COLS }
const KEYS = { usage_message: 'msg_key', usage_tool: 'tool_use_id', usage_event: 'event_key', usage_task: 'task_key' }

/** --since: an ISO date (rows written after it), an integer row version (what a previous export reported), or absent/0 = all. */
export function sinceVer(since) {
    if (since === undefined || since === null || since === '' || since === true) return 0
    if (/^\d+$/.test(String(since))) return Number(since)
    const ms = Date.parse(String(since))
    if (!Number.isFinite(ms)) throw new Error(`bad --since "${since}" (ISO date or row version)`)
    return ms * 1000   // ingest versions are epoch-ms * 1000 + a counter
}

/** Rows with ver > since as JSON lines, then one {"t":"wm","ver":N} line: the watermark to pass next time. */
export function exportLines(db, since) {
    ensure(db)
    const lines = []
    let wm = sinceVer(since)
    const from = wm
    for (const [t, cols] of Object.entries(TABLES)) {
        for (const r of db.prepare(`SELECT ${cols.join(',')} FROM ${t} WHERE ver > ? ORDER BY ver`).iterate(from)) {
            lines.push(JSON.stringify({ t, r }))
            if (r.ver > wm) wm = r.ver
        }
    }
    // Small and not versioned: always sent whole, so a spawn linked to its agent later still arrives.
    for (const r of db.prepare('SELECT session_id, agent_id, agent_type, provider FROM usage_agent').iterate()) lines.push(JSON.stringify({ t: 'usage_agent', r }))
    lines.push(JSON.stringify({ t: 'wm', ver: wm }))
    return lines
}

/** Upsert exported lines. Same key twice = one row; an unchanged row keeps its ver so it is not re-sent to ClickHouse. */
export async function importLines(db, text, { ch = true, fetchImpl, now = Date.now() } = {}) {
    ensure(db)
    const maxVer = Math.max(...Object.keys(TABLES).map((t) => db.prepare(`SELECT COALESCE(MAX(ver),0) v FROM ${t}`).get().v))
    let next = Math.max(now * 1000, maxVer + 1)
    const st = { messages: 0, tools: 0, events: 0, tasks: 0, skipped: 0, agents: 0, wm: 0, ch: null, chError: null }
    const put = {}
    for (const [t, cols] of Object.entries(TABLES)) put[t] = db.prepare(`INSERT OR REPLACE INTO ${t} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
    const get = {}
    for (const t of Object.keys(TABLES)) get[t] = db.prepare(`SELECT * FROM ${t} WHERE ${KEYS[t]} = ?`)
    const putA = db.prepare('INSERT OR REPLACE INTO usage_agent (session_id, agent_id, agent_type, provider) VALUES (?,?,?,?)')
    db.exec('BEGIN')
    try {
        for (const line of text.split('\n')) {
            if (!line.trim()) continue
            const o = JSON.parse(line)
            if (o.t === 'wm') { st.wm = Math.max(st.wm, o.ver); continue }
            if (o.t === 'usage_agent') { putA.run(o.r.session_id, o.r.agent_id, o.r.agent_type, o.r.provider ?? 'claude-code'); st.agents++; continue }
            const cols = TABLES[o.t]
            if (!cols) throw new Error(`unknown table "${o.t}"`)
            const old = get[o.t].get(o.r[KEYS[o.t]])
            if (old && cols.every((c) => c === 'ver' || String(old[c]) === String(o.r[c]))) { st.skipped++; continue }
            put[o.t].run(...cols.map((c) => (c === 'ver' ? next++ : o.r[c] ?? (c === 'provider' ? 'claude-code' : c === 'usage_available' ? 1 : null))))
            st[{ usage_message: 'messages', usage_tool: 'tools', usage_event: 'events', usage_task: 'tasks' }[o.t]]++
        }
        db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }
    if (ch) {
        const cfg = chConfigFrom(db)
        if (cfg.enabled) { try { st.ch = await pushToCh(db, cfg, { fetchImpl }) } catch (e) { st.chError = e.message } }
    }
    S.setSetting(db, 'usageLastIngestAt', new Date(now).toISOString())
    return st
}
