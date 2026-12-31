// Run: node --test lib/usage-providers.test.mjs   (synthetic fixtures only)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-providers-'))
process.env.NIGHTLY_DB = path.join(tmp, 'n.db')
const ST = await import('./usage-store.mjs')
const PR = await import('./usage-price.mjs')

const newDb = () => {
    const db = new DatabaseSync(':memory:')
    db.exec('CREATE TABLE Setting (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    return db
}
const write = (file, lines) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n') }
const ts = '2026-11-20T10:00:00.000Z'
const all = (db, sql) => db.prepare(sql).all().map((r) => ({ ...r }))

test('gemini: chats and subagents, superseded records counted once, project named by projects.json', async () => {
    const root = path.join(tmp, 'gemini', 'tmp')
    write(path.join(tmp, 'gemini', 'projects.json'), [{ projects: { '/srv/code/game': 'game-1' } }])
    const msg = (output) => ({ id: 'g1', timestamp: ts, type: 'gemini', model: 'gemini-3.1-pro-preview', content: '', tokens: { input: 100, output, cached: 40, thoughts: 3, tool: 0 }, toolCalls: [{ id: 'c1', name: 'read_file', args: { file_path: '/srv/code/game/a' }, status: 'success', result: 'x'.repeat(400) }] })
    write(path.join(root, 'game-1', 'chats', 'session-2026-11-20-abc.jsonl'), [{ sessionId: 'full-id', startTime: ts }, msg(5), msg(10)])
    write(path.join(root, 'game-1', 'chats', 'full-id', 'child.jsonl'), [{ sessionId: 'child', kind: 'subagent' }, { ...msg(7), id: 'g2', toolCalls: [] }])
    const db = newDb()
    const s = await ST.ingest(db, { dirsOverride: [`gemini=${root}`], ch: false })
    assert.equal(s.unreadable, 0)
    assert.deepEqual(all(db, 'SELECT session_id, sidechain, project, input, output, cache_read FROM usage_message ORDER BY sidechain'), [
        { session_id: 'full-id', sidechain: 0, project: 'game', input: 60, output: 13, cache_read: 40 },
        { session_id: 'full-id', sidechain: 1, project: 'game', input: 60, output: 10, cache_read: 40 },
    ])
    assert.equal(all(db, 'SELECT tool FROM usage_tool').length, 1)
})

test('qwen: usageMetadata and function calls', async () => {
    const root = path.join(tmp, 'qwen', 'projects')
    write(path.join(root, '-srv-code-web', 'chats', 'q1.jsonl'), [
        { uuid: 'u1', sessionId: 'q1', timestamp: ts, type: 'assistant', cwd: '/srv/code/web', model: 'qwen3-coder-plus', message: { role: 'model', parts: [{ functionCall: { id: 'f1', name: 'run_shell_command', args: { command: 'ls' } } }] }, usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 8, cachedContentTokenCount: 20 } },
    ])
    const db = newDb()
    await ST.ingest(db, { dirsOverride: [`qwen=${root}`], ch: false })
    assert.deepEqual(all(db, 'SELECT provider, project, input, output, cache_read FROM usage_message'), [{ provider: 'qwen', project: 'web', input: 30, output: 8, cache_read: 20 }])
    assert.equal(all(db, 'SELECT tool FROM usage_tool')[0].tool, 'run_shell_command')
})

test('opencode.db: assistant messages and tool parts, then only what changed', async () => {
    const dir = path.join(tmp, 'oc'); fs.mkdirSync(dir)
    const src = new DatabaseSync(path.join(dir, 'opencode.db'))
    src.exec(`CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT, parent_id TEXT, agent TEXT);
        CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
        CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, data TEXT)`)
    src.prepare('INSERT INTO session_v2 VALUES (?,?,?,?)').run('s1', '/srv/code/api', null, 'build')
    const add = (id, at, providerID, model) => src.prepare('INSERT INTO session_message VALUES (?,?,?,?,?,?)').run(id, 's1', 'assistant', at, at, JSON.stringify({ time: { created: at }, model: { id: model, providerID }, content: [], tokens: { input: 10, output: 4, reasoning: 1, cache: { read: 2, write: 3 } } }))
    add('m1', 1_800_000_000_000, 'ollama', 'deepseek-r1')
    src.prepare('INSERT INTO session_part VALUES (?,?,?,?,?)').run('m1', 's1', 0, 'tool', JSON.stringify({ type: 'tool', id: 't1', name: 'bash', state: { status: 'completed', input: { command: 'ls' }, content: [{ type: 'text', text: 'ok' }] } }))
    const db = newDb()
    const run = () => ST.ingest(db, { dirsOverride: [`opencode=${dir}`], ch: false })
    assert.equal((await run()).messages, 1)
    assert.equal((await run()).changed, 0)
    add('m2', 1_800_000_001_000, 'anthropic', 'claude-sonnet-5')
    assert.equal((await run()).messages, 1)
    assert.deepEqual(all(db, 'SELECT model, project, output, cache_5m FROM usage_message ORDER BY ts'), [
        { model: 'ollama/deepseek-r1', project: 'api', output: 5, cache_5m: 3 },
        { model: 'claude-sonnet-5', project: 'api', output: 5, cache_5m: 3 },
    ])
    assert.equal(all(db, 'SELECT tool FROM usage_tool').length, 1)
    src.close()
})

test('prices: vendors are priced by their own names; a local model costs nothing', () => {
    const p = PR.parsePrices(null)
    assert.equal(PR.priceFor(p, 'ollama/deepseek-r1', 'opencode').price.input, 0)
    assert.equal(PR.priceFor(p, 'gemini-3.1-pro-preview', 'gemini').price.output, 12)
    assert.equal(PR.priceFor(p, 'grok-4.3', 'opencode').price.input, 1.25)
})

test('viewer: gemini and qwen lines index and render like any other session', async () => {
    const P = await import('./transcripts-parse.mjs')
    const g = { id: 'g1', timestamp: ts, type: 'gemini', model: 'gemini-3.1-pro', content: 'hi', tokens: { input: 10, output: 2, cached: 4 }, toolCalls: [{ id: 'c1', name: 'read_file', args: {}, result: 'ok' }] }
    const buf = Buffer.from([{ sessionId: 'x', directories: ['/srv/a'] }, { id: 'u1', timestamp: ts, type: 'user', content: [{ text: 'do it' }] }, g, g].map((o) => JSON.stringify(o) + '\n').join(''))
    const { rows, state } = P.indexChunk(buf, 0, {}, { provider: 'gemini' })
    assert.deepEqual(rows.map((r) => [r.role, r.kind, r.inTok]), [['user', 'text', 0], ['assistant', 'tool_use', 6]])
    assert.equal(state.title, 'do it')
    const q = P.renderEntry({ uuid: 'q', type: 'assistant', timestamp: ts, message: { role: 'model', parts: [{ text: 'thought', thought: true }, { functionCall: { id: 'f', name: 'ls', args: {} } }] } }, 'qwen')
    assert.deepEqual(q.blocks.map((b) => b.type), ['thinking', 'tool_use'])
})
