// Transcript parsers for the Usage tab. Pure: text in, plain rows out. They keep COUNTS, IDS and NAMES only;
// no message text, tool input or tool output is ever returned (the sizes of tool results are, as an estimated token count).
// Claude Code is the original JSONL format; OpenAI/Codex JSONL and OpenCode message JSON are adapted here too, and a
// provider that does not expose token usage still yields message rows marked usage_available = 0.
import { createHash } from 'node:crypto'
import path from 'node:path'
import { DEFAULT_PROVIDER, normProvider, providerReportsUsage } from './providers.mjs'

export const CHARS_PER_TOKEN = 3.5      // tool_result size -> tokens: an estimate (labelled as one in the panel)
export const IMAGE_TOKENS = 1200        // one image block in a tool result
/** Tools that mean "waiting": an assistant message whose tool calls are all of these (or a sleep) counts as idle. */
export const IDLE_TOOLS = new Set(['Monitor', 'Sleep', 'ScheduleWakeup', 'TaskOutput', 'BashOutput', 'KillShell'])

const sha = (s) => createHash('sha1').update(s).digest('hex').slice(0, 12)
const num = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.trunc(Number(v))) : 0)
export const estTokens = (chars) => Math.ceil(chars / CHARS_PER_TOKEN)

/** Project label from a working directory. mode: 'basename' (default), 'hash' (stable opaque id) or 'none'. */
export function projectLabel(cwd, mode = 'basename', fallback = '') {
    if (!cwd) return fallback || '(unknown)'
    if (mode === 'none') return 'project'
    if (mode === 'hash') return 'p-' + sha(cwd).slice(0, 8)
    return path.basename(cwd.replace(/[\\/]+$/, '')) || '(root)'
}

/** Characters in a tool_result's content (string, or blocks of text/image). */
function resultSize(content) {
    if (typeof content === 'string') return { chars: content.length, tokens: estTokens(content.length) }
    let chars = 0, extra = 0
    for (const b of Array.isArray(content) ? content : []) {
        if (b?.type === 'text' && typeof b.text === 'string') chars += b.text.length
        else if (b?.type === 'image') extra += IMAGE_TOKENS
    }
    return { chars, tokens: estTokens(chars) + extra }
}

/** A compaction is logged twice (a boundary marker and the summary message, within milliseconds): one key per 10 s window dedupes them. */
const compactKey = (session, agent, ts) => `c:${session}:${agent}:${Math.floor(ts / 10_000)}`
const isIdle = (name, input) => IDLE_TOOLS.has(name) || (name === 'Bash' && typeof input?.command === 'string' && /^\s*(sleep\s+\d|.*\bsleep\s+\d+\s*(;|&&|$))/.test(input.command) && input.command.length < 200)

/** Parse Claude Code JSONL. Exported as an adapter; `parseTranscript` is the provider-dispatching entry point. */
export function parseClaudeTranscript(text, ctx = {}) {
    const provider = normProvider(ctx.provider || DEFAULT_PROVIDER)
    const state = { skill: '', cwd: '', branch: '', ...(ctx.state || {}) }
    const messages = new Map(), tools = new Map(), results = [], spawns = [], links = [], events = []
    const mode = ctx.projectMode || 'basename'
    for (const raw of text.split('\n')) {
        if (!raw.trim()) continue
        let o
        try { o = JSON.parse(raw) } catch { continue }       // a torn or foreign line: skipped, not fatal
        if (!o || typeof o !== 'object') continue
        if (o.cwd) state.cwd = o.cwd
        if (o.gitBranch) state.branch = o.gitBranch
        const ts = Date.parse(o.timestamp)
        const session = o.sessionId || ctx.sessionId || ''
        const sidechain = !!(o.isSidechain || ctx.sidechain)
        const agentId = o.agentId || ctx.agentId || ''
        const agentType = sidechain ? (ctx.agentType || o.attributionAgent || 'subagent') : (o.attributionAgent || 'main')
        const project = projectLabel(state.cwd, mode, ctx.fallbackProject)

        if (o.type === 'assistant' && o.message && typeof o.message === 'object') {
            const m = o.message, u = m.usage
            if (!u || m.model === '<synthetic>' || !Number.isFinite(ts)) continue
            const key = m.id || o.requestId || o.uuid
            if (!key) continue
            const cc = u.cache_creation || {}
            const totalCache = num(u.cache_creation_input_tokens)
            const c1 = num(cc.ephemeral_1h_input_tokens), c5 = cc.ephemeral_5m_input_tokens !== undefined ? num(cc.ephemeral_5m_input_tokens) : Math.max(0, totalCache - c1)
            const names = [], idleFlags = []
            for (const b of Array.isArray(m.content) ? m.content : []) {
                if (b?.type !== 'tool_use' || !b.name) continue
                names.push(b.name)
                idleFlags.push(isIdle(b.name, b.input))
                if (b.id) {
                    tools.set(b.id, { tool_use_id: b.id, ts, session_id: session, agent_id: agentId, agent_type: agentType, project, model: m.model || '', provider, usage_available: 1, tool: b.name,
                        sig: sha(b.name + JSON.stringify(b.input ?? null)), result_tokens: 0, is_error: 0, has_result: 0, skill: state.skill })
                    if (b.name === 'Skill' && typeof b.input?.skill === 'string') state.skill = b.input.skill.slice(0, 80)
                    if ((b.name === 'Agent' || b.name === 'Task') && typeof b.input?.subagent_type === 'string') spawns.push({ tool_use_id: b.id, subagent_type: b.input.subagent_type.slice(0, 80), provider })
                }
            }
            const prev = messages.get(key)
            const row = {
                msg_key: key, ts, session_id: session, agent_id: agentId, agent_type: agentType, sidechain: sidechain ? 1 : 0, project, branch: state.branch || '',
                model: m.model || o.requestedModel || '', provider, usage_available: 1,
                input: num(u.input_tokens), output: num(u.output_tokens), cache_read: num(u.cache_read_input_tokens),
                cache_5m: c5, cache_1h: c1, thinking: num(u.output_tokens_details?.thinking_tokens), tools: [...new Set([...(prev?.tools ?? []), ...names])],
                stop_reason: m.stop_reason || prev?.stop_reason || '', request_id: o.requestId || prev?.request_id || '', skill: state.skill,
                idle: 0, _n: (prev?._n ?? 0) + names.length, _idle: (prev?._idle ?? 0) + idleFlags.filter(Boolean).length,
            }
            row.idle = row._n > 0 && row._idle === row._n ? 1 : 0
            messages.set(key, row)
        } else if (o.type === 'user' && o.message) {
            const c = o.message.content
            if (o.isCompactSummary) events.push({ key: compactKey(session, agentId, ts), ts, kind: 'compaction', session_id: session, agent_id: agentId, project, provider })
            if (Array.isArray(c)) {
                let hadResult = false
                for (const b of c) {
                    if (b?.type !== 'tool_result' || !b.tool_use_id) continue
                    hadResult = true
                    const { tokens } = resultSize(b.content)
                    const r = { tool_use_id: b.tool_use_id, tokens, is_error: b.is_error ? 1 : 0 }
                    results.push(r)
                    const call = tools.get(b.tool_use_id)
                    if (call) Object.assign(call, { result_tokens: tokens, is_error: r.is_error, has_result: 1 })
                    const aid = o.toolUseResult?.agentId
                    if (typeof aid === 'string' && aid) links.push({ tool_use_id: b.tool_use_id, agent_id: aid })
                }
                if (!hadResult && !o.isMeta && !o.isCompactSummary) state.skill = ''
            } else if (typeof c === 'string' && !o.isMeta && !o.isCompactSummary) {
                const cmd = /<command-name>\s*\/?([^<\s]{1,80})\s*<\/command-name>/.exec(c)
                state.skill = cmd ? '/' + cmd[1] : ''
            }
        } else if (o.type === 'system' && o.subtype === 'compact_boundary') {
            events.push({ key: compactKey(session, agentId, ts), ts, kind: 'compaction', session_id: session, agent_id: agentId, project, provider })
        }
    }
    for (const r of messages.values()) { delete r._n; delete r._idle }
    return { messages, tools, results, spawns, links, events, state }
}

/** OpenAI / Codex JSONL: session_meta / turn_context, response_item messages and tool calls, token_count usage events. */
export function parseOpenAiTranscript(text, ctx = {}) {
    const provider = normProvider(ctx.provider || 'openai')
    const state = { cwd: '', branch: '', model: '', sessionId: '', lastAssistantKey: '', seq: 0, ...(ctx.state || {}) }
    const messages = new Map(), tools = new Map(), results = [], spawns = [], links = [], events = []
    const mode = ctx.projectMode || 'basename'
    const modelOf = (o) => state.model || o?.payload?.model || o?.payload?.response?.model || o?.model || ctx.model || 'gpt-5-codex'
    const pushUsage = (o, u, ts, keyHint) => {
        if (!u || !Number.isFinite(ts)) return
        const session = state.sessionId || ctx.sessionId || o?.payload?.session_id || ''
        const project = projectLabel(state.cwd, mode, ctx.fallbackProject)
        const rawIn = num(u.input_tokens ?? u.prompt_tokens ?? u.input)
        const cached = num(u.cached_input_tokens ?? u.input_tokens_details?.cached_tokens ?? u.cache_read ?? 0)
        const key = keyHint || (state.lastAssistantKey && !messages.has(state.lastAssistantKey) ? state.lastAssistantKey : `oa:${session}:${state.seq++}`)
        const prev = messages.get(key)
        const row = {
            msg_key: key, ts, session_id: session, agent_id: ctx.agentId || '', agent_type: ctx.agentType || 'main', sidechain: ctx.sidechain ? 1 : 0, project,
            branch: state.branch || '', model: modelOf(o), provider, usage_available: 1,
            input: Math.max(0, rawIn - cached), output: num(u.output_tokens ?? u.completion_tokens ?? u.output), cache_read: cached,
            cache_5m: 0, cache_1h: 0, thinking: num(u.reasoning_output_tokens ?? u.output_tokens_details?.reasoning_tokens ?? u.thinking_tokens ?? 0),
            tools: prev?.tools ?? [], stop_reason: prev?.stop_reason || '', request_id: prev?.request_id || '', skill: '', idle: 0,
        }
        messages.set(key, { ...(prev || {}), ...row, tools: prev?.tools ?? [] })
        state.lastAssistantKey = key
    }
    const emitAssistant = (o, p, ts) => {
        if (!Number.isFinite(ts)) return
        const session = state.sessionId || ctx.sessionId || ''
        const project = projectLabel(state.cwd, mode, ctx.fallbackProject)
        const key = p.id || p.item_id || p.message_id || `oa:${session}:${state.seq++}`
        const prev = messages.get(key)
        const toolsNames = [...(prev?.tools ?? [])]
        const row = {
            msg_key: key, ts, session_id: session, agent_id: ctx.agentId || '', agent_type: ctx.agentType || 'main', sidechain: ctx.sidechain ? 1 : 0, project,
            branch: state.branch || '', model: modelOf(o), provider, usage_available: prev?.usage_available ?? 0,
            input: prev?.input ?? 0, output: prev?.output ?? 0, cache_read: prev?.cache_read ?? 0, cache_5m: 0, cache_1h: 0, thinking: prev?.thinking ?? 0,
            tools: toolsNames, stop_reason: prev?.stop_reason || '', request_id: p.request_id || prev?.request_id || '', skill: '', idle: 0,
        }
        messages.set(key, row)
        state.lastAssistantKey = key
    }
    for (const raw of text.split('\n')) {
        if (!raw.trim()) continue
        let o
        try { o = JSON.parse(raw) } catch { continue }
        if (!o || typeof o !== 'object') continue
        const ts = Date.parse(o.timestamp ?? o.time ?? o.created_at ?? '')
        const p = o.payload && typeof o.payload === 'object' ? o.payload : (o.data && typeof o.data === 'object' ? o.data : o)
        if (o.type === 'session_meta' || p.type === 'session_meta') { if (p.id) state.sessionId = p.id; if (p.cwd) state.cwd = p.cwd; continue }
        if (o.type === 'turn_context' || p.type === 'turn_context') { if (p.cwd) state.cwd = p.cwd; if (p.model) state.model = p.model; if (p.git_branch) state.branch = p.git_branch; continue }
        if (o.cwd) state.cwd = o.cwd
        if (o.git_branch) state.branch = o.git_branch
        if (o.model) state.model = o.model
        const type = o.type === 'response_item' || o.type === 'event_msg' ? p.type : o.type
        if (type === 'token_count' || o.type === 'token_count') {
            const info = p.info ?? p.usage ?? o.info
            const last = info?.last_token_usage ?? info?.lastTokenUsage
            const total = info?.total_token_usage ?? info?.totalTokenUsage
            pushUsage(o, last || total || info, ts)
            continue
        }
        if (type === 'response.completed' || type === 'response_completed' || o.type === 'response.completed') {
            const resp = p.response ?? p.resp ?? o.response
            if (resp?.usage) pushUsage(o, resp.usage, ts, resp.id)
            continue
        }
        if (o.usage && (o.type === 'assistant' || o.type === 'message' || o.type === 'response')) {
            pushUsage(o, o.usage, ts, o.id)
            continue
        }
        if (type === 'function_call' || type === 'custom_tool_call' || type === 'tool_call') {
            const id = p.call_id || p.id || p.tool_call_id || sha(raw)
            const name = p.name || p.tool || 'tool'
            const input = typeof p.arguments === 'string' ? (() => { try { return JSON.parse(p.arguments) } catch { return { raw: p.arguments } } })() : (p.arguments ?? p.input ?? {})
            tools.set(id, { tool_use_id: id, ts: Number.isFinite(ts) ? ts : Date.now(), session_id: state.sessionId || ctx.sessionId || '', agent_id: ctx.agentId || '', agent_type: ctx.agentType || 'main',
                project: projectLabel(state.cwd, mode, ctx.fallbackProject), model: modelOf(o), provider, usage_available: 1, tool: name, sig: sha(name + JSON.stringify(input ?? null)), result_tokens: 0, is_error: 0, has_result: 0, skill: '' })
            continue
        }
        if (type === 'function_call_output' || type === 'custom_tool_call_output' || type === 'tool_result') {
            const id = p.call_id || p.tool_call_id || p.id
            if (!id) continue
            const { tokens } = resultSize(p.output ?? p.content ?? '')
            const r = { tool_use_id: id, tokens, is_error: p.is_error ? 1 : 0 }
            results.push(r)
            const call = tools.get(id)
            if (call) Object.assign(call, { result_tokens: tokens, is_error: r.is_error, has_result: 1 })
            continue
        }
        if (type === 'message' || (o.type === 'response_item' && p.role)) {
            const role = p.role || o.role
            if (role === 'assistant') emitAssistant(o, p, ts)
            else if (Number.isFinite(ts) && p.content) {
                // remember the working directory from user messages / tool results when the session has none
            }
            continue
        }
        if (o.type === 'assistant' && o.message) {
            const m = o.message
            if (m.usage) pushUsage(o, m.usage, ts, m.id || o.id)
            else emitAssistant(o, { ...m, id: m.id || o.id }, ts)
            continue
        }
    }
    return { messages, tools, results, spawns, links, events, state }
}

/** OpenCode storage JSON: message files carry {id, sessionID, role, modelID, providerID, tokens:{input,output,reasoning,cache{read,write}}}. */
export function parseOpenCodeTranscript(text, ctx = {}) {
    const provider = normProvider(ctx.provider || 'opencode')
    const state = { cwd: '', branch: '', model: '', sessionId: '', seq: 0, ...(ctx.state || {}) }
    const messages = new Map(), tools = new Map(), results = [], spawns = [], links = [], events = []
    const mode = ctx.projectMode || 'basename'
    let objs = []
    for (const raw of text.split('\n')) {
        if (!raw.trim()) continue
        try { const o = JSON.parse(raw); if (o && typeof o === 'object') objs.push(o) } catch { /* not JSONL */ }
    }
    if (!objs.length) {
        try { const o = JSON.parse(text); if (o && typeof o === 'object') objs = Array.isArray(o) ? o : [o] } catch { /* not JSON */ }
    }
    for (const o of objs) {
        if (o.directory || o.cwd) state.cwd = o.directory || o.cwd
        if (o.title && !o.role) state.title = String(o.title)
        if (o.branch) state.branch = o.branch
        const session = o.sessionID || o.sessionId || o.session_id || ctx.sessionId || o.id && !o.role ? o.id : state.sessionId
        if (o.id && !o.role) state.sessionId = o.id
        if (o.modelID || o.modelId || o.model) state.model = o.modelID || o.modelId || o.model
        const role = o.role || o.message?.role
        const tok = o.tokens || o.usage || o.message?.tokens || o.message?.usage || null
        if (!role || (role !== 'assistant' && !tok)) continue
        const tsRaw = o.time?.created ?? o.time?.completed ?? o.createdAt ?? o.timestamp
        const ts = typeof tsRaw === 'number' ? tsRaw : Date.parse(tsRaw || '')
        if (!Number.isFinite(ts)) continue
        const model = o.modelID || o.modelId || o.model || state.model || o.providerID || ''
        const cached = tok?.cache && typeof tok.cache === 'object' ? tok.cache : {}
        const hasUsage = !!tok
        const row = {
            msg_key: String(o.id || `${ctx.sessionId || 'oc'}:${state.seq}`), ts, session_id: session || ctx.sessionId || '',
            agent_id: o.parentID ? String(o.parentID) : ctx.agentId || '', agent_type: o.agent || (o.parentID ? 'subagent' : (ctx.agentType || 'main')),
            sidechain: o.parentID || ctx.sidechain ? 1 : 0, project: projectLabel(state.cwd, mode, ctx.fallbackProject), branch: state.branch || '',
            model, provider, usage_available: hasUsage || providerReportsUsage(provider) ? 1 : 0,
            input: num(tok?.input ?? tok?.input_tokens ?? tok?.prompt_tokens), output: num(tok?.output ?? tok?.output_tokens ?? tok?.completion_tokens),
            cache_read: num(cached.read ?? tok?.cache_read ?? tok?.cache_read_input_tokens ?? 0), cache_5m: num(cached.write ?? tok?.cache_write ?? 0), cache_1h: 0,
            thinking: num(tok?.reasoning ?? tok?.reasoning_tokens ?? 0), tools: [], stop_reason: o.finish || o.stop_reason || '', request_id: o.requestID || '', skill: '', idle: 0,
        }
        if (messages.has(row.msg_key)) state.seq++
        if (!messages.has(row.msg_key)) row.msg_key = row.msg_key || `oc:${state.seq++}`
        messages.set(row.msg_key, row)
        const partList = Array.isArray(o.parts) ? o.parts : Array.isArray(o.content) ? o.content : []
        for (const b of partList) {
            if (!b || typeof b !== 'object') continue
            const tname = b.tool || b.name || b.toolName
            if ((b.type === 'tool' || b.type === 'tool_use' || b.type === 'tool-invocation') && tname) {
                row.tools.push(String(tname))
                const id = String(b.callID || b.id || b.toolUseId || sha(row.msg_key + tname))
                const input = b.state?.input ?? b.input ?? {}
                tools.set(id, { tool_use_id: id, ts, session_id: row.session_id, agent_id: row.agent_id, agent_type: row.agent_type, project: row.project, model: row.model,
                    provider, usage_available: row.usage_available, tool: String(tname), sig: sha(tname + JSON.stringify(input ?? null)), result_tokens: 0, is_error: 0, has_result: 0, skill: '' })
                const out = b.state?.output ?? b.output
                if (typeof out === 'string') {
                    const { tokens } = resultSize(out)
                    const r = { tool_use_id: id, tokens, is_error: b.state?.status === 'error' ? 1 : 0 }
                    results.push(r); Object.assign(tools.get(id), { result_tokens: tokens, is_error: r.is_error, has_result: 1 })
                }
            }
        }
    }
    return { messages, tools, results, spawns, links, events, state }
}

/** A tool call of a Gemini/Qwen record, as a usage_tool row. */
function toolRow(row, id, name, input) {
    return { tool_use_id: id, ts: row.ts, session_id: row.session_id, agent_id: row.agent_id, agent_type: row.agent_type, project: row.project, model: row.model,
        provider: row.provider, usage_available: row.usage_available, tool: name, sig: sha(name + JSON.stringify(input ?? null)), result_tokens: 0, is_error: 0, has_result: 0, skill: '' }
}

/** Google-style token counts. The prompt count INCLUDES the cached part, so it is taken off the input. */
function googleTokens(input, cached, output, thinking) {
    const c = num(cached)
    return { input: Math.max(0, num(input) - c), cache_read: c, output: num(output) + num(thinking), thinking: num(thinking), cache_5m: 0, cache_1h: 0 }
}

/**
 * Gemini CLI chats (~/.gemini/tmp/<project>/chats/session-*.jsonl): one metadata line, then message records where a later
 * record with the same id replaces the earlier one. `$set` / `$patch` / `$rewindTo` lines edit the history; what was
 * spent stays spent, so a rewound or removed message keeps its tokens here. Legacy sessions are one whole JSON object.
 */
export function parseGeminiTranscript(text, ctx = {}) {
    const provider = normProvider(ctx.provider || 'gemini')
    const state = { cwd: '', model: '', sessionId: '', ...(ctx.state || {}) }
    const messages = new Map(), tools = new Map(), results = [], spawns = [], links = [], events = []
    const mode = ctx.projectMode || 'basename'
    let objs = []
    try { const whole = JSON.parse(text); objs = [whole, ...(whole?.messages ?? [])] } catch {
        for (const raw of text.split('\n')) {
            if (!raw.trim()) continue
            try { objs.push(JSON.parse(raw)) } catch { /* torn line */ }
        }
    }
    objs = objs.flatMap((o) => (Array.isArray(o?.$set?.messages) ? o.$set.messages : [o]))
    for (const o of objs) {
        if (!o || typeof o !== 'object') continue
        if (o.sessionId) state.sessionId = o.sessionId
        if (Array.isArray(o.directories) && o.directories[0]) state.cwd = o.directories[0]
        if (o.type !== 'gemini' || !o.id) continue
        const ts = Date.parse(o.timestamp)
        if (!Number.isFinite(ts)) continue
        if (o.model) state.model = o.model
        // The file is named session-<date>-<short id> while a subagent sits in a folder named by the parent's full id: the id inside wins.
        const sid = ctx.sidechain ? ctx.sessionId : state.sessionId || ctx.sessionId
        const t = o.tokens
        const row = {
            msg_key: `gm:${sid}:${o.id}`, ts, session_id: sid, agent_id: ctx.agentId || '',
            agent_type: ctx.agentType || (ctx.sidechain ? 'subagent' : 'main'), sidechain: ctx.sidechain ? 1 : 0,
            project: projectLabel(state.cwd, mode, ctx.fallbackProject), branch: '', model: o.model || state.model, provider, usage_available: t ? 1 : 0,
            // `tool` tokens are tool output fed back to the model: part of the input.
            ...googleTokens(num(t?.input) + num(t?.tool), t?.cached, t?.output, t?.thoughts),
            tools: [], stop_reason: '', request_id: '', skill: '', idle: 0,
        }
        messages.set(row.msg_key, row)
        for (const call of Array.isArray(o.toolCalls) ? o.toolCalls : []) {
            if (!call?.name) continue
            const id = String(call.id || sha(row.msg_key + call.name + JSON.stringify(call.args ?? null)))
            row.tools.push(String(call.name))
            const tr = toolRow(row, `gm:${row.session_id}:${id}`, String(call.name), call.args)
            tools.set(tr.tool_use_id, tr)
            if (call.result != null) {
                const out = typeof call.result === 'string' ? call.result : JSON.stringify(call.result)
                const r = { tool_use_id: tr.tool_use_id, tokens: estTokens(out.length), is_error: call.status === 'error' ? 1 : 0 }
                results.push(r)
                Object.assign(tr, { result_tokens: r.tokens, is_error: r.is_error, has_result: 1 })
            }
        }
    }
    return { messages, tools, results, spawns, links, events, state }
}

/** Qwen Code chats (<project>/chats/<session>.jsonl): {type, message:{role, parts}, usageMetadata, model, cwd}. */
export function parseQwenTranscript(text, ctx = {}) {
    const provider = normProvider(ctx.provider || 'qwen')
    const state = { cwd: '', branch: '', model: '', ...(ctx.state || {}) }
    const messages = new Map(), tools = new Map(), results = [], spawns = [], links = [], events = []
    const mode = ctx.projectMode || 'basename'
    for (const raw of text.split('\n')) {
        if (!raw.trim()) continue
        let o
        try { o = JSON.parse(raw) } catch { continue }
        if (!o || typeof o !== 'object') continue
        if (o.cwd) state.cwd = o.cwd
        if (o.gitBranch) state.branch = o.gitBranch
        if (o.model) state.model = o.model
        const ts = Date.parse(o.timestamp)
        const parts = Array.isArray(o.message?.parts) ? o.message.parts : []
        for (const b of parts) {
            const res = b?.functionResponse
            if (!res?.id) continue
            const r = { tool_use_id: `qw:${res.id}`, tokens: estTokens(JSON.stringify(res.response ?? '').length), is_error: res.response?.error ? 1 : 0 }
            results.push(r)
            const call = tools.get(r.tool_use_id)
            if (call) Object.assign(call, { result_tokens: r.tokens, is_error: r.is_error, has_result: 1 })
        }
        if (o.type !== 'assistant' || !o.uuid || !Number.isFinite(ts)) continue
        const u = o.usageMetadata
        const sidechain = !!(o.isSidechain || ctx.sidechain)
        const row = {
            msg_key: `qw:${o.uuid}`, ts, session_id: o.sessionId || ctx.sessionId || '', agent_id: o.agentId || ctx.agentId || '',
            agent_type: ctx.agentType || (sidechain ? 'subagent' : 'main'), sidechain: sidechain ? 1 : 0,
            project: projectLabel(state.cwd, mode, ctx.fallbackProject), branch: state.branch, model: state.model, provider, usage_available: u ? 1 : 0,
            ...googleTokens(u?.promptTokenCount, u?.cachedContentTokenCount, u?.candidatesTokenCount, u?.thoughtsTokenCount),
            tools: [], stop_reason: '', request_id: '', skill: '', idle: 0,
        }
        messages.set(row.msg_key, row)
        for (const b of parts) {
            const call = b?.functionCall
            if (!call?.name) continue
            row.tools.push(String(call.name))
            const tr = toolRow(row, `qw:${call.id || sha(row.msg_key + call.name)}`, String(call.name), call.args)
            tools.set(tr.tool_use_id, tr)
        }
    }
    return { messages, tools, results, spawns, links, events, state }
}

/**
 * Rows of OpenCode's SQLite database (opencode.db), read by lib/usage-store.mjs: sessions {id, directory, parent_id, agent},
 * messages {id, session_id, type, time_created, data} and tool parts {message_id, data}. Only counts, ids and names are kept.
 */
export function parseOpenCodeDb({ sessions = [], messages: rows = [], parts = [] }, ctx = {}) {
    const provider = normProvider(ctx.provider || 'opencode')
    const messages = new Map(), tools = new Map(), results = [], spawns = [], links = [], events = []
    const mode = ctx.projectMode || 'basename'
    const json = (t) => { try { return JSON.parse(t) || {} } catch { return {} } }
    const bySession = new Map(sessions.map((s) => [s.id, s]))
    const byId = new Map()
    for (const m of rows) {
        if (m.type !== 'assistant' && m.type !== 'compaction') continue
        const d = json(m.data), t = d.tokens
        if (m.type === 'compaction' && !t) continue
        const s = bySession.get(m.session_id) ?? {}
        const child = !!s.parent_id
        const id = typeof d.model === 'object' ? d.model?.id ?? '' : d.model ?? ''
        const row = {
            msg_key: String(m.id), ts: Number(d.time?.created ?? m.time_created), session_id: s.parent_id || m.session_id, agent_id: child ? m.session_id : '',
            agent_type: child ? d.agent || s.agent || 'subagent' : 'main', sidechain: child ? 1 : 0, project: projectLabel(s.directory, mode, ctx.fallbackProject), branch: '',
            // A local model costs nothing: say where it ran, so it is not priced like the hosted one of the same name.
            model: d.model?.providerID === 'ollama' ? `ollama/${id}` : String(id), provider, usage_available: t ? 1 : 0,
            input: num(t?.input), output: num(t?.output) + num(t?.reasoning), cache_read: num(t?.cache?.read), cache_5m: num(t?.cache?.write), cache_1h: 0,
            thinking: num(t?.reasoning), tools: [], stop_reason: d.finish || '', request_id: '', skill: '', idle: 0,
        }
        messages.set(row.msg_key, row)
        byId.set(m.id, row)
    }
    for (const p of parts) {
        const row = byId.get(p.message_id)
        const d = json(p.data)
        if (!row || d.type !== 'tool' || !d.name) continue
        row.tools.push(String(d.name))
        const tr = toolRow(row, `oc:${d.id || sha(row.msg_key + d.name)}`, String(d.name), d.state?.input)
        tools.set(tr.tool_use_id, tr)
        if (d.state?.status === 'completed' || d.state?.status === 'error') {
            const { tokens } = resultSize(d.state.content ?? '')
            const r = { tool_use_id: tr.tool_use_id, tokens, is_error: d.state.status === 'error' ? 1 : 0 }
            results.push(r)
            Object.assign(tr, { result_tokens: tokens, is_error: r.is_error, has_result: 1 })
        }
    }
    return { messages, tools, results, spawns, links, events, state: {} }
}

/** Provider-dispatching parser. ctx.provider defaults to claude-code (the original format). */
export function parseTranscript(text, ctx = {}) {
    const provider = normProvider(ctx.provider || DEFAULT_PROVIDER)
    if (provider === 'claude-code') return parseClaudeTranscript(text, { ...ctx, provider })
    if (provider === 'openai') return parseOpenAiTranscript(text, { ...ctx, provider })
    if (provider === 'opencode') return parseOpenCodeTranscript(text, { ...ctx, provider })
    if (provider === 'gemini') return parseGeminiTranscript(text, { ...ctx, provider })
    if (provider === 'qwen') return parseQwenTranscript(text, { ...ctx, provider })
    // An unknown/custom provider: adapt whichever shape the files resemble, but only trust usage when it is present.
    const r = /"type"\s*:\s*"(?:session_meta|response_item|event_msg|token_count)"/.test(text) || /"tokens"\s*:/.test(text)
        ? (/"type"\s*:\s*"session_meta"/.test(text) ? parseOpenAiTranscript(text, { ...ctx, provider }) : parseOpenCodeTranscript(text, { ...ctx, provider }))
        : parseClaudeTranscript(text, { ...ctx, provider })
    const expose = providerReportsUsage(provider)
    for (const row of r.messages.values()) {
        row.provider = provider
        const sum = num(row.input) + num(row.output) + num(row.cache_read) + num(row.cache_5m) + num(row.cache_1h)
        row.usage_available = expose || sum > 0 ? 1 : 0
    }
    for (const row of r.tools.values()) row.provider = provider
    for (const e of r.events) e.provider = provider
    return r
}
