// Session JSONL -> index rows (metadata, byte offsets) and render blocks (for the viewer). Pure: no fs, no db.
// The index keeps ids, names, counts and byte ranges only; message text is re-read lazily from the file by byte range.
// Claude Code is the native format; OpenAI/Codex rollouts (response_item / event_msg JSONL) and OpenCode message JSON
// lines are adapted to the same block shape so one viewer renders every provider.
import { DEFAULT_PROVIDER, normProvider } from './providers.mjs'

const num = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.trunc(Number(v))) : 0)
const iso = (t) => { const d = typeof t === 'number' ? t : Date.parse(t); return Number.isFinite(d) ? new Date(d).toISOString() : '' }
const SPAWN_TOOLS = new Set(['Agent', 'Task', 'spawn_agent'])
export const MAX_RESULT_CHARS = 20_000
export const MAX_INPUT_CHARS = 12_000

const clip = (s, n) => (typeof s === 'string' && s.length > n ? { text: s.slice(0, n), cut: s.length - n } : { text: s, cut: 0 })

/** Content blocks of a message as an array (a plain string becomes one text block). */
const blocksOf = (msg) => (typeof msg?.content === 'string' ? [{ type: 'text', text: msg.content }] : Array.isArray(msg?.content) ? msg.content : [])

const parseInput = (v) => {
    if (typeof v !== 'string') return v ?? {}
    try { return JSON.parse(v) } catch { return { raw: v } }
}

function openAiBlocks(p) {
    if (p.type === 'message' || (p.role && p.content !== undefined)) {
        const out = []
        for (const b of Array.isArray(p.content) ? p.content : typeof p.content === 'string' ? [{ type: 'text', text: p.content }] : []) {
            if (!b || typeof b !== 'object') continue
            if (['text', 'input_text', 'output_text'].includes(b.type) && typeof b.text === 'string') out.push({ type: 'text', text: b.text })
            else if (b.type === 'thinking' || b.type === 'reasoning') out.push({ type: 'thinking', text: String(b.text ?? b.thinking ?? '') })
            else if (b.type === 'input_image' || b.type === 'image') out.push({ type: 'image' })
        }
        return out
    }
    if (p.type === 'function_call' || p.type === 'custom_tool_call') return [{ type: 'tool_use', id: String(p.call_id || p.id || ''), name: String(p.name || '?'), input: parseInput(p.arguments ?? p.input) }]
    if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') return [{ type: 'tool_result', tool_use_id: String(p.call_id || p.id || ''), is_error: !!p.is_error, content: p.output ?? p.content ?? '' }]
    if (p.type === 'reasoning') { const text = Array.isArray(p.summary) ? p.summary.map((s) => s?.text || '').join('\n') : String(p.text || ''); return text ? [{ type: 'thinking', text }] : [] }
    return []
}

/** Kind of an entry from its blocks. */
function kindOf(blocks) {
    const kinds = new Set(blocks.map((b) => b?.type))
    if (kinds.has('tool_result') && !kinds.has('text')) return 'tool_result'
    if (kinds.has('tool_use')) return 'tool_use'
    return kinds.has('thinking') && !kinds.has('text') ? 'thinking' : 'text'
}

/** Gemini CLI and Qwen Code use Google's part shapes; Gemini also keeps a tool's result on the call. */
function googleEntry(o) {
    if (!['user', 'gemini', 'assistant', 'tool_result'].includes(o.type)) return null
    const content = o.message?.parts ?? o.content
    const blocks = []
    for (const b of typeof content === 'string' ? [{ text: content }] : Array.isArray(content) ? content : content ? [content] : []) {
        if (typeof b === 'string') blocks.push({ type: 'text', text: b })
        else if (b?.functionCall) blocks.push({ type: 'tool_use', id: String(b.functionCall.id || ''), name: String(b.functionCall.name || '?'), input: b.functionCall.args ?? {} })
        else if (b?.functionResponse) blocks.push({ type: 'tool_result', tool_use_id: String(b.functionResponse.id || ''), is_error: !!b.functionResponse.response?.error, content: JSON.stringify(b.functionResponse.response ?? '') })
        else if (b?.inlineData || b?.fileData) blocks.push({ type: 'image' })
        else if (typeof b?.text === 'string' && b.text) blocks.push({ type: b.thought ? 'thinking' : 'text', text: b.text })
    }
    for (const t of Array.isArray(o.toolCalls) ? o.toolCalls : []) {
        blocks.push({ type: 'tool_use', id: String(t.id || ''), name: String(t.name || '?'), input: t.args ?? {} })
        if (t.result != null) blocks.push({ type: 'tool_result', tool_use_id: String(t.id || ''), is_error: t.status === 'error', content: typeof t.result === 'string' ? t.result : JSON.stringify(t.result) })
    }
    if (!blocks.length) return null
    return { role: o.type === 'gemini' || o.type === 'assistant' ? 'assistant' : 'user', kind: kindOf(blocks), blocks }
}

const isGoogle = (pid) => pid === 'gemini' || pid === 'qwen'

function googleTokenCounts(o) {
    const t = o.tokens, u = o.usageMetadata
    if (!t && !u) return null
    const cached = num(t?.cached ?? u?.cachedContentTokenCount)
    return { inTok: Math.max(0, num(t?.input ?? u?.promptTokenCount) + num(t?.tool) - cached), outTok: num(t?.output ?? u?.candidatesTokenCount) + num(t?.thoughts ?? u?.thoughtsTokenCount), cacheRead: cached, cacheWrite: 0 }
}

/** Classify one parsed line. Returns null for lines that are not conversation entries. */
export function classify(o, provider = DEFAULT_PROVIDER) {
    if (!o || typeof o !== 'object') return null
    const pid = normProvider(provider)
    if (isGoogle(pid)) return googleEntry(o)
    if (pid === 'openai') {
        const p = o.payload && typeof o.payload === 'object' ? o.payload : o
        const isItem = o.type === 'response_item' || (p !== o && ['message', 'function_call', 'custom_tool_call', 'function_call_output', 'custom_tool_call_output', 'reasoning'].includes(p.type))
        if (!isItem) return null
        const blocks = openAiBlocks(p)
        if (!blocks.length) return null
        const role = p.role === 'assistant' ? 'assistant' : p.role === 'user' ? 'user' : (p.type === 'function_call' || p.type === 'custom_tool_call' || p.type === 'reasoning' ? 'assistant' : 'user')
        const kinds = new Set(blocks.map((b) => b.type))
        let kind = 'text'
        if (kinds.has('tool_result') && !kinds.has('text')) kind = 'tool_result'
        else if (kinds.has('tool_use')) kind = 'tool_use'
        else if (kinds.has('thinking') && !kinds.has('text')) kind = 'thinking'
        return { role, kind, blocks }
    }
    if (pid === 'opencode') {
        if (!o.role && !o.message?.role) return null
        const msg = o.message || o
        const parts = Array.isArray(o.parts) ? o.parts : Array.isArray(msg.parts) ? msg.parts : blocksOf(msg)
        const blocks = []
        for (const b of parts) {
            if (!b || typeof b !== 'object') continue
            if (['text', 'input_text', 'output_text'].includes(b.type) && typeof b.text === 'string') blocks.push({ type: 'text', text: b.text })
            else if (b.type === 'reasoning' || b.type === 'thinking') blocks.push({ type: 'thinking', text: String(b.text ?? b.thinking ?? '') })
            else if (['tool', 'tool_use', 'tool-invocation'].includes(b.type)) blocks.push({ type: 'tool_use', id: String(b.callID || b.id || ''), name: String(b.tool || b.name || '?'), input: b.state?.input ?? b.input ?? {} })
            else if (b.type === 'tool_result') blocks.push({ type: 'tool_result', tool_use_id: String(b.tool_use_id || b.callID || ''), is_error: !!b.is_error, content: b.content ?? b.state?.output ?? '' })
            else if (b.type === 'image') blocks.push({ type: 'image' })
        }
        if (!blocks.length) return null
        const role = msg.role === 'assistant' ? 'assistant' : 'user'
        const kinds = new Set(blocks.map((b) => b.type))
        let kind = 'text'
        if (kinds.has('tool_result') && !kinds.has('text')) kind = 'tool_result'
        else if (kinds.has('tool_use')) kind = 'tool_use'
        else if (kinds.has('thinking') && !kinds.has('text')) kind = 'thinking'
        return { role, kind, blocks }
    }
    if (o.type !== 'user' && o.type !== 'assistant') return null
    const blocks = blocksOf(o.message)
    const kinds = new Set(blocks.map((b) => b?.type))
    let kind = 'text'
    if (kinds.has('tool_result') && !kinds.has('text')) kind = 'tool_result'
    else if (kinds.has('tool_use')) kind = 'tool_use'
    else if (kinds.has('thinking') && !kinds.has('text')) kind = 'thinking'
    return { role: o.type, kind, blocks }
}

function tokenCounts(o, c) {
    const p = o.payload && typeof o.payload === 'object' ? o.payload : o
    const isOa = !!c && (p !== o || o.type === 'response_item')
    if (isOa) {
        const u = p.usage || p.tokens || o.usage
        if (u) return { inTok: num(u.input_tokens ?? u.prompt_tokens ?? u.input ?? u.inputTokens), outTok: num(u.output_tokens ?? u.completion_tokens ?? u.output ?? u.outputTokens), cacheRead: num(u.cached_input_tokens ?? u.input_tokens_details?.cached_tokens ?? u.cache_read ?? 0), cacheWrite: num(u.cache_creation_input_tokens ?? u.cache_write ?? 0) }
        return null
    }
    const m = o.message || {}
    const u = m.usage
    if (!u) return null
    const cc = u.cache_creation || {}
    const total = num(u.cache_creation_input_tokens)
    return { inTok: num(u.input_tokens), outTok: num(u.output_tokens), cacheRead: num(u.cache_read_input_tokens), cacheWrite: cc.ephemeral_5m_input_tokens !== undefined || cc.ephemeral_1h_input_tokens !== undefined ? num(cc.ephemeral_5m_input_tokens) + num(cc.ephemeral_1h_input_tokens) : total }
}

function openAiTokenEvent(o) {
    const p = o.payload && typeof o.payload === 'object' ? o.payload : o
    if (o.type !== 'event_msg' && o.type !== 'token_count' && p.type !== 'token_count') return null
    if (p.type !== 'token_count' && o.type !== 'token_count') return null
    const info = p.info ?? p.usage ?? o.info
    const u = info?.last_token_usage ?? info?.lastTokenUsage ?? info?.total_token_usage ?? info?.totalTokenUsage ?? info
    if (!u || typeof u !== 'object') return null
    const cached = num(u.cached_input_tokens ?? u.input_tokens_details?.cached_tokens ?? 0)
    return { inTok: Math.max(0, num(u.input_tokens ?? u.inputTokens) - cached), outTok: num(u.output_tokens ?? u.outputTokens), cacheRead: cached, cacheWrite: 0 }
}

/**
 * Index a chunk of a transcript. `buf` starts at file byte `base` (must be a line start). Only whole lines are consumed:
 * a torn last line is left for the next call (`consumed` says how many bytes were used).
 * state carries { title, cwd, branch, model, sessionId, firstTs, lastTs, seq } across chunks.
 * Returns { rows, consumed, state }.
 */
export function indexChunk(buf, base = 0, st = {}, opts = {}) {
    const provider = normProvider(opts.provider || st.provider || DEFAULT_PROVIDER)
    const state = { title: '', cwd: '', branch: '', model: '', sessionId: '', firstTs: '', lastTs: '', seq: 0, ...st, provider }
    const rows = []
    let carry = state.carryUsage || null
    let pos = 0
    for (;;) {
        const nl = buf.indexOf(10, pos)
        if (nl < 0) break
        const line = buf.subarray(pos, nl).toString('utf8')
        const byteStart = base + pos, byteLen = nl + 1 - pos
        pos = nl + 1
        if (!line.trim()) continue
        let o
        try { o = JSON.parse(line) } catch { continue }       // foreign or corrupt line: skipped, offsets stay right
        if (!o || typeof o !== 'object') continue
        if (provider === 'openai') {
            const p = o.payload && typeof o.payload === 'object' ? o.payload : o
            if (p.type === 'session_meta' || o.type === 'session_meta') { if (p.id && !state.sessionId) state.sessionId = String(p.id); if (p.cwd) state.cwd = p.cwd }
            if (p.type === 'turn_context' || o.type === 'turn_context') { if (p.cwd) state.cwd = p.cwd; if (p.model) state.model = String(p.model); if (p.git_branch) state.branch = String(p.git_branch) }
            if (o.cwd) state.cwd = o.cwd
            const tok = openAiTokenEvent(o)
            if (tok) {
                let last = null
                for (let i = rows.length - 1; i >= 0; i--) if (rows[i].role === 'assistant') { last = rows[i]; break }
                if (last && last.outTok === 0) { last.inTok += tok.inTok; last.outTok += tok.outTok; last.cacheRead += tok.cacheRead; last.cacheWrite += tok.cacheWrite; if (last.inTok || last.outTok) last.kind = last.kind || 'text' }
                else carry = { inTok: (carry?.inTok ?? 0) + tok.inTok, outTok: (carry?.outTok ?? 0) + tok.outTok, cacheRead: (carry?.cacheRead ?? 0) + tok.cacheRead, cacheWrite: (carry?.cacheWrite ?? 0) + tok.cacheWrite }
                continue
            }
        } else if (provider === 'opencode') {
            if (o.directory || o.cwd) state.cwd = o.directory || o.cwd
            if (o.id && !o.role && !state.sessionId) state.sessionId = String(o.id)
            if (o.title && !o.role) state.title = String(o.title).slice(0, 140)
            if (o.modelID || o.modelId || o.model) state.model = String(o.modelID || o.modelId || o.model)
            if (o.sessionID && !state.sessionId) state.sessionId = String(o.sessionID)
        } else if (isGoogle(provider)) {
            if (o.cwd) state.cwd = o.cwd
            if (Array.isArray(o.directories) && o.directories[0]) state.cwd = o.directories[0]
            if (o.gitBranch) state.branch = o.gitBranch
            if (o.sessionId && !state.sessionId) state.sessionId = o.sessionId
            if (o.model) state.model = String(o.model)
        } else {
            if (o.type === 'ai-title' && typeof o.aiTitle === 'string') state.title = o.aiTitle.slice(0, 140)
            if (o.entrypoint) state.entrypoint = String(o.entrypoint)
            if (o.cwd) state.cwd = o.cwd
            if (o.gitBranch) state.branch = o.gitBranch
            if (o.sessionId && !state.sessionId) state.sessionId = o.sessionId
        }
        const c = classify(o, provider)
        if (!c) continue
        const tsRaw = o.timestamp ?? (o.payload && o.payload.timestamp) ?? o.time?.created ?? o.time?.completed ?? o.createdAt
        const ts = iso(tsRaw)
        if (ts) { if (!state.firstTs || ts < state.firstTs) state.firstTs = ts; if (!state.lastTs || ts > state.lastTs) state.lastTs = ts }
        const m = o.message || o.payload || o
        const tools = [], toolUseIds = [], spawnIds = []
        for (const b of c.blocks) {
            if (b?.type !== 'tool_use') continue
            tools.push(String(b.name || '?')); toolUseIds.push(String(b.id || ''))
            if (SPAWN_TOOLS.has(b.name)) spawnIds.push(String(b.id || ''))
        }
        if (state.title === '' && c.role === 'user' && c.kind === 'text' && !o.isMeta) {
            const t = c.blocks.find((b) => b?.type === 'text' && typeof b.text === 'string' && !b.text.startsWith('<'))
            if (t) state.title = t.text.replace(/\s+/g, ' ').trim().slice(0, 140)
        }
        let counts = isGoogle(provider) ? googleTokenCounts(o) : tokenCounts(o, provider === 'openai' ? c : null)
        if (provider === 'openai') {
            if (carry) { counts = { inTok: (counts?.inTok ?? 0) + carry.inTok, outTok: (counts?.outTok ?? 0) + carry.outTok, cacheRead: (counts?.cacheRead ?? 0) + carry.cacheRead, cacheWrite: (counts?.cacheWrite ?? 0) + carry.cacheWrite }; carry = null }
            else counts = counts || { inTok: 0, outTok: 0, cacheRead: 0, cacheWrite: 0 }
        }
        const model = provider === 'openai' ? (m.model || state.model || '') : provider === 'opencode' ? (m.modelID || m.modelId || m.model || state.model || '') : isGoogle(provider) ? (o.model || state.model || '') : (m.model || '')
        if (provider === 'claude-code' && c.role === 'assistant' && model && model !== '<synthetic>') state.model = model
        else if (provider === 'openai' && model) state.model = model
        const uuid = String(o.uuid || (o.payload && o.payload.id) || m.id || '')
        // Gemini appends a message again when it grows: the later record replaces the earlier one.
        const again = provider === 'gemini' && uuid ? rows.findIndex((r) => r.uuid === uuid) : -1
        const row = {
            seq: again >= 0 ? rows[again].seq : state.seq++, byteStart, byteLen, uuid, parentUuid: String(o.parentUuid || ''),
            msgId: c.role === 'assistant' ? String(m.id || (o.payload && o.payload.id) || (provider === 'claude-code' ? '' : uuid)) : '', role: c.role, kind: c.kind, ts,
            model: c.role === 'assistant' && model !== '<synthetic>' ? model : '', sidechain: (o.isSidechain || !!(o.payload && o.payload.isSidechain)) ? 1 : 0, meta: o.isMeta ? 1 : 0,
            inTok: counts?.inTok ?? 0, outTok: counts?.outTok ?? 0, cacheRead: counts?.cacheRead ?? 0, cacheWrite: counts?.cacheWrite ?? 0,
            tools: JSON.stringify(tools), toolUseIds: JSON.stringify(toolUseIds), spawnIds: JSON.stringify(spawnIds),
        }
        if (again >= 0) rows[again] = row
        else rows.push(row)
    }
    if (carry) state.carryUsage = carry; else delete state.carryUsage
    return { rows, consumed: pos, state }
}

/** Shrink huge strings inside a tool input so a page of entries stays small. */
function slimInput(v, depth = 0) {
    if (typeof v === 'string') { const c = clip(v, MAX_INPUT_CHARS); return c.cut ? c.text + `\n... (${c.cut} more characters)` : c.text }
    if (depth > 4 || v === null || typeof v !== 'object') return v
    if (Array.isArray(v)) return v.slice(0, 200).map((x) => slimInput(x, depth + 1))
    const out = {}
    for (const [k, x] of Object.entries(v)) out[k] = slimInput(x, depth + 1)
    return out
}

function resultBlock(b) {
    let text = '', images = 0
    const content = b.content !== undefined ? b.content : b.output
    if (typeof content === 'string') text = content
    else for (const x of Array.isArray(content) ? content : []) { if (x?.type === 'text' && typeof x.text === 'string') text += (text ? '\n' : '') + x.text; else if (x?.type === 'image') images++ }
    const c = clip(text, MAX_RESULT_CHARS)
    return { type: 'tool_result', id: String(b.tool_use_id || b.call_id || ''), isError: !!b.is_error, text: c.text, cut: c.cut, images }
}

/**
 * Parsed JSONL line -> viewer entry { uuid, role, kind, ts, model, meta, blocks, agentId? }.
 * blocks: text | thinking | tool_use{id,name,input} | tool_result{id,text,isError,cut} | image | notice.
 * A tool_result line also carries `launched` (agent id of an async Agent launch) so the viewer can open the child thread.
 */
export function renderEntry(o, provider = DEFAULT_PROVIDER) {
    const pid = normProvider(provider)
    const c = classify(o, pid)
    if (!c) return null
    const blocks = []
    for (const b of c.blocks) {
        if (!b || typeof b !== 'object') continue
        if (b.type === 'text' && typeof b.text === 'string') blocks.push({ type: 'text', text: b.text })
        else if (b.type === 'thinking') blocks.push({ type: 'thinking', text: String(b.thinking || b.text || ''), redacted: !(b.thinking || b.text) })
        else if (b.type === 'tool_use') blocks.push({ type: 'tool_use', id: String(b.id || ''), name: String(b.name || '?'), input: slimInput(b.input) })
        else if (b.type === 'tool_result') blocks.push(resultBlock(b))
        else if (b.type === 'image') blocks.push({ type: 'image' })
    }
    const p = o.payload && typeof o.payload === 'object' ? o.payload : o
    const msg = o.message || p
    const out = {
        uuid: String(o.uuid || p.id || p.call_id || msg.id || ''), role: c.role, kind: c.kind,
        ts: iso(o.timestamp ?? p.timestamp ?? o.time?.created ?? o.time?.completed ?? o.createdAt),
        model: String(o.message?.model || (pid === 'openai' || isGoogle(pid) ? (p.model || '') : (o.modelID || o.modelId || o.model || ''))), meta: !!o.isMeta, blocks,
    }
    const agentId = o.toolUseResult?.agentId
    if (typeof agentId === 'string') out.launched = agentId
    return out
}

/** Parse one raw line string (as read by byte range) and render it; null when it is not an entry. */
export function renderLine(line, provider = DEFAULT_PROVIDER) {
    try { return renderEntry(JSON.parse(line), provider) } catch { return null }
}
