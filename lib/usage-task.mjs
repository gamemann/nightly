// How long each kind of agent task takes: typing a subagent's spawn description, the map/item key, and the active-minutes
// maths. Pure (no node imports), shared by the ingest (CLI) and the panel. Only the description, the type, the key and
// numbers come out of here; prompt text is read to find a key and dropped.

export const TASK_TYPES = ['map RSI', 'weapon animation', 'avatar animation', 'model/texture work', 'converter', 'other']
export const DESCRIPTION_MAX = 200
export const IDLE_GAP_MIN = 10          // a silent gap longer than this is not work (usageIdleGapMin; 0 = keep every gap)

const MAP_NAME = /(?<![a-z0-9_])(?:surf|zm|ze|de|cs|dm|cp|rp|awp|fy|kz|bhop|mg|gg|jb|ba|ttt|ctf|koth|zs)_[a-z0-9]+(?:_[a-z0-9]+)*(?![a-z0-9_(]|\.(?:gd|py|sh|mjs|tscn))/i
const ITEM_ID = /\b(?:nightly\s+(?:item\s+)?|item\s+)\[?([a-z][a-z0-9]*(?:-[a-z0-9]+)+-\d+)\b/i
const ANIM = /anim|\bpose|reload|bolt[- ]cycle|\bgrip|\brig(ging)?\b|gesture|emote|view ?models?|first[- ]person|weapon (loop|polish)/i
const WEAPON = /weapon|\bgun\b|rifle|pistol|sniper|marksman|revolver|shotgun|\bsmg\b|grenade|knife|bolt|reload|view ?models?/i
const AVATAR = /avatar|character|player|\bhands?\b|\barms?\b|\bbod(y|ies)\b|monster|zombie|witch|emote|gesture|third[- ]person|\bleg\b/i
const MODEL = /model|mesh|textur|material|low[- ]?poly|geometry|\bart\b|\bskins?\b|sprite|attachment/i
const MAP = /\bmaps?\b.*\b(refill|rsi|originals?|regen|polish|pass)\b|\b(refill|rsi|regen|polish)\b.*\bmaps?\b/i

export function taskType(description) {
    const d = String(description || '')
    if (/\bconvert(er|ing|ed|s)?\b/i.test(d)) return 'converter'
    if (MAP.test(d)) return 'map RSI'
    if (ANIM.test(d)) {
        if (/third[- ]person|avatar|emote|gesture/i.test(d)) return 'avatar animation'
        if (WEAPON.test(d)) return 'weapon animation'
        if (AVATAR.test(d)) return 'avatar animation'
    }
    if (MODEL.test(d)) return 'model/texture work'
    if (MAP_NAME.test(d)) return 'map RSI'
    return 'other'
}

/** The map or Nightly item a task is about, or ''. Map names only count for map-like work; an item id counts for any. */
export function itemKey(description, prompt = '', type = taskType(description)) {
    const d = String(description || ''), p = String(prompt || '')
    const after = /^map refill\b[^:]*:\s*([a-z0-9][a-z0-9_-]*)/i.exec(d)
    if (after) return after[1].toLowerCase().slice(0, 80)
    const mapish = type === 'map RSI' || type === 'converter' || type === 'model/texture work'
    const m = MAP_NAME.exec(d) || (mapish ? MAP_NAME.exec(p) : null)
    if (m) return m[0].toLowerCase().slice(0, 80)
    const i = ITEM_ID.exec(d) || ITEM_ID.exec(p)
    return i ? i[1].toLowerCase().slice(0, 80) : ''
}

/**
 * GPU/heavy queue waits seen in one transcript chunk, from the tool results: [[result time ms, seconds], ...].
 * `heavy` prints "heavy: <lane>/<slot> acquired after Ns"; the same line read again (a polled log) counts once.
 */
export function queueWaits(lines) {
    const seen = new Set(), out = []
    for (const raw of lines) {
        if (!raw.includes('acquired after')) continue
        let o
        try { o = JSON.parse(raw) } catch { continue }
        const ts = Date.parse(o?.timestamp)
        if (o?.type !== 'user' || !Array.isArray(o.message?.content) || !Number.isFinite(ts)) continue
        for (const b of o.message.content) {
            if (b?.type !== 'tool_result') continue
            const text = typeof b.content === 'string' ? b.content : (Array.isArray(b.content) ? b.content : []).map((c) => c?.text || '').join('\n')
            for (const m of text.matchAll(/^heavy: (\S+) acquired after (\d+)s/gm)) {
                if (seen.has(m[0])) continue
                seen.add(m[0])
                out.push([ts, Number(m[2])])
            }
        }
    }
    return out
}

/** Queue waits [[end ms, seconds]] as merged, sorted [start, end] windows. */
function waitWindows(waits) {
    const merged = []
    for (const [a, b] of waits.map(([end, s]) => [end - s * 1000, end]).sort((x, y) => x[0] - y[0])) {
        const last = merged[merged.length - 1]
        if (last && a <= last[1]) last[1] = Math.max(last[1], b)
        else merged.push([a, b])
    }
    return merged
}

/** Milliseconds of the span [a, b] that fall inside the windows. */
const waited = (a, b, windows) => windows.reduce((n, [x, y]) => n + Math.max(0, Math.min(b, y) - Math.max(a, x)), 0)

/**
 * Active milliseconds of one agent. messages: [{ts, idle}] in any order. A gap between two messages is left out when the
 * earlier one only waited (idle) or the gap is longer than gapMs; queue waits are then cut out of what is left.
 * taskReport does the same sum inside sqlite; this is the reference the tests compare it with.
 */
export function activeMs(messages, waits = [], gapMs = IDLE_GAP_MIN * 60_000) {
    const m = [...messages].sort((a, b) => a.ts - b.ts)
    const windows = waitWindows(waits)
    let total = 0
    for (let i = 1; i < m.length; i++) {
        const d = m[i].ts - m[i - 1].ts
        if (!Number(m[i - 1].idle) && (!gapMs || d <= gapMs)) total += d - waited(m[i - 1].ts, m[i].ts, windows)
    }
    return total
}

/** Nearest-rank percentile of an unsorted list (0 when empty). p90 is where the slowest 10% starts. */
export function percentile(values, p) {
    if (!values.length) return 0
    const s = [...values].sort((a, b) => a - b)
    return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]
}

/** tasks: [{type, key, minutes}] -> one row per task type (all of TASK_TYPES) and one per map/item key. */
export function summarize(tasks) {
    const types = TASK_TYPES.map((type) => {
        const v = tasks.filter((t) => t.type === type).map((t) => t.minutes)
        return { type, count: v.length, median: median(v), p90: percentile(v, 90), total: v.reduce((a, b) => a + b, 0) }
    })
    const by = new Map()
    for (const t of tasks) {
        if (!t.key) continue
        const r = by.get(t.key + '\0' + t.type) ?? { key: t.key, type: t.type, count: 0, total: 0 }
        r.count++
        r.total += t.minutes
        by.set(t.key + '\0' + t.type, r)
    }
    return { types, items: [...by.values()].sort((a, b) => b.total - a.total) }
}

function median(values) {
    if (!values.length) return 0
    const s = [...values].sort((a, b) => a - b), mid = s.length >> 1
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

// Every task agent's messages paired with the one before. CROSS JOIN pins the order (tasks outside, the covering index
// usage_message(session_id, agent_id, ts, idle) inside), so no message row is read and nothing is sorted twice.
const paired = (where = '') => `SELECT t.session_id AS session_id, t.agent_id AS agent_id, t.waits AS waits, m.ts AS ts,
    LAG(m.ts) OVER w AS prev, LAG(m.idle) OVER w AS previdle
    FROM usage_task t CROSS JOIN usage_message m ON m.session_id = t.session_id AND m.agent_id = t.agent_id ${where}
    WINDOW w AS (PARTITION BY t.session_id, t.agent_id ORDER BY m.ts)`

/**
 * The whole report over a backend {q(sql)} on the sqlite copy. Tasks newest first. since: ms, 0 = all.
 * The sums run inside sqlite: handing every message of every task to JavaScript took a minute at 400k messages.
 */
export async function taskReport(be, { since = 0, idleGapMin = IDLE_GAP_MIN } = {}) {
    const from = Math.max(0, Math.trunc(Number(since) || 0))
    const gapMs = Math.max(0, Math.trunc(Number(idleGapMin) * 60_000) || 0)
    const counted = `previdle = 0${gapMs ? ` AND ts - prev <= ${gapMs}` : ''}`
    const meta = await be.q('SELECT session_id, agent_id, description, task_type, item_key, waits FROM usage_task')
    const sums = await be.q(`SELECT session_id, agent_id, MIN(ts) AS started, SUM(CASE WHEN ${counted} THEN ts - prev ELSE 0 END) AS ms
        FROM (${paired()}) GROUP BY session_id, agent_id`)
    // Only the few spans that touch a queue wait come out as rows; the wait is cut off them here.
    const overlapping = await be.q(`SELECT session_id, agent_id, prev, ts FROM (${paired("WHERE t.waits <> '[]'")})
        WHERE ${counted} AND EXISTS (SELECT 1 FROM json_each(waits) j
            WHERE ts > json_extract(j.value, '$[0]') - json_extract(j.value, '$[1]') * 1000 AND prev < json_extract(j.value, '$[0]'))`)
    const byAgent = new Map(meta.map((r) => [r.session_id + '/' + r.agent_id, r]))
    const cut = new Map()
    for (const s of overlapping) {
        const k = s.session_id + '/' + s.agent_id
        let c = cut.get(k)
        if (!c) cut.set(k, c = { windows: waitWindows(JSON.parse(byAgent.get(k)?.waits || '[]')), ms: 0 })
        c.ms += waited(Number(s.prev), Number(s.ts), c.windows)
    }
    const tasks = []
    for (const s of sums) {
        const k = s.session_id + '/' + s.agent_id, a = byAgent.get(k), started = Number(s.started)
        if (!a || started < from) continue
        tasks.push({ agent: a.agent_id, started, description: a.description, type: a.task_type, key: a.item_key, minutes: (Number(s.ms) - (cut.get(k)?.ms ?? 0)) / 60_000 })
    }
    tasks.sort((a, b) => b.started - a.started)
    return { ...summarize(tasks), tasks }
}
