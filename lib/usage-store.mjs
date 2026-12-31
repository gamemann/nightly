// USAGE tab, the database side (CLI, node:sqlite). The panel only READS these tables (through Prisma raw SQL); every write is here.
// Tables hold counts, ids and names, never message text. SQLite is the local copy (and the tab's fallback); ClickHouse, when
// configured, mirrors the same rows (usage-ch.mjs) with the same column names. Every row carries the provider that produced it,
// and usage_available = 0 marks messages from a provider (or session) that did not report token usage.
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs'
import os from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import * as S from './store.mjs'
import { parseOpenCodeDb, parseTranscript } from './usage-parse.mjs'
import { DESCRIPTION_MAX, IDLE_GAP_MIN, itemKey, queueWaits, taskType } from './usage-task.mjs'
import { parsePrices } from './usage-price.mjs'
import { CH_TABLES, chCall, chConfig, chInsert } from './usage-ch.mjs'
import { ALL_PROVIDERS, DEFAULT_PROVIDER, normProvider, parseDirEntry, providerOf } from './providers.mjs'

const expand = (d) => (d === '~' || d.startsWith('~/') ? path.join(os.homedir(), d.slice(1)) : d)

export const MSG_COLS = ['msg_key', 'ts', 'session_id', 'agent_id', 'agent_type', 'sidechain', 'project', 'branch', 'model', 'provider', 'usage_available', 'input', 'output', 'cache_read', 'cache_5m', 'cache_1h', 'thinking', 'tools', 'stop_reason', 'request_id', 'skill', 'idle', 'ver']
export const TOOL_COLS = ['tool_use_id', 'ts', 'session_id', 'agent_id', 'agent_type', 'project', 'model', 'provider', 'usage_available', 'tool', 'sig', 'result_tokens', 'is_error', 'skill', 'ver']
export const EVENT_COLS = ['event_key', 'ts', 'kind', 'session_id', 'agent_id', 'project', 'provider', 'ver']
export const TASK_COLS = ['task_key', 'session_id', 'agent_id', 'provider', 'description', 'task_type', 'item_key', 'waits', 'ver']
const COLS = { usage_message: MSG_COLS, usage_tool: TOOL_COLS, usage_event: EVENT_COLS }

/** Settings with their defaults. 0 means unlimited/off where it makes sense; nothing is capped silently. */
export const SETTINGS = {
    usageDirs: '',                  // transcript directories, one per line or comma separated (~ allowed, optional provider=dir); blank = each provider's default
    usageProjectMode: 'basename',   // project label: basename | hash | none (hash and none redact the repository name)
    usageAutoIngestMinutes: 0,      // `nightly tick` ingests when the last ingest is older than this many minutes; 0 = only by hand
    usagePollMin: 8,                // the same tool call (same input) repeated this many times in one agent counts as a polling loop
    usageBigResultTokens: 8000,     // a tool result this large (estimated tokens) is listed as a big context
    usageChBatch: 5000,             // rows per ClickHouse insert
    usageIdleGapMin: IDLE_GAP_MIN,  // task times leave out silent gaps longer than this many minutes; 0 = keep all
}
export const setting = (db, k) => {
    const v = S.getSetting(db, k)
    if (typeof SETTINGS[k] !== 'number') return v === null || v === '' ? SETTINGS[k] : v
    const n = v === null || v === '' ? SETTINGS[k] : Number(v)
    if (!Number.isFinite(n) || n < 0) throw new Error(`setting ${k} must be a number >= 0, got "${v}"`)
    return n
}
export const prices = (db) => parsePrices(S.getSetting(db, 'usagePrices'))
export const chConfigFrom = (db) => chConfig((k) => S.getSetting(db, k))

function rawDirSetting(db, env = process.env) {
    return S.getSetting(db, 'usageDirs') || env.NIGHTLY_USAGE_DIRS || ''
}
function splitDirs(raw) {
    return raw.split(/[\n,]/).map((s) => s.trim()).filter(Boolean)
}

/** Expanded directories, without provider prefixes (kept for callers/tests that only want paths). */
export function dirs(db, env = process.env) {
    const list = splitDirs(rawDirSetting(db, env)).map((s) => expand(parseDirEntry(s)?.dir ?? s))
    return list.length ? list : [path.join(os.homedir(), '.claude', 'projects')]
}

/** [{ provider, dir }] to scan: configured roots, else every known provider's default roots that exist. */
export function targets(db, env = process.env) {
    const raw = rawDirSetting(db, env)
    const list = splitDirs(raw).map((s) => parseDirEntry(s)).filter(Boolean).map((e) => ({ provider: e.provider, dir: expand(e.dir) }))
    if (list.length) return list
    const out = []
    for (const p of ALL_PROVIDERS) for (const r of p.usageRoots) {
        const d = expand(r)
        if (existsSync(d)) out.push({ provider: p.id, dir: d })
    }
    return out.length ? out : [{ provider: DEFAULT_PROVIDER, dir: path.join(os.homedir(), '.claude', 'projects') }]
}

/** Additive column migrations for usage tables created before provider tracking existed. */
function addMissing(db, table, cols) {
    const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((r) => r.name))
    for (const [name, def] of cols) if (!have.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`)
}

export function ensure(db) {
    db.exec(`
CREATE TABLE IF NOT EXISTS usage_message (msg_key TEXT PRIMARY KEY, ts INTEGER NOT NULL, session_id TEXT NOT NULL DEFAULT '', agent_id TEXT NOT NULL DEFAULT '', agent_type TEXT NOT NULL DEFAULT 'main',
  sidechain INTEGER NOT NULL DEFAULT 0, project TEXT NOT NULL DEFAULT '', branch TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', provider TEXT NOT NULL DEFAULT '${DEFAULT_PROVIDER}', usage_available INTEGER NOT NULL DEFAULT 1,
  input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0,
  cache_read INTEGER NOT NULL DEFAULT 0, cache_5m INTEGER NOT NULL DEFAULT 0, cache_1h INTEGER NOT NULL DEFAULT 0, thinking INTEGER NOT NULL DEFAULT 0, tools TEXT NOT NULL DEFAULT '[]',
  stop_reason TEXT NOT NULL DEFAULT '', request_id TEXT NOT NULL DEFAULT '', skill TEXT NOT NULL DEFAULT '', idle INTEGER NOT NULL DEFAULT 0, ver INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS usage_message_ts ON usage_message (ts);
-- Covers the task time sums (lib/usage-task.mjs) and every lookup by session.
CREATE INDEX IF NOT EXISTS usage_message_agent ON usage_message (session_id, agent_id, ts, idle);
DROP INDEX IF EXISTS usage_message_session;
CREATE INDEX IF NOT EXISTS usage_message_ver ON usage_message (ver);
CREATE TABLE IF NOT EXISTS usage_tool (tool_use_id TEXT PRIMARY KEY, ts INTEGER NOT NULL, session_id TEXT NOT NULL DEFAULT '', agent_id TEXT NOT NULL DEFAULT '', agent_type TEXT NOT NULL DEFAULT 'main',
  project TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', provider TEXT NOT NULL DEFAULT '${DEFAULT_PROVIDER}', usage_available INTEGER NOT NULL DEFAULT 1, tool TEXT NOT NULL DEFAULT '', sig TEXT NOT NULL DEFAULT '', result_tokens INTEGER NOT NULL DEFAULT 0, is_error INTEGER NOT NULL DEFAULT 0,
  skill TEXT NOT NULL DEFAULT '', ver INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS usage_tool_ts ON usage_tool (ts);
CREATE INDEX IF NOT EXISTS usage_tool_session ON usage_tool (session_id);
CREATE INDEX IF NOT EXISTS usage_tool_ver ON usage_tool (ver);
CREATE TABLE IF NOT EXISTS usage_event (event_key TEXT PRIMARY KEY, ts INTEGER NOT NULL, kind TEXT NOT NULL, session_id TEXT NOT NULL DEFAULT '', agent_id TEXT NOT NULL DEFAULT '', project TEXT NOT NULL DEFAULT '', provider TEXT NOT NULL DEFAULT '${DEFAULT_PROVIDER}', ver INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS usage_event_ver ON usage_event (ver);
CREATE TABLE IF NOT EXISTS usage_agent (session_id TEXT NOT NULL, agent_id TEXT NOT NULL, agent_type TEXT NOT NULL, provider TEXT NOT NULL DEFAULT '${DEFAULT_PROVIDER}', PRIMARY KEY (session_id, agent_id));
CREATE TABLE IF NOT EXISTS usage_spawn (tool_use_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, subagent_type TEXT NOT NULL, agent_id TEXT NOT NULL DEFAULT '', provider TEXT NOT NULL DEFAULT '${DEFAULT_PROVIDER}');
CREATE TABLE IF NOT EXISTS usage_task (task_key TEXT PRIMARY KEY, session_id TEXT NOT NULL, agent_id TEXT NOT NULL, provider TEXT NOT NULL DEFAULT '${DEFAULT_PROVIDER}', description TEXT NOT NULL, task_type TEXT NOT NULL,
  item_key TEXT NOT NULL DEFAULT '', waits TEXT NOT NULL DEFAULT '[]', ver INTEGER NOT NULL DEFAULT 0, size INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS usage_file (path TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime_ms INTEGER NOT NULL, offset INTEGER NOT NULL, state TEXT NOT NULL DEFAULT '{}');`)
    addMissing(db, 'usage_message', [['provider', `TEXT NOT NULL DEFAULT '${DEFAULT_PROVIDER}'`], ['usage_available', 'INTEGER NOT NULL DEFAULT 1']])
    addMissing(db, 'usage_tool', [['provider', `TEXT NOT NULL DEFAULT '${DEFAULT_PROVIDER}'`], ['usage_available', 'INTEGER NOT NULL DEFAULT 1']])
    addMissing(db, 'usage_event', [['provider', `TEXT NOT NULL DEFAULT '${DEFAULT_PROVIDER}'`]])
    addMissing(db, 'usage_agent', [['provider', `TEXT NOT NULL DEFAULT '${DEFAULT_PROVIDER}'`]])
    addMissing(db, 'usage_spawn', [['provider', `TEXT NOT NULL DEFAULT '${DEFAULT_PROVIDER}'`]])
    addMissing(db, 'usage_task', [['provider', `TEXT NOT NULL DEFAULT '${DEFAULT_PROVIDER}'`]])
    // Covering indexes (after the column migrations): the Usage tab's sums group by (provider, model), its repeat finder by (session, agent, tool, input).
    db.exec(`CREATE INDEX IF NOT EXISTS usage_message_sum ON usage_message (provider, model, ts, input, output, cache_read, cache_5m, cache_1h, thinking, usage_available, idle, sidechain);
        CREATE INDEX IF NOT EXISTS usage_tool_sig ON usage_tool (session_id, agent_id, tool, sig, ts);
        DROP INDEX IF EXISTS usage_message_provider;`)
}

/** Claude Code transcript files under one projects dir: main sessions first, then subagent files. */
export function discoverClaude(dir) {
    const main = [], side = []
    const ls = (p) => { try { return readdirSync(p, { withFileTypes: true }) } catch { return null } }
    const top = ls(dir)
    if (!top) return { main, side, unreadable: 1 }
    let unreadable = 0
    for (const proj of top) {
        if (!proj.isDirectory()) continue
        const pd = path.join(dir, proj.name), fallback = proj.name.replace(/^-+/, '').split('-').pop() || proj.name
        const ents = ls(pd)
        if (!ents) { unreadable++; continue }
        for (const e of ents) {
            if (e.isFile() && e.name.endsWith('.jsonl')) main.push({ file: path.join(pd, e.name), sessionId: e.name.slice(0, -6), agentId: '', sidechain: false, fallback, provider: DEFAULT_PROVIDER })
            else if (e.isDirectory()) {
                const sd = path.join(pd, e.name, 'subagents'), subs = ls(sd)
                for (const s of subs ?? []) {
                    if (!s.isFile() || !s.name.endsWith('.jsonl')) continue
                    let agentType = ''
                    try { agentType = String(JSON.parse(readFileSync(path.join(sd, s.name.slice(0, -6) + '.meta.json'), 'utf8')).agentType || '') } catch { /* no meta: learned from the spawning call */ }
                    side.push({ file: path.join(sd, s.name), sessionId: e.name, agentId: s.name.replace(/^agent-/, '').slice(0, -6), sidechain: true, agentType, fallback, provider: DEFAULT_PROVIDER })
                }
            }
        }
    }
    return { main, side, unreadable }
}

/** OpenAI/Codex JSONL session files under ~/.codex/sessions, recursively. */
export function discoverOpenAi(dir) {
    const main = []
    let unreadable = 0
    const walk = (d, depth = 0) => {
        if (depth > 6) return
        let ents
        try { ents = readdirSync(d, { withFileTypes: true }) } catch { unreadable++; return }
        for (const e of ents) {
            const p = path.join(d, e.name)
            if (e.isDirectory()) walk(p, depth + 1)
            else if (e.isFile() && e.name.endsWith('.jsonl')) {
                const m = /([0-9a-f]{8}-[0-9a-f-]{27,})\.jsonl$/i.exec(e.name)
                const sessionId = m ? m[1] : e.name.replace(/\.jsonl$/, '')
                main.push({ file: p, sessionId, agentId: '', sidechain: false, fallback: '', provider: 'openai' })
            }
        }
    }
    walk(dir)
    return { main, side: [], unreadable }
}

/** OpenCode storage message files: <root>[/storage]/message/<sessionID>/<msgID>.json. */
export function discoverOpenCode(dir) {
    const main = []
    let unreadable = 0
    const dbFile = path.join(dir, 'opencode.db')
    const hasDb = existsSync(dbFile)
    if (hasDb) main.push({ file: dbFile, sessionId: '', agentId: '', sidechain: false, fallback: '', provider: 'opencode', kind: 'opencode-db' })
    // Without a storage tree there is nothing else to read; walking the data directory would only find config files.
    if (hasDb && !existsSync(path.join(dir, 'storage', 'message'))) return { main, side: [], unreadable }
    const ls = (p) => { try { return readdirSync(p, { withFileTypes: true }) } catch { unreadable++; return [] } }
    let msgRoot = path.join(dir, 'storage', 'message')
    if (!existsSync(msgRoot)) {
        if (existsSync(path.join(dir, 'message'))) msgRoot = path.join(dir, 'message')
        else msgRoot = dir
    }
    const entries = ls(msgRoot)
    if (!entries.length && !existsSync(msgRoot)) return { main, side: [], unreadable: 1 }
    const addMsgDir = (sd, sessionId) => {
        for (const f of ls(sd)) {
            if (!f.isFile() || !f.name.endsWith('.json')) continue
            main.push({ file: path.join(sd, f.name), sessionId, agentId: '', sidechain: false, fallback: '', provider: 'opencode' })
        }
    }
    // A single message directory (pointed directly at storage/message/<session> or a temp test dir) may hold *.json directly.
    const direct = entries.filter((e) => e.isFile() && e.name.endsWith('.json'))
    if (direct.length) {
        const sid = path.basename(msgRoot)
        for (const f of direct) main.push({ file: path.join(msgRoot, f.name), sessionId: sid, agentId: '', sidechain: false, fallback: '', provider: 'opencode' })
        if (!entries.some((e) => e.isDirectory())) return { main, side: [], unreadable }
    }
    for (const e of entries) {
        if (e.isDirectory()) addMsgDir(path.join(msgRoot, e.name), e.name)
    }
    return { main, side: [], unreadable }
}

/** Gemini CLI and Qwen Code: every *.jsonl / *.json under a `chats` directory; a file one level deeper is a subagent of the session it sits in. */
export function discoverChats(dir, provider) {
    const main = [], side = []
    let unreadable = 0
    // Gemini CLI names its per-project folders; ~/.gemini/projects.json maps them back to the directory.
    const names = new Map()
    try { for (const [cwd, name] of Object.entries(JSON.parse(readFileSync(path.join(dir, '..', 'projects.json'), 'utf8')).projects ?? {})) names.set(name, path.basename(cwd)) } catch { /* none */ }
    const walk = (d, project, session, depth) => {
        if (depth > 6) return
        let ents
        try { ents = readdirSync(d, { withFileTypes: true }) } catch { unreadable++; return }
        const inChats = path.basename(d) === 'chats'
        for (const e of ents) {
            const p = path.join(d, e.name)
            if (e.isDirectory()) walk(p, e.name === 'chats' ? path.basename(d) : project, inChats ? e.name : session, depth + 1)
            else if (e.isFile() && /\.jsonl?$/.test(e.name) && (inChats || session)) {
                const id = e.name.replace(/\.jsonl?$/, '')
                const file = { file: p, sessionId: session || id, agentId: session ? id : '', sidechain: !!session, fallback: names.get(project) || project, provider }
                ;(session ? side : main).push(file)
            }
        }
    }
    walk(dir, '', '', 0)
    return { main, side, unreadable }
}

/** Provider-aware discovery. Keeps the Claude signature: { main, side, unreadable }. */
export function discover(dir, provider = DEFAULT_PROVIDER) {
    const pid = normProvider(provider)
    if (pid === 'claude-code') return discoverClaude(dir)
    if (pid === 'openai') return discoverOpenAi(dir)
    if (pid === 'opencode') return discoverOpenCode(dir)
    if (pid === 'gemini' || pid === 'qwen') return discoverChats(dir, pid)
    const c = discoverClaude(dir)
    return { main: c.main.map((f) => ({ ...f, provider: pid })), side: c.side.map((f) => ({ ...f, provider: pid })), unreadable: c.unreadable }
}

const same = (a, b, cols) => cols.every((c) => c === 'ver' || String(a[c]) === String(b[c]))
const rowDefaults = (r, provider) => ({
    ...r,
    provider: r.provider || provider,
    ...(('usage_available' in r) ? { usage_available: r.usage_available ? 1 : 0 } : {}),
})

/**
 * What changed in an opencode.db since the last pass, parsed; null when nothing did. Size and mtime say little for a
 * WAL database, so the watermark is the newest message `time_updated`. Read-only; only the session, message and tool-part tables.
 */
function readOpenCodeDb(file, since, ctx) {
    const src = new DatabaseSync(file, { readOnly: true })
    try {
        src.exec('PRAGMA busy_timeout = 5000')
        const rows = src.prepare("SELECT id, session_id, type, time_created, time_updated, data FROM session_message WHERE time_updated > ? AND type IN ('assistant', 'compaction') ORDER BY time_updated").all(since)
        if (!rows.length) return null
        const sessions = src.prepare('SELECT id, directory, parent_id, agent FROM session_v2').all()
        const parts = []
        const get = src.prepare("SELECT message_id, data FROM session_part WHERE message_id = ? AND type = 'tool'")
        for (const r of rows) parts.push(...get.all(r.id))
        return { ...parseOpenCodeDb({ sessions, messages: rows, parts }, ctx), state: { since: rows.at(-1).time_updated } }
    } finally { src.close() }
}

/** Read new complete lines of one file, parse and upsert. Returns counters, or null when the file is unchanged. */
function ingestFile(db, f, o) {
    let fd
    try { fd = openSync(f.file, 'r') } catch { return { unreadable: 1 } }
    const provider = normProvider(f.provider || o.provider || DEFAULT_PROVIDER)
    try {
        const st = fstatSync(fd)
        const row = db.prepare('SELECT * FROM usage_file WHERE path = ?').get(f.file)
        let offset = row?.offset ?? 0, state = {}
        const ocDb = f.kind === 'opencode-db'
        if (!ocDb && row && !o.full && row.size === st.size && row.mtime_ms === Math.trunc(st.mtimeMs)) return null
        const wholeJson = /\.json$/i.test(f.file) && !/\.jsonl$/i.test(f.file)
        if (wholeJson) { offset = 0; state = {} }
        else if (!row || o.full || st.size < offset) { offset = 0; state = {} }
        else state = JSON.parse(row.state || '{}')
        let r, end = 0
        if (ocDb) {
            try { r = readOpenCodeDb(f.file, o.full ? 0 : JSON.parse(row?.state || '{}').since ?? 0, { projectMode: o.projectMode, provider }) } catch { return { unreadable: 1 } }
            if (!r) return null
            offset = 0
        } else {
            const buf = Buffer.alloc(st.size - offset)
            readSync(fd, buf, 0, buf.length, offset)
            let text
            if (wholeJson) { end = buf.length; text = buf.toString('utf8') }
            else { end = buf.lastIndexOf(10) + 1; text = buf.subarray(0, end).toString('utf8') }
            r = parseTranscript(text, { sessionId: f.sessionId, agentId: f.agentId, sidechain: f.sidechain, agentType: f.agentType, projectMode: o.projectMode, fallbackProject: f.fallback, state, provider })
        }
        const c = { messages: 0, tools: 0, events: 0, bytes: end }
        db.exec('BEGIN')
        try {
            const getM = db.prepare('SELECT * FROM usage_message WHERE msg_key = ?')
            const putM = db.prepare(`INSERT OR REPLACE INTO usage_message (${MSG_COLS.join(',')}) VALUES (${MSG_COLS.map(() => '?').join(',')})`)
            for (const m of r.messages.values()) {
                const old = getM.get(m.msg_key)
                let row2 = rowDefaults(m, provider)
                if (old) {
                    const oldTools = JSON.parse(old.tools || '[]')
                    row2 = { ...row2, tools: [...new Set([...oldTools, ...(row2.tools ?? [])])], provider: row2.provider || old.provider, usage_available: row2.usage_available ?? old.usage_available }
                    if (old.output > (row2.output ?? 0)) Object.assign(row2, { input: old.input, output: old.output, cache_read: old.cache_read, cache_5m: old.cache_5m, cache_1h: old.cache_1h, thinking: old.thinking, ts: old.ts, usage_available: old.usage_available })
                } else row2.tools = row2.tools ?? []
                const cand = { ...row2, tools: JSON.stringify(row2.tools) }
                if (old && same(old, cand, MSG_COLS)) continue
                putM.run(...MSG_COLS.map((k) => (k === 'ver' ? o.ver() : cand[k] ?? (k === 'tools' ? '[]' : Number.isFinite(Number(cand[k])) && ['input', 'output', 'cache_read', 'cache_5m', 'cache_1h', 'thinking', 'sidechain', 'idle', 'usage_available'].includes(k) ? Number(cand[k]) : ''))))
                c.messages++
            }
            const getT = db.prepare('SELECT * FROM usage_tool WHERE tool_use_id = ?')
            const putT = db.prepare(`INSERT OR REPLACE INTO usage_tool (${TOOL_COLS.join(',')}) VALUES (${TOOL_COLS.map(() => '?').join(',')})`)
            for (const t of r.tools.values()) {
                const old = getT.get(t.tool_use_id)
                const row2 = rowDefaults(t, provider)
                const cand = { ...row2, ...(old && !t.has_result ? { result_tokens: old.result_tokens, is_error: old.is_error } : {}) }
                if (old && same(old, cand, TOOL_COLS)) continue
                putT.run(...TOOL_COLS.map((k) => (k === 'ver' ? o.ver() : cand[k] ?? (['ts', 'result_tokens', 'is_error', 'usage_available'].includes(k) ? 0 : ''))))
                c.tools++
            }
            const setR = db.prepare('UPDATE usage_tool SET result_tokens = ?, is_error = ?, ver = ? WHERE tool_use_id = ? AND (result_tokens != ? OR is_error != ?)')
            for (const x of r.results) c.tools += Number(setR.run(x.tokens, x.is_error, o.ver(), x.tool_use_id, x.tokens, x.is_error).changes)
            const putE = db.prepare(`INSERT OR IGNORE INTO usage_event (${EVENT_COLS.join(',')}) VALUES (${EVENT_COLS.map(() => '?').join(',')})`)
            for (const e of r.events) {
                const row2 = rowDefaults(e, provider)
                c.events += Number(putE.run(...EVENT_COLS.map((k) => (k === 'ver' ? o.ver() : row2[k] ?? (k === 'ts' ? 0 : '')))).changes)
            }
            const putS = db.prepare('INSERT INTO usage_spawn (tool_use_id, session_id, subagent_type, provider) VALUES (?,?,?,?) ON CONFLICT(tool_use_id) DO UPDATE SET subagent_type = excluded.subagent_type, provider = excluded.provider')
            for (const s of r.spawns) putS.run(s.tool_use_id, f.sessionId, s.subagent_type, s.provider || provider)
            const link = db.prepare('UPDATE usage_spawn SET agent_id = ? WHERE tool_use_id = ?')
            for (const l of r.links) link.run(l.agent_id, l.tool_use_id)
            if (f.sidechain && f.agentType) db.prepare('INSERT OR REPLACE INTO usage_agent (session_id, agent_id, agent_type, provider) VALUES (?,?,?,?)').run(f.sessionId, f.agentId, f.agentType, provider)
            db.prepare('INSERT OR REPLACE INTO usage_file (path, size, mtime_ms, offset, state) VALUES (?,?,?,?,?)').run(f.file, st.size, Math.trunc(st.mtimeMs), offset + end, JSON.stringify(r.state))
            db.exec('COMMIT')
        } catch (e) { db.exec('ROLLBACK'); throw e }
        return c
    } finally { closeSync(fd) }
}

/**
 * One row per subagent that has a spawn description (its meta.json): type, map/item key and queue waits. Kept apart from the
 * offset-based ingest so transcripts counted before this table existed are filled in on the next run.
 */
function ingestTask(db, f, o) {
    let size, description
    try {
        description = String(JSON.parse(readFileSync(f.file.slice(0, -6) + '.meta.json', 'utf8')).description || '').trim().slice(0, DESCRIPTION_MAX)
        size = statSync(f.file).size
    } catch { return 0 }
    if (!description) return 0
    const provider = normProvider(f.provider || DEFAULT_PROVIDER)
    const key = `${f.sessionId}/${f.agentId}`
    const old = db.prepare('SELECT * FROM usage_task WHERE task_key = ?').get(key)
    if (old && !o.full && old.size === size && old.description === description && old.provider === provider) return 0
    let lines
    try { lines = readFileSync(f.file, 'utf8').split('\n') } catch { return 0 }
    let prompt = ''
    try { const c = JSON.parse(lines[0]).message.content; prompt = typeof c === 'string' ? c : c.map((b) => b?.text || '').join('\n') } catch { /* no readable first line: no key from it */ }
    const type = taskType(description)
    const row = { task_key: key, session_id: f.sessionId, agent_id: f.agentId, provider, description, task_type: type, item_key: itemKey(description, prompt, type), waits: JSON.stringify(queueWaits(lines)) }
    if (old && same(old, row, TASK_COLS)) { db.prepare('UPDATE usage_task SET size = ? WHERE task_key = ?').run(size, key); return 0 }
    db.prepare(`INSERT OR REPLACE INTO usage_task (${TASK_COLS.join(',')}, size) VALUES (${TASK_COLS.map(() => '?').join(',')}, ?)`).run(...TASK_COLS.map((k) => (k === 'ver' ? o.ver() : row[k])), size)
    return 1
}

/** Subagent rows whose type was not in a meta file get it from the Agent/Task call that spawned them. */
function resolveAgents(db, ver) {
    const rows = db.prepare("SELECT session_id, agent_id, subagent_type, provider FROM usage_spawn WHERE agent_id != ''").all()
    const put = db.prepare('INSERT OR REPLACE INTO usage_agent (session_id, agent_id, agent_type, provider) SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM usage_agent WHERE session_id = ? AND agent_id = ?)')
    let fixed = 0
    for (const r of rows) {
        put.run(r.session_id, r.agent_id, r.subagent_type, r.provider || DEFAULT_PROVIDER, r.session_id, r.agent_id)
        for (const t of ['usage_message', 'usage_tool']) {
            fixed += Number(db.prepare(`UPDATE ${t} SET agent_type = ?, ver = ? WHERE session_id = ? AND agent_id = ? AND agent_type = 'subagent'`).run(r.subagent_type, ver(), r.session_id, r.agent_id).changes)
        }
    }
    return fixed
}

const iso = (ms) => new Date(ms).toISOString().replace('T', ' ').replace('Z', '')
/** Push every row written since the last push (per-table watermark on `ver`) to ClickHouse. Idempotent: ReplacingMergeTree keeps the highest ver. */
export async function pushToCh(db, cfg, { fetchImpl, resync = false } = {}) {
    const out = {}
    for (const t of CH_TABLES) {
        const wmKey = `usageChWm_${t}`
        let wm = resync ? 0 : Number(S.getSetting(db, wmKey) ?? 0)
        let n = 0
        for (;;) {
            const rows = db.prepare(`SELECT * FROM ${t} WHERE ver > ? ORDER BY ver LIMIT ?`).all(wm, cfg.batch)
            if (!rows.length) break
            const conv = rows.map((r) => ({ ...r, ts: iso(r.ts), provider: r.provider || DEFAULT_PROVIDER, ...(r.tools !== undefined ? { tools: JSON.parse(r.tools) } : {}) }))
            n += await chInsert(cfg, t, conv, { fetchImpl })
            wm = rows[rows.length - 1].ver
            S.setSetting(db, wmKey, wm)
        }
        out[t] = n
    }
    return out
}

/** The statements of deploy/clickhouse/schema.sql with {db} filled in (comments dropped). Every table the app writes lives there. */
export function chSchemaStatements(sql, db) {
    return sql.replace(/\{db\}/g, db).replace(/^\s*--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean)
}

export async function ensureCh(cfg, { fetchImpl } = {}) {
    const stmts = chSchemaStatements(readFileSync(path.join(S.ROOT, 'deploy', 'clickhouse', 'schema.sql'), 'utf8'), cfg.db)
    for (const s of stmts) await chCall({ ...cfg, db: 'default' }, {}, s, { fetchImpl })
    // Existing ClickHouse tables get the provider columns additively.
    for (const t of CH_TABLES) {
        for (const col of t === 'usage_event' ? [['provider', "LowCardinality(String) DEFAULT 'claude-code'"]] : [['provider', "LowCardinality(String) DEFAULT 'claude-code'"], ['usage_available', 'UInt8 DEFAULT 1']]) {
            try { await chCall({ ...cfg, db: cfg.db }, {}, `ALTER TABLE ${cfg.db}.${t} ADD COLUMN IF NOT EXISTS ${col[0]} ${col[1]}`, { fetchImpl }) } catch { /* table or column already fine */ }
        }
    }
    return stmts.length
}

/** Scan the configured directories and ingest what changed. `ch` pushes to ClickHouse afterwards when it is configured. */
export async function ingest(db, { full = false, dirsOverride, ch = true, fetchImpl, resync = false, now = Date.now() } = {}) {
    ensure(db)
    const maxVer = Math.max(...['usage_message', 'usage_tool', 'usage_event', 'usage_task'].map((t) => db.prepare(`SELECT COALESCE(MAX(ver),0) v FROM ${t}`).get().v))
    let last = Math.max(now * 1000, maxVer + 1)
    const o = { full, projectMode: setting(db, 'usageProjectMode'), ver: () => last++ }
    const stats = { dirs: 0, files: 0, changed: 0, unreadable: 0, messages: 0, tools: 0, events: 0, tasks: 0, bytes: 0, agentTypesFixed: 0, providers: {}, ch: null, chError: null }
    const files = []
    const scanTargets = dirsOverride?.length
        ? dirsOverride.map((d) => { const e = parseDirEntry(d); return e ? { provider: e.provider, dir: expand(e.dir) } : null }).filter(Boolean)
        : targets(db)
    for (const t of scanTargets) {
        if (!existsSync(t.dir)) { stats.unreadable++; continue }
        const f = discover(t.dir, t.provider)
        stats.dirs++; stats.unreadable += f.unreadable
        for (const x of [...f.main, ...f.side]) files.push({ ...x, provider: normProvider(x.provider || t.provider) })
    }
    files.sort((a, b) => Number(a.sidechain) - Number(b.sidechain))
    for (const f of files) {
        stats.files++
        const r = ingestFile(db, f, { ...o, provider: f.provider })
        if (!r) continue
        if (r.unreadable) { stats.unreadable++; continue }
        stats.changed++
        for (const k of ['messages', 'tools', 'events', 'bytes']) stats[k] += r[k]
        const pr = (stats.providers[f.provider] ??= { files: 0, messages: 0 })
        pr.files++; pr.messages += r.messages
    }
    for (const f of files) if (f.sidechain) stats.tasks += ingestTask(db, f, o)
    stats.agentTypesFixed = resolveAgents(db, o.ver)
    S.setSetting(db, 'usageLastIngestAt', new Date(now).toISOString())
    if (ch) {
        const cfg = chConfigFrom(db)
        if (cfg.enabled) {
            try { stats.ch = await pushToCh(db, cfg, { fetchImpl, resync }) } catch (e) { stats.chError = e.message }
        }
    }
    return stats
}

/** `nightly tick` hook: ingest when usageAutoIngestMinutes is set and the last ingest is older. Returns log lines. */
export async function tickHook(db, now = Date.now()) {
    const every = setting(db, 'usageAutoIngestMinutes')
    if (!every) return []
    const last = Date.parse(S.getSetting(db, 'usageLastIngestAt') ?? '')
    if (Number.isFinite(last) && now - last < every * 60_000) return []
    const s = await ingest(db, { now })
    return [`usage: ${s.changed}/${s.files} files, ${s.messages} messages${s.chError ? `, clickhouse: ${s.chError}` : ''}`]
}

export { providerOf }
