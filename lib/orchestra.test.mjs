import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { memDb, addItem } from './testdb.mjs'
import { dispatch, validate } from './orchestra.mjs'
import { perform, decode } from './orchestra-runtime.mjs'

const agent = {
    name: 'lead',
    runtime: 'local',
    model: 'model',
    requires: ['gpu'],
    tools: ['echo'],
    skills: ['review'],
    memory: 'remember',
}
const step = { name: 'a', agent: 'lead', prompt: 'first' }
const plan = {
    name: 'plan',
    goal: 'test',
    agents: [agent],
    skills: [{ name: 'review', body: 'check' }],
    steps: [
        step,
        { ...step, name: 'b', retries: 1 },
        { ...step, name: 'c', after: ['a', 'b'], approval: true },
        { ...step, name: 'd', after: ['a'], when: 'failure' },
    ],
}
const worker = { name: 'node', runtimes: ['local'], managed: ['local'], caps: ['gpu'], tools: ['echo'] }
function fixture() {
    const db = memDb()
    const call = (op, x = {}) => dispatch(db, { ...x, op })
    const pull = () => call('claim', { worker })
    const list = () => call('list').runs[0]
    return { call, pull, list, db }
}
test('parallel claims, retries, approval, context, linked item, terminal note', () => {
    const { call, pull, list, db } = fixture()
    addItem(db, { key: 'ticket', body: 'linked context' })
    const run = call('start', { plan: { ...plan, item: 'ticket' } })
    assert.equal(call('claim', { worker: { ...worker, caps: [] } }), null)
    assert.equal(call('claim', { worker: { ...worker, tools: [] } }), null)
    const a = pull(),
        b = pull()
    assert.match(a.prompt, /linked context/)
    assert.equal(pull(), null)
    assert.equal(list().steps[0].token, undefined)
    call('finish', { ...a, result: { output: 'ok' } })
    call('finish', { ...b, result: { error: 'retry' } })
    const retry = pull()
    assert.throws(() => call('finish', { ...b, result: { output: 'late' } }))
    call('beat', retry)
    call('finish', { ...retry, result: { output: 'second' } })
    assert.equal(pull(), null)
    call('approve', { run, name: 'c' })
    const c = pull()
    assert.match(c.prompt, /second/)
    call('finish', { ...c, result: { output: 'done' } })
    assert.equal(list().status, 'done')
    assert.equal(list().steps[3].status, 'skipped')
    assert.equal(call('output', { run, name: 'b', attempt: 1 }), 'second')
    assert.equal(db.prepare('SELECT count(*) n FROM Note').get().n, 1)
})
test('lease expiration triggers failure branch, cancellation fences late results', () => {
    const { call, pull, db, list } = fixture()
    const run = call('start', { plan: { ...plan, steps: [step, plan.steps[3]] } })
    const a = pull()
    db.exec("UPDATE OrchestraRun SET state=json_set(state,'$.steps[0].until','2000-01-01')")
    assert.equal(pull().name, 'd')
    call('cancel', { run })
    assert.equal(list().status, 'cancelled')
    assert.throws(() => call('finish', { ...a, result: { output: 'late' } }))
})
test('validated planner draft waits for explicit launch', () => {
    const { pull, call, list } = fixture()
    assert.throws(() => validate({ ...plan, steps: [{ ...step, after: ['a'] }] }))
    call('plan', { plan })
    call('finish', { ...pull(), result: { output: JSON.stringify([step]) } })
    assert.equal(list().proposal.steps.length, 1)
    assert.equal(pull(), null)
})
test('API tool loop, token and price accounting, access denial', async (t) => {
    let n = 0
    const server = createServer((req, res) => {
        const message =
            ++n === 2 ? { content: 'done' } : { tool_calls: [{ id: '1', function: { name: 'echo', arguments: '{}' } }] }
        res.end(JSON.stringify({ usage: { prompt_tokens: 2, completion_tokens: 1 }, choices: [{ message }] }))
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => server.close())
    const cfg = {
        tools: { echo: { command: ['cat'] } },
        runtimes: {
            local: { kind: 'api', url: 'http://127.0.0.1:' + server.address().port, prices: { model: [1, 2] } },
        },
    }
    const go = (agent) => perform({ agent, prompt: 'test' }, cfg, AbortSignal.timeout(5000))
    assert.deepEqual(await go(agent), { output: 'done', calls: ['echo'], input: 4, tokens: 2, cost: 8e-6 })
    assert.match((await go({ ...agent, tools: [] })).error, /denied/)
})
test('CLI event formats', () => {
    assert.equal(
        decode('openai', '{"item":{"type":"agent_message","text":"ok"}}\n{"usage":{"output_tokens":12}}').tokens,
        12,
    )
    assert.equal(decode('claude-code', '{"result":"ok"}').output, 'ok')
    assert.equal(decode('opencode', '{"type":"text","part":{"text":"ok"}}').output, 'ok')
    assert.equal(decode('gemini', '{"response":"ok"}').output, 'ok')
})

test('delegation validates the plan before scheduling, retains the lead result and honors approvals', () => {
    const { call, pull, list } = fixture()
    const run = call('delegate', { plan })
    const lead = pull()
    assert.deepEqual(lead.agent.tools, [])
    call('finish', { ...lead, result: { output: JSON.stringify([{ ...step, approval: true }]) } })
    assert.equal(list().steps[0].status, 'done')
    assert.equal(pull(), null)
    call('approve', { run, name: 'a' })
    const job = pull()
    assert.deepEqual(job.agent.tools, ['echo'])
    call('finish', { ...job, result: { output: 'ok' } })
    assert.equal(list().status, 'done')
    assert.equal(call('output', { run, name: 'a', attempt: 0 }), 'ok')
})

test('invalid delegation never dispatches a proposed assignment', () => {
    const { call, pull, list } = fixture()
    call('delegate', { plan })
    call('finish', { ...pull(), result: { output: JSON.stringify([{ ...step, agent: 'unknown' }]) } })
    assert.equal(list().status, 'failed')
    assert.equal(pull(), null)
})
