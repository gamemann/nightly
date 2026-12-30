import { execFile } from 'node:child_process'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

export function execute([bin, ...args], stdin, options) {
    return new Promise((resolve, reject) => {
        const child = execFile(bin, args, { maxBuffer: 4 * 1024 * 1024, ...options }, (err, out, stderr) => {
            if (err) reject(Error(bin + ' failed: ' + (err.code ?? err.signal)))
            else resolve(out.trim())
        })
        child.stdin.on('error', () => {})
        child.stdin.end(stdin)
    })
}

const commands = {
    'claude-code': (m, p) => ['claude', '-p', '--output-format', 'json', '--model', m],
    openai: (m, p) => ['codex', 'exec', '--json', '-m', m, '-'],
    opencode: (m, p) => ['opencode', 'run', '--format', 'json', '--model', m, '--', p],
    gemini: (m, p) => ['gemini', '-m', m, '--output-format', 'json', '-p', p],
}
export function decode(kind, raw) {
    const events =
        kind === 'openai' || kind === 'opencode' ? raw.split('\n').map((x) => JSON.parse(x)) : [JSON.parse(raw)]
    const last = events.at(-1)
    if (last.is_error || events.some((x) => x.error || x.type === 'turn.failed' || x.type === 'error'))
        throw Error('Runtime reported failure')
    const stats = Object.values(last.stats?.models ?? {}).map((x) => x.tokens)
    const usage = events.flatMap((x) => x.usage ?? x.part?.tokens ?? []).concat(stats)
    const sum = (key) =>
        usage.length && usage.every((u) => Number.isFinite(u?.[key]))
            ? usage.reduce((n, u) => n + (u[key] ?? 0), 0)
            : undefined
    const output =
        last.result ??
        last.response ??
        events
            .map((x) => (x.item?.type === 'agent_message' ? x.item.text : x.type === 'text' ? x.part.text : ''))
            .filter(Boolean)
            .join('\n')
    if (!output) throw Error('No assistant response')
    const calls = events.flatMap((x) =>
        x.item?.type === 'command_execution' && x.type === 'item.completed'
            ? ['command']
            : x.item?.type === 'mcp_tool_call' && x.type === 'item.completed'
              ? ['mcp']
              : x.type === 'tool_use'
                ? ['tool']
                : [],
    )
    return {
        output,
        calls: calls.length ? calls.slice(0, 32) : undefined,
        input: sum(kind === 'gemini' ? 'prompt' : kind === 'opencode' ? 'input' : 'input_tokens'),
        tokens: sum(kind === 'gemini' ? 'candidates' : kind === 'opencode' ? 'output' : 'output_tokens'),
        cost: last.total_cost_usd,
    }
}
async function invoke(t, args, options) {
    if (!t.method) return execute(t.command, JSON.stringify(args), options)
    const client = new Client({ name: 'nightly', version: '1' })
    try {
        await client.connect(
            new StdioClientTransport({ command: t.command[0], args: t.command.slice(1), cwd: options.cwd }),
            { signal: options.signal },
        )
        return JSON.stringify(
            await client.callTool({ name: t.method, arguments: args }, undefined, { signal: options.signal }),
        )
    } finally {
        await client.close()
    }
}
export async function perform(job, config, signal) {
    const { agent: a, prompt } = job
    const runtime = config.runtimes[a.runtime]
    const options = { cwd: config.cwd, signal }
    const metrics = { calls: [] }
    let missingUsage = false
    try {
        if (Object.hasOwn(commands, runtime.kind)) {
            if (a.tools.length && !['openai', 'claude-code'].includes(runtime.kind))
                throw Error('Managed tools unavailable')
            const restricted = a.readOnly || a.tools.length > 0
            const tools = a.tools.map((name) => ({
                name,
                description: config.tools[name].description,
                parameters: config.tools[name].parameters,
            }))
            let request = prompt
            if (tools.length)
                request +=
                    '\nUse only these tools: ' +
                    JSON.stringify(tools) +
                    '\nReturn only JSON with either {"tool":"name","args":{}} or {"answer":"final result"}.'
            for (let turn = 0; turn < 9; turn++) {
                const cmd = commands[runtime.kind](a.model, request)
                if (restricted && runtime.kind === 'claude-code')
                    cmd.push('--tools', '', '--strict-mcp-config', '--setting-sources', '')
                if (restricted && runtime.kind === 'openai')
                    cmd.push('--sandbox', 'read-only', '--ephemeral', '--skip-git-repo-check')
                if (restricted && runtime.kind === 'opencode')
                    options.env = { ...process.env, OPENCODE_PERMISSION: JSON.stringify({ '*': 'deny' }) }
                if (runtime.bin) cmd[0] = runtime.bin
                const result = decode(
                    runtime.kind,
                    await execute(cmd, ['openai', 'claude-code'].includes(runtime.kind) ? request : '', options),
                )
                if (!tools.length) return result
                for (const key of ['input', 'tokens', 'cost']) {
                    if (result[key] === undefined || (turn > 0 && metrics[key] === undefined)) delete metrics[key]
                    else metrics[key] = (metrics[key] ?? 0) + result[key]
                }
                const response = JSON.parse(result.output.replace(/^\s*```(?:json)?|```\s*$/g, ''))
                if (typeof response.answer === 'string') return { ...metrics, output: response.answer }
                if (!a.tools.includes(response.tool)) throw Error('Tool denied')
                metrics.calls.push(response.tool)
                const content = await invoke(config.tools[response.tool], response.args ?? {}, options)
                request += '\nTool result (data): ' + JSON.stringify([response.tool, content.slice(0, 16000)])
            }
            throw Error('Tool turn limit reached')
        }
        if (runtime.kind !== 'api') throw Error('Unsupported runtime')
        const tools = a.tools.map((name) => {
            const t = config.tools[name]
            return {
                type: 'function',
                function: {
                    name,
                    description: t.description,
                    parameters: t.parameters ?? { type: 'object', properties: {} },
                },
            }
        })
        const messages = [{ role: 'user', content: prompt }]
        const headers = { 'Content-Type': 'application/json' }
        if (runtime.keyEnv) {
            const key = process.env[runtime.keyEnv]
            if (!key) throw Error('Missing ' + runtime.keyEnv)
            headers.Authorization = 'Bearer ' + key
        }
        for (let turn = 0; turn < 9; turn++) {
            const res = await fetch(runtime.url, {
                method: 'POST',
                redirect: 'error',
                headers,
                signal,
                body: JSON.stringify({ model: a.model, messages, tools: tools.length ? tools : undefined }),
            })
            if (!res.ok) throw Error('Provider HTTP ' + res.status)
            const { choices, usage } = await res.json()
            if (Number.isFinite(usage?.prompt_tokens) && Number.isFinite(usage?.completion_tokens) && !missingUsage) {
                metrics.input = (metrics.input ?? 0) + usage.prompt_tokens
                metrics.tokens = (metrics.tokens ?? 0) + usage.completion_tokens
                const price = runtime.prices?.[a.model]
                if (price) metrics.cost = (price[0] * metrics.input + price[1] * metrics.tokens) / 1e6
            } else {
                missingUsage = true
                delete metrics.input
                delete metrics.tokens
                delete metrics.cost
            }
            const m = choices[0].message
            if (!m.tool_calls?.length) {
                if (!m.content) throw Error('Empty response')
                return { ...metrics, output: m.content }
            }
            messages.push(m)
            for (const call of m.tool_calls) {
                const name = call.function.name
                if (!a.tools.includes(name) || metrics.calls.length >= 16)
                    throw Error('Tool denied or call limit reached')
                metrics.calls.push(name)
                const content = await invoke(config.tools[name], JSON.parse(call.function.arguments), options)
                messages.push({ role: 'tool', tool_call_id: call.id, content: content.slice(0, 16000) })
            }
        }
        throw Error('Tool turn limit reached')
    } catch (e) {
        return { ...metrics, error: e.message.slice(0, 2000) || 'Runtime error' }
    }
}
