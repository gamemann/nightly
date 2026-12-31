// Session files on disk: where they are, which are safe to read, and byte-range reads.
// Pure fs, no database: shared by the CLI (lib/transcripts-store.mjs) and the panel (src/server/transcriptsRouter.ts).
// Read-only by design: nothing here opens a session file for writing, so a VS Code window that has the same session
// open is never disturbed. Providers keep their sessions in different places; the roots and discovery below cover
// Claude Code (~/.claude/projects), OpenAI/Codex (~/.codex/sessions), Gemini CLI (~/.gemini/tmp), Qwen Code (~/.qwen)
// and OpenCode JSONL exports.
import { closeSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ALL_PROVIDERS, DEFAULT_PROVIDER, normProvider, parseDirEntry, providerOf } from './providers.mjs'

/** Session ids are UUIDs, subagent ids short hex; both pass this. Anything with a slash, dot or space does not. */
export const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
export const isId = (s) => typeof s === 'string' && ID_RE.test(s)
/** Linux login names. */
export const USER_RE = /^[a-z_][a-z0-9_-]{0,31}$/

/** Home directory of an OS user from /etc/passwd (no shell-out); '' when unknown. */
export function homeOf(user, passwd = '/etc/passwd') {
    if (!USER_RE.test(user)) return ''
    try {
        for (const l of readFileSync(passwd, 'utf8').split('\n')) {
            const f = l.split(':')
            if (f[0] === user) return f[5] || ''
        }
    } catch { /* no passwd: unknown */ }
    return ''
}

/** Login names with a home directory under /home (plus the current user). */
export function homeUsers(homeRoot = '/home') {
    const names = new Set([os.userInfo().username])
    try { for (const e of readdirSync(homeRoot, { withFileTypes: true })) if (e.isDirectory() && USER_RE.test(e.name)) names.add(e.name) } catch { /* no /home */ }
    return [...names]
}

const expand = (d) => (d === '~' || d.startsWith('~/') ? path.join(os.homedir(), d.slice(1)) : d)

function defaultRootEntries(homeRoot = '/home') {
    const out = []
    const users = homeUsers(homeRoot)
    for (const p of ALL_PROVIDERS) {
        for (const rel of p.transcriptRoots) {
            const sub = rel.replace(/^~\//, '')
            const dirs = new Set([path.join(os.homedir(), sub)])
            for (const u of users) dirs.add(path.join(homeRoot, u, sub))
            for (const d of dirs) if (isDir(d)) out.push({ provider: p.id, dir: d })
        }
    }
    return out
}
const isDir = (d) => { try { return statSync(d).isDirectory() } catch { return false } }

/**
 * Configured transcript roots as [{ provider, dir }]. `configured` is the `transcriptDirs` setting (newline or comma
 * separated, ~ allowed, optional `provider=dir`); blank means every readable /home/<user> root for every provider.
 */
export function rootEntries(configured = '', homeRoot = '/home') {
    const list = String(configured ?? '').split(/[\n,]/).map((s) => s.trim()).filter(Boolean)
    if (list.length) return list.map((s) => { const e = parseDirEntry(s, DEFAULT_PROVIDER); return { provider: normProvider(e.provider), dir: expand(e.dir) } })
    return defaultRootEntries(homeRoot)
}

/**
 * Transcript roots (the projects/storage directories). Kept compatible with callers that only want paths:
 * pass a provider to filter, or omit it for every provider's roots.
 */
export function roots(configured = '', homeRoot = '/home', provider = '') {
    const entries = rootEntries(configured, homeRoot)
    const want = provider ? normProvider(provider) : ''
    const out = new Set(entries.filter((e) => !want || e.provider === want).map((e) => e.dir))
    if (!configured && !want) out.add(path.join(os.homedir(), '.claude', 'projects'))
    return [...out].filter(isDir)
}

/** The OS user a file belongs to: /home/<u>/.claude|.codex|.local/share/opencode/... -> u; anything else -> current user. */
export function osUserOf(file, homeRoot = '/home') {
    const esc = homeRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const m = new RegExp('^' + esc + '/([^/]+)/(?:\\.claude/|\\.codex/|\\.gemini/|\\.qwen/|\\.local/share/opencode/|\\.config/opencode/)').exec(file)
    return m && USER_RE.test(m[1]) ? m[1] : os.userInfo().username
}

/** realpath of `file` when it is a *.jsonl strictly inside one of `rootDirs`; else null (traversal, symlink escape, wrong type). */
export function safePath(file, rootDirs) {
    if (typeof file !== 'string' || !file.endsWith('.jsonl') || file.includes('\0')) return null
    let real
    try { real = realpathSync(file) } catch { return null }
    for (const r of rootDirs) {
        let rr
        try { rr = realpathSync(r) } catch { continue }
        if (real.startsWith(rr + path.sep)) return real
    }
    return null
}

/** Claude Code names a project dir after the cwd with every non-alphanumeric character turned into '-'. */
export const encodeCwd = (cwd) => String(cwd).replace(/[^A-Za-z0-9]/g, '-')

/** Discover files for one provider under one root. Claude keeps the original layout; Codex sessions are recursive JSONL. */
export function discover(dir, provider = DEFAULT_PROVIDER) {
    const pid = normProvider(provider)
    if (pid === 'openai') return discoverOpenAi(dir)
    if (pid === 'opencode') return discoverOpenCode(dir)
    if (pid === 'gemini' || pid === 'qwen') return discoverChats(dir, pid)
    return discoverClaude(dir)
}

function discoverClaude(dir) {
    const files = []
    let unreadable = 0
    const ls = (p) => { try { return readdirSync(p, { withFileTypes: true }) } catch { unreadable++; return [] } }
    for (const proj of ls(dir)) {
        if (!proj.isDirectory()) continue
        const pd = path.join(dir, proj.name)
        for (const e of ls(pd)) {
            if (e.isFile() && e.name.endsWith('.jsonl') && isId(e.name.slice(0, -6))) files.push({ file: path.join(pd, e.name), sessionId: e.name.slice(0, -6), agentId: '', project: proj.name, meta: {}, provider: 'claude-code' })
            else if (e.isDirectory() && isId(e.name)) {
                const sd = path.join(pd, e.name, 'subagents')
                for (const s of ls(sd)) {
                    if (!s.isFile() || !s.name.endsWith('.jsonl')) continue
                    const agentId = s.name.replace(/^agent-/, '').slice(0, -6)
                    if (!isId(agentId)) continue
                    let meta = {}
                    try { meta = JSON.parse(readFileSync(path.join(sd, s.name.slice(0, -6) + '.meta.json'), 'utf8')) } catch { /* no meta */ }
                    files.push({ file: path.join(sd, s.name), sessionId: e.name, agentId, project: proj.name, meta, provider: 'claude-code' })
                }
            }
        }
    }
    return { files, unreadable }
}

function discoverOpenAi(dir) {
    const files = []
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
                files.push({ file: p, sessionId: m ? m[1] : e.name.replace(/\.jsonl$/, ''), agentId: '', project: '', meta: {}, provider: 'openai' })
            }
        }
    }
    walk(dir)
    return { files, unreadable }
}

/** Gemini CLI and Qwen Code: <project>/chats/<session>.jsonl; a file one folder deeper is a subagent of that folder's session. */
function discoverChats(dir, provider) {
    const files = []
    let unreadable = 0
    const walk = (d, project, session, depth) => {
        if (depth > 6) return
        let ents
        try { ents = readdirSync(d, { withFileTypes: true }) } catch { unreadable++; return }
        const inChats = path.basename(d) === 'chats'
        for (const e of ents) {
            const p = path.join(d, e.name)
            if (e.isDirectory()) walk(p, e.name === 'chats' ? path.basename(d) : project, inChats ? e.name : session, depth + 1)
            else if (e.isFile() && e.name.endsWith('.jsonl') && (inChats || session)) {
                const id = e.name.slice(0, -6)
                if (isId(id)) files.push({ file: p, sessionId: session || id, agentId: session ? id : '', project, meta: {}, provider })
            }
        }
    }
    walk(dir, '', '', 0)
    return { files, unreadable }
}

function discoverOpenCode(dir) {
    // OpenCode's native storage is per-message JSON; the viewer indexes JSONL exports/streams when present.
    const files = []
    let unreadable = 0
    const walk = (d, depth = 0) => {
        if (depth > 6) return
        let ents
        try { ents = readdirSync(d, { withFileTypes: true }) } catch { unreadable++; return }
        for (const e of ents) {
            const p = path.join(d, e.name)
            if (e.isDirectory()) walk(p, depth + 1)
            else if (e.isFile() && e.name.endsWith('.jsonl')) {
                const sid = path.basename(d)
                files.push({ file: p, sessionId: isId(sid) ? sid : e.name.replace(/\.jsonl$/, ''), agentId: '', project: '', meta: {}, provider: 'opencode' })
            }
        }
    }
    walk(dir)
    return { files, unreadable }
}

/** Read bytes [start, start+len) of a file, len clamped to `max`. */
export function readRange(file, start, len, max = 4 << 20) {
    const n = Math.max(0, Math.min(len, max))
    const buf = Buffer.alloc(n)
    const fd = openSync(file, 'r')
    try {
        const got = readSync(fd, buf, 0, n, start)
        return buf.subarray(0, got)
    } finally { closeSync(fd) }
}

export { providerOf }
