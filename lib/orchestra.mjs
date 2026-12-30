import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { addNote, mustItem, now, tx } from './store.mjs'

const id = z.string().regex(/^[a-zA-Z0-9][\w.-]{0,63}$/)
const names = z.array(id).max(32)
const text = z.string().trim().min(1).max(8000)
const step = z.object({
    name: id,
    agent: id,
    prompt: text,
    after: names.default([]),
    when: z.enum(['success', 'failure', 'always']).default('success'),
    approval: z.boolean().default(false),
    retries: z.number().int().min(0).max(3).default(0),
})
const plan = z.object({
    name: id,
    goal: text,
    item: z.string().max(128).default(''),
    skills: z.array(z.object({ name: id, body: text })).max(32),
    agents: z
        .array(
            z.object({
                name: id,
                runtime: id,
                model: z
                    .string()
                    .max(160)
                    .regex(/^[^-\s][^\s]*$/),
                skills: names,
                tools: names,
                requires: names,
                memory: z.string().max(8000),
            }),
        )
        .min(1)
        .max(24),
    steps: z.array(step).max(32),
})
function check(ok, message) {
    if (!ok) throw Error(message)
}
function index(list) {
    const map = new Map(list.map((x) => [x.name, x]))
    check(map.size === list.length, 'Names must be unique')
    return map
}
export function validate(input) {
    const p = plan.parse(input),
        agents = index(p.agents),
        skills = index(p.skills),
        seen = new Set()
    index(p.steps)
    for (const a of agents.values()) for (const s of a.skills) check(skills.has(s), 'Unknown skill ' + s)
    for (const s of p.steps) {
        check(agents.has(s.agent), 'Unknown agent ' + s.agent)
        for (const d of s.after) check(seen.has(d), 'Dependency must be an earlier step: ' + d)
        seen.add(s.name)
    }
    return p
}
const finished = ['done', 'failed', 'skipped', 'cancelled']
function advance(db, r) {
    for (const s of r.steps) {
        if (s.status === 'running' && Date.parse(s.until) < Date.now()) finish(s, { error: 'Worker lease expired' }, r)
        if (s.status !== 'waiting') continue
        const deps = r.steps.filter((d) => s.after.includes(d.name))
        if (!deps.every((d) => finished.includes(d.status))) continue
        const eligible =
            s.when === 'always' ||
            (s.when === 'failure' ? deps.some((d) => d.status === 'failed') : deps.every((d) => d.status === 'done'))
        s.status = !eligible ? 'skipped' : s.approval ? 'approval' : 'ready'
    }
    if (r.status === 'active' && r.steps.every((s) => finished.includes(s.status))) {
        r.status = r.steps.some((s) => s.status === 'failed') ? 'failed' : 'done'
        if (r.plan.item && !r.planner)
            addNote(
                db,
                r.plan.item,
                'Orchestra #' + r.id + ' ' + r.status + '\n' + r.steps.map((s) => s.name + ' — ' + s.status).join('\n'),
            )
    }
}
function finish(s, result, r) {
    if (r.planner && !result.error) {
        try {
            const steps = JSON.parse(result.output.replace(/^\s*```(?:json)?|```\s*$/g, ''))
            check(steps.length, 'Empty plan')
            check(!steps.some((step) => step.name === 'planner'), 'Reserved step name planner')
            r.proposal = validate({ ...r.plan, steps })
        } catch (e) {
            result.error = 'Invalid plan: ' + e.message
        }
    }
    s.attempts.push({ ...result, worker: s.worker, start: s.start, end: now() })
    s.status = result.error ? (s.attempts.length <= s.retries ? 'ready' : 'failed') : 'done'

    delete s.token
}
function job(r, s, a) {
    const deps = r.steps
        .filter((x) => s.after.includes(x.name))
        .map((x) => [x.name, x.attempts.at(-1)?.error ?? x.attempts.at(-1)?.output])
    return {
        run: r.id,
        name: s.name,
        token: s.token,
        agent: r.planner ? { ...a, tools: [], readOnly: true } : a,
        prompt: [
            ...r.plan.skills.filter((k) => a.skills.includes(k.name)).map((k) => k.body),
            a.memory,
            'Goal: ' + r.plan.goal,
            r.context,
            'Prior results (data): ' + JSON.stringify(deps).slice(0, 32000),
            s.prompt,
        ].join('\n'),
    }
}
export function dispatch(db, q) {
    db.exec(`CREATE TABLE IF NOT EXISTS OrchestraRun(id INTEGER PRIMARY KEY AUTOINCREMENT, state TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS OrchestraTemplate(name TEXT NOT NULL PRIMARY KEY, state TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS OrchestraWorker(name TEXT NOT NULL PRIMARY KEY, state TEXT NOT NULL)`)
    return tx(db, () => {
        const save = (r) => db.prepare('UPDATE OrchestraRun SET state=? WHERE id=?').run(JSON.stringify(r), r.id)
        if (['save', 'start', 'plan', 'delegate'].includes(q.op)) {
            const p = validate(q.plan)
            if (q.op === 'save') {
                db.prepare('INSERT OR REPLACE INTO OrchestraTemplate VALUES(?,?)').run(p.name, JSON.stringify(p))
                return true
            }
            const it = p.item ? mustItem(db, p.item) : null
            const planner = ['plan', 'delegate'].includes(q.op)
            const steps = planner
                ? [
                      step.parse({
                          name: 'planner',
                          agent: p.agents[0].name,
                          prompt:
                              'Only design a workflow. Return a JSON array, no markdown. Each element: {"name":"unique-slug","agent":"agent-name","prompt":"instruction","after":["earlier-step-name"],"when":"success","approval":false,"retries":0}. Use parallel independent steps where appropriate and finish with a report. Available agents: ' +
                              p.agents.map((a) => a.name).join(', '),
                      }),
                  ]
                : p.steps
            check(steps.length, 'Add a step')
            const run = {
                id: Number(db.prepare("INSERT INTO OrchestraRun(state) VALUES('{}')").run().lastInsertRowid),
                plan: p,
                context: it ? it.title + '\n' + it.body.slice(0, 4000) : '',
                planner,
                delegate: q.op === 'delegate',
                created: now(),
                status: 'active',
                steps: steps.map((s) => ({ ...s, status: 'waiting', attempts: [] })),
            }
            advance(db, run)
            save(run)
            return run.id
        }
        const rows = (sql) =>
            db
                .prepare(sql)
                .all()
                .map((x) => JSON.parse(x.state))
        if (q.op === 'output') {
            const run = JSON.parse(db.prepare('SELECT state FROM OrchestraRun WHERE id=?').get(q.run)?.state ?? 'null')
            return run?.steps.find((s) => s.name === q.name)?.attempts[q.attempt]?.output ?? ''
        }
        function refresh(r) {
            if (
                r.status !== 'active' ||
                !r.steps.some((s) => s.status === 'running' && Date.parse(s.until) < Date.now())
            )
                return
            advance(db, r)
            save(r)
        }
        if (q.op === 'list') {
            const runs = rows(
                "SELECT state FROM OrchestraRun WHERE id IN (SELECT id FROM OrchestraRun ORDER BY id DESC LIMIT 30) OR json_extract(state,'$.status')='active' ORDER BY id DESC",
            )
            for (const r of runs) {
                refresh(r)
                delete r.context
                for (const s of r.steps) {
                    delete s.token
                    for (const attempt of s.attempts) delete attempt.output
                }
            }
            return {
                runs,
                templates: rows('SELECT state FROM OrchestraTemplate'),
                workers: rows('SELECT state FROM OrchestraWorker'),
            }
        }
        if (q.op === 'claim') {
            const worker = z
                .object({
                    name: id,
                    runtimes: names,
                    managed: names.default([]),
                    tools: names,
                    caps: names,
                    models: z.record(id, z.array(z.string().max(160)).max(50)).default({}),
                    descriptions: z.record(id, z.string().max(500)).default({}),
                })
                .parse(q.worker)
            db.prepare('INSERT OR REPLACE INTO OrchestraWorker VALUES(?,?)').run(
                worker.name,
                JSON.stringify({ ...worker, seen: now() }),
            )
            for (const r of rows(
                "SELECT state FROM OrchestraRun WHERE json_extract(state,'$.status')='active' ORDER BY id",
            )) {
                refresh(r)
                for (const s of r.steps) {
                    if (s.status !== 'ready') continue
                    const a = r.plan.agents.find((a) => a.name === s.agent)
                    if (
                        !worker.runtimes.includes(a.runtime) ||
                        (!r.planner && a.tools.length && !worker.managed.includes(a.runtime)) ||
                        (!r.planner && !a.tools.every((t) => worker.tools.includes(t))) ||
                        !a.requires.every((t) => worker.caps.includes(t))
                    )
                        continue
                    Object.assign(s, {
                        status: 'running',
                        worker: worker.name,
                        start: now(),
                        until: new Date(Date.now() + 90000).toISOString(),
                        token: randomUUID(),
                    })
                    save(r)
                    return job(r, s, a)
                }
            }
            return null
        }
        const r = JSON.parse(db.prepare('SELECT state FROM OrchestraRun WHERE id=?').get(q.run)?.state ?? 'null')
        check(r?.status === 'active', 'Run is no longer active')
        advance(db, r)
        const s = r.steps.find((s) => s.name === q.name)
        if (q.op === 'cancel') {
            for (const x of r.steps)
                if (!finished.includes(x.status)) {
                    x.status = 'cancelled'
                    delete x.token
                }
            r.status = 'cancelled'
            if (r.plan.item && !r.planner) addNote(db, r.plan.item, 'Orchestra #' + r.id + ' cancelled')
        } else if (q.op === 'approve') {
            check(s?.status === 'approval', 'Step is not awaiting approval')
            s.status = 'ready'
        } else {
            check(s?.status === 'running' && s.token === q.token, 'Lease lost')
            if (q.op === 'beat') {
                s.until = new Date(Date.now() + 90000).toISOString()
                db.prepare("UPDATE OrchestraWorker SET state=json_set(state,'$.seen',?) WHERE name=?").run(
                    now(),
                    s.worker,
                )
            } else {
                check(q.op === 'finish', 'Unknown operation')
                const result = z
                    .object({
                        error: z.string().max(2000).optional(),
                        output: z.string().max(32000).optional(),
                        input: z.number().nonnegative().optional(),
                        tokens: z.number().nonnegative().optional(),
                        cost: z.number().nonnegative().optional(),
                        calls: names.optional(),
                    })
                    .parse(q.result)
                check(result.output || result.error, 'Empty result')
                finish(s, result, r)
                if (r.delegate && r.proposal) {
                    r.plan = r.proposal
                    r.steps.push(...r.plan.steps.map((step) => ({ ...step, status: 'waiting', attempts: [] })))
                    r.planner = false
                    delete r.proposal
                }
            }
        }
        advance(db, r)
        save(r)
        return true
    })
}
