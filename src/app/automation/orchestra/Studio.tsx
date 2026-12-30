'use client'
import { useState, useEffect } from 'react'

const agent = {
    name: 'lead',
    runtime: 'claude-code',
    model: 'sonnet',
    requires: [] as string[],
    skills: [] as string[],
    tools: [] as string[],
    memory: '',
}
const step = {
    name: 'research',
    prompt: 'Research the goal and summarize findings.',
    agent: 'lead',
    after: [] as string[],
    when: 'success',
    approval: false,
    retries: 0,
}
const initial = {
    name: 'review',
    goal: '',
    item: '',
    agents: [agent],
    skills: [] as { name: string; body: string }[],
    steps: [step, { ...step, name: 'review', after: ['research'], prompt: 'Review the findings and write a report.' }],
}
type Plan = typeof initial
type Attempt = {
    start: string
    end: string
    worker: string
    input?: number
    tokens?: number
    cost?: number
    calls?: string[]
    output?: string
    error?: string
}
type Run = {
    id: number
    status: string
    plan: Plan
    proposal?: Plan
    planner: boolean
    created: string
    steps: (typeof step & { status: string; attempts: Attempt[]; worker?: string })[]
}
type Worker = {
    name: string
    seen: string
    runtimes: string[]
    managed: string[]
    models?: Record<string, string[]>
    descriptions?: Record<string, string>
    tools: string[]
    caps: string[]
}
type Data = { templates: Plan[]; runs: Run[]; workers: Worker[] }
const card = 'rounded-xl border border-line bg-panel p-4 space-y-3'
const row = 'flex flex-wrap gap-3 items-end'
function Field({
    label,
    value,
    set,
    options,
    multi = false,
}: {
    label: string
    value: string
    set: (x: string) => void
    options?: string[]
    multi?: boolean
}) {
    const props = { value, onChange: (e: { target: { value: string } }) => set(e.target.value) }
    return (
        <label className="flex flex-1 min-w-36 flex-col gap-1 text-dim">
            {label}
            {options ? (
                <select {...props}>
                    {options.map((x) => (
                        <option key={x}>{x}</option>
                    ))}
                </select>
            ) : multi ? (
                <textarea rows={3} {...props} />
            ) : (
                <input list={label === 'Runtime' ? 'runtime-profiles' : undefined} {...props} />
            )}
        </label>
    )
}
function Picks({
    title,
    items,
    values,
    set,
}: {
    title: string
    items: string[]
    values: string[]
    set: (x: string[]) => void
}) {
    if (!items.length && !values.length) return null
    return (
        <div className={row}>
            <span className="text-dim">{title}</span>
            {[...new Set([...items, ...values])].map((x) => (
                <label key={x}>
                    <input
                        type="checkbox"
                        checked={values.includes(x)}
                        onChange={(e) => set(e.target.checked ? [...values, x] : values.filter((y) => y !== x))}
                    />{' '}
                    {x}
                </label>
            ))}
        </div>
    )
}
function Metrics({ runs }: { runs: Run[] }) {
    const groups = new Map<string, Attempt[]>()
    for (const r of runs)
        for (const s of r.steps) {
            if (!s.attempts.length) continue
            const a = r.plan.agents.find((a) => a.name === s.agent)!
            const key = a.runtime + ' / ' + a.model
            groups.set(key, [...(groups.get(key) ?? []), ...s.attempts])
        }
    return (
        <section className={card + ' overflow-auto'}>
            <h2>
                Performance · {runs.length} visible {runs.length === 1 ? 'run' : 'runs'}
            </h2>
            {!groups.size && <p className="text-dim">Metrics appear after the first attempt.</p>}
            {[...groups].map(([key, arr]) => {
                const sum = (f: (x: Attempt) => number) => arr.reduce((n, x) => n + f(x), 0)
                const count = (k: 'input' | 'tokens' | 'cost') =>
                    arr.every((a) => a[k] != null) ? sum((a) => a[k]!) : null
                return (
                    <div key={key} className="border-t border-line pt-3">
                        <strong className="break-all">{key}</strong>
                        <dl className="grid grid-cols-3 gap-3 mt-2">
                            {Object.entries({
                                Attempts: arr.length,
                                Success: Math.round((100 * sum((a) => Number(!a.error))) / arr.length) + '%',
                                'Mean time':
                                    (sum((a) => Date.parse(a.end) - Date.parse(a.start)) / arr.length / 1000).toFixed(
                                        1,
                                    ) + 's',
                                'In / out': (count('input') ?? '—') + ' / ' + (count('tokens') ?? '—'),
                                'Cost (USD)': count('cost')?.toFixed(4) ?? '—',
                                Calls: arr.every((x) => x.calls) ? sum((x) => x.calls!.length) : '—',
                            }).map(([label, value]) => (
                                <div key={label}>
                                    <dt className="text-dim text-xs">{label}</dt>
                                    <dd>{value}</dd>
                                </div>
                            ))}
                        </dl>
                    </div>
                )
            })}
            <small>— indicates incomplete reporting. Time includes provider and tool calls.</small>
        </section>
    )
}
export default function Studio() {
    const [p, set] = useState(initial),
        [data, load] = useState<Data>({ templates: [], workers: [], runs: [] }),
        [error, fail] = useState(''),
        [busy, lock] = useState(false),
        [notice, say] = useState('')
    const [outputs, show] = useState<Record<string, string>>({})
    const patch = (change: Partial<Plan>) => set({ ...p, ...change })
    async function request(op: string, extra: object = {}) {
        const res = await fetch('/api/orchestra', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ op, ...extra }),
        })
        const result = await res.json()
        if (!res.ok) throw Error(result.error)
        return result
    }
    useEffect(() => {
        let active = true
        const refresh = () =>
            request('list')
                .then((x) => {
                    if (active) load(x)
                })
                .catch((e) => fail(e.message))
        refresh()
        const timer = setInterval(refresh, 6000)
        return () => {
            active = false
            clearInterval(timer)
        }
    }, [])
    async function act(op: string, run?: number, name?: string) {
        lock(true)
        fail('')
        say('')
        try {
            const result = await request(op, run ? { run, name } : { plan: p })
            say(typeof result === 'number' ? 'Queued run #' + result : op === 'save' ? 'Template saved' : 'Run updated')
            load(await request('list'))
        } catch (e) {
            fail(String(e))
        } finally {
            lock(false)
        }
    }
    const edit = (plan: Plan) => {
        set(plan)
        window.scrollTo(0, 0)
    }
    const available = data.workers.filter((w) => Date.now() - Date.parse(w.seen) < 90000)
    const levels: number[] = []
    p.steps.forEach((s, i) =>
        levels.push(
            1 + Math.max(0, ...s.after.map((d) => levels[p.steps.slice(0, i).findIndex((x) => x.name === d)] ?? 0)),
        ),
    )
    return (
        <main className="p-4 md:p-6 space-y-5 text-sm [&_button]:rounded-lg [&_button]:bg-panel-2 [&_button]:border [&_button]:border-line-strong [&_button]:px-3 [&_button]:py-2 [&_button]:cursor-pointer [&_button:hover]:text-accent [&_input]:min-w-0 [&_input]:bg-bg [&_textarea]:bg-bg [&_select]:bg-bg [&_input]:p-2 [&_textarea]:p-2 [&_select]:p-2 [&_h2]:font-semibold [&_h2]:text-base [&_summary]:cursor-pointer [&_td]:pr-5">
            <datalist id="runtime-profiles">
                {[
                    ...new Set([
                        ...data.workers.flatMap((w) => w.runtimes),
                        'claude-code',
                        'openai',
                        'gemini',
                        'opencode',
                        'local',
                        'api',
                    ]),
                ].map((x) => (
                    <option key={x} value={x} />
                ))}
            </datalist>
            <header className={row}>
                <h1 className="text-2xl font-semibold">Orchestra</h1>
                <span className="text-dim">
                    {available.length} {available.length === 1 ? 'worker' : 'workers'} online ·{' '}
                    {data.runs.filter((x) => x.status === 'active').length} active runs
                </span>
            </header>
            {error && (
                <p role="alert" className="text-red-300">
                    {error}
                </p>
            )}
            {notice && <p role="status">{notice}</p>}
            <div className="grid gap-5 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                <div className="space-y-4">
                    <section className={card}>
                        <div className={row}>
                            <h2>Workflow</h2>
                            {data.templates.map((t) => (
                                <button key={t.name} onClick={() => edit(t)}>
                                    {t.name}
                                </button>
                            ))}
                        </div>
                        <div className={row}>
                            <Field label="Template name" value={p.name} set={(name) => patch({ name })} />
                            <Field label="Nightly item key (optional)" value={p.item} set={(item) => patch({ item })} />
                        </div>
                        <Field label="Goal" multi value={p.goal} set={(goal) => patch({ goal })} />
                        <div className="flex gap-2 overflow-auto items-center">
                            {[...new Set(levels)]
                                .sort((a, b) => a - b)
                                .map((l) => (
                                    <div key={l} className="flex gap-2 items-center">
                                        {l > 1 && '→'}
                                        <div className="space-y-1">
                                            {p.steps.map(
                                                (s, i) =>
                                                    levels[i] === l && (
                                                        <a
                                                            className="block bg-panel-2 rounded-lg p-3 border-l-2 border-accent"
                                                            key={i}
                                                            href={'#step' + i}
                                                        >
                                                            {s.name}
                                                            <small className="block text-dim">
                                                                {s.agent} {s.approval ? '· approval' : ''}
                                                            </small>
                                                        </a>
                                                    ),
                                            )}
                                        </div>
                                    </div>
                                ))}
                        </div>
                        <fieldset disabled={busy} className={row}>
                            <button onClick={() => act('save')}>Save template</button>
                            <button onClick={() => act('plan')}>Generate plan</button>
                            <button onClick={() => act('delegate')}>Plan and execute</button>
                            <button style={{ background: '#5554c9', color: 'white' }} onClick={() => act('start')}>
                                Start workflow →
                            </button>
                        </fieldset>
                        <p className="text-dim">
                            Plan and execute starts the proposed steps automatically. Generate plan lets you review them
                            first. Linked items supply title and body to agents and receive a status note.
                        </p>
                    </section>
                    <section className={card}>
                        <h2>Agents and skills</h2>
                        {p.skills.map((s, i) => {
                            const update = (v: Partial<typeof s>) =>
                                patch({ skills: p.skills.map((x) => (x === s ? { ...x, ...v } : x)) })
                            return (
                                <div key={i} className={row}>
                                    <Field label="Skill" value={s.name} set={(name) => update({ name })} />
                                    <Field multi label="Instructions" value={s.body} set={(body) => update({ body })} />
                                    <button onClick={() => patch({ skills: p.skills.filter((x) => x !== s) })}>
                                        Remove
                                    </button>
                                </div>
                            )
                        })}
                        {p.agents.map((a, i) => {
                            const update = (v: Partial<typeof a>) =>
                                patch({ agents: p.agents.map((x) => (x === a ? { ...x, ...v } : x)) })
                            return (
                                <div key={i} className="border-t border-line pt-3 space-y-2">
                                    <div className={row}>
                                        <Field
                                            label={i ? 'Agent' : 'Orchestrator'}
                                            value={a.name}
                                            set={(name) =>
                                                patch({
                                                    agents: p.agents.map((x) => (x === a ? { ...x, name } : x)),
                                                    steps: p.steps.map((x) =>
                                                        x.agent === a.name ? { ...x, agent: name } : x,
                                                    ),
                                                })
                                            }
                                        />
                                        <Field
                                            label="Runtime"
                                            value={a.runtime}
                                            set={(runtime) => update({ runtime })}
                                        />
                                        <Field label="Model" value={a.model} set={(model) => update({ model })} />
                                    </div>
                                    <div className={row}>
                                        {[...new Set(available.flatMap((w) => w.models?.[a.runtime] ?? []))].map(
                                            (model) => (
                                                <button key={model} onClick={() => update({ model })}>
                                                    {model}
                                                </button>
                                            ),
                                        )}
                                    </div>
                                    {!available.some(
                                        (w) =>
                                            w.runtimes.includes(a.runtime) &&
                                            a.requires.every((c) => w.caps.includes(c)) &&
                                            (!a.tools.length ||
                                                (w.managed?.includes(a.runtime) &&
                                                    a.tools.every((t) => w.tools.includes(t)))),
                                    ) && <p className="text-amber-300">No online worker matches this assignment.</p>}
                                    <Picks
                                        title="Skills"
                                        items={p.skills.map((x) => x.name)}
                                        values={a.skills}
                                        set={(skills) => update({ skills })}
                                    />
                                    <Picks
                                        title="Managed tools"
                                        items={data.workers.flatMap((w) => w.tools)}
                                        values={a.tools}
                                        set={(tools) => update({ tools })}
                                    />
                                    <Picks
                                        title="Requires"
                                        items={data.workers.flatMap((w) => w.caps)}
                                        values={a.requires}
                                        set={(requires) => update({ requires })}
                                    />
                                    <Field
                                        label="Agent memory and project context"
                                        multi
                                        value={a.memory}
                                        set={(memory) => update({ memory })}
                                    />
                                    {i > 0 && (
                                        <button onClick={() => patch({ agents: p.agents.filter((x) => x !== a) })}>
                                            Remove agent
                                        </button>
                                    )}
                                </div>
                            )
                        })}
                        <div className={row}>
                            <button
                                onClick={() =>
                                    patch({
                                        agents: [...p.agents, { ...agent, name: 'agent' + (p.agents.length + 1) }],
                                    })
                                }
                            >
                                + Agent
                            </button>
                            <button
                                onClick={() =>
                                    patch({
                                        skills: [...p.skills, { name: 'skill' + (p.skills.length + 1), body: '' }],
                                    })
                                }
                            >
                                + Skill
                            </button>
                        </div>
                        <p className="text-dim">
                            Managed tools work with API profiles, Claude Code and Codex. CLI permissions also apply. Use
                            isolated workspaces for untrusted inputs.
                        </p>
                    </section>
                    {p.steps.map((s, i) => {
                        const update = (v: Partial<typeof s>) =>
                            patch({ steps: p.steps.map((x) => (x === s ? { ...s, ...v } : x)) })
                        return (
                            <section key={i} id={'step' + i} className={card}>
                                <div className={row}>
                                    <Field
                                        label={'Step ' + (i + 1)}
                                        value={s.name}
                                        set={(name) =>
                                            patch({
                                                steps: p.steps.map((x) =>
                                                    x === s
                                                        ? { ...x, name }
                                                        : {
                                                              ...x,
                                                              after: x.after.map((d) => (d === s.name ? name : d)),
                                                          },
                                                ),
                                            })
                                        }
                                    />
                                    <Field
                                        label="Agent"
                                        value={s.agent}
                                        options={p.agents.map((x) => x.name)}
                                        set={(agent) => update({ agent })}
                                    />
                                </div>
                                <Field label="Assignment" multi value={s.prompt} set={(prompt) => update({ prompt })} />
                                <Picks
                                    title="Depends on"
                                    items={p.steps.slice(0, i).map((x) => x.name)}
                                    values={s.after}
                                    set={(after) => update({ after })}
                                />
                                <div className={row}>
                                    <Field
                                        label="Run on"
                                        options={['success', 'failure', 'always']}
                                        value={s.when}
                                        set={(when) => update({ when })}
                                    />
                                    <Field
                                        label="Retries"
                                        options={['0', '1', '2', '3']}
                                        value={String(s.retries)}
                                        set={(x) => update({ retries: Number(x) })}
                                    />
                                    <label>
                                        <input
                                            type="checkbox"
                                            checked={s.approval}
                                            onChange={(e) => update({ approval: e.target.checked })}
                                        />{' '}
                                        Approval
                                    </label>
                                    <button
                                        onClick={() =>
                                            patch({
                                                steps: p.steps
                                                    .filter((x) => x !== s)
                                                    .map((x) => ({ ...x, after: x.after.filter((n) => n !== s.name) })),
                                            })
                                        }
                                    >
                                        Remove
                                    </button>
                                </div>
                            </section>
                        )
                    })}
                    <button
                        onClick={() =>
                            patch({
                                steps: [
                                    ...p.steps,
                                    {
                                        ...step,
                                        name: 'step' + (p.steps.length + 1),
                                        prompt: '',
                                        agent: p.agents[0].name,
                                    },
                                ],
                            })
                        }
                    >
                        + Step
                    </button>
                </div>
                <aside className="space-y-4">
                    <section className={card}>
                        <h2>Workers</h2>
                        {!available.length && (
                            <p>No worker online. Runs will queue until a matching worker connects.</p>
                        )}
                        {data.workers.map((w) => (
                            <div key={w.name}>
                                <b>{w.name}</b> · {available.includes(w) ? 'online' : 'offline'}
                                <p>{w.runtimes.join(' · ')}</p>
                                <p className="text-dim">{w.caps.join(' · ')}</p>
                                {w.tools.map((name) => (
                                    <p key={name}>
                                        {name} <span className="text-dim">{w.descriptions?.[name]}</span>
                                    </p>
                                ))}
                            </div>
                        ))}
                    </section>
                    <Metrics runs={data.runs} />
                    <h2>Run history</h2>
                    {data.runs.map((r) => (
                        <section className={card} key={r.id}>
                            <div className={row}>
                                <b>
                                    #{r.id} {r.plan.name} {r.planner ? '· planner' : ''}
                                </b>
                                <span className="text-accent">{r.status}</span>
                                {r.status === 'active' && (
                                    <button disabled={busy} onClick={() => act('cancel', r.id)}>
                                        Cancel
                                    </button>
                                )}
                                <button onClick={() => edit(r.plan)}>Reuse</button>
                                {r.proposal && <button onClick={() => edit(r.proposal!)}>Review proposal</button>}
                            </div>
                            <p className="text-dim">
                                {new Date(r.created).toLocaleString()} · {r.plan.goal.slice(0, 140)}
                            </p>
                            {r.steps.map((s) => (
                                <div key={s.name}>
                                    <div className={row}>
                                        {s.name} · {s.agent} · {s.status} {s.worker}
                                        {s.status === 'approval' && (
                                            <button disabled={busy} onClick={() => act('approve', r.id, s.name)}>
                                                Approve
                                            </button>
                                        )}
                                    </div>
                                    {s.attempts.map((a, i) => (
                                        <details
                                            key={i}
                                            onToggle={(e) => {
                                                const key = r.id + '-' + s.name + '-' + i
                                                if (e.currentTarget.open && !a.error && !outputs[key])
                                                    request('output', { run: r.id, name: s.name, attempt: i })
                                                        .then((value) => show((old) => ({ ...old, [key]: value })))
                                                        .catch((e) => fail(e.message))
                                            }}
                                        >
                                            <summary className={a.error ? 'text-red-300' : 'text-dim'}>
                                                {a.error ? 'Error' : 'Output'} · {a.worker} · {a.calls?.join(', ')}
                                            </summary>
                                            <pre className="whitespace-pre-wrap break-all text-xs">
                                                {a.error ?? outputs[r.id + '-' + s.name + '-' + i] ?? 'Loading…'}
                                            </pre>
                                        </details>
                                    ))}
                                </div>
                            ))}
                        </section>
                    ))}
                </aside>
            </div>
        </main>
    )
}
