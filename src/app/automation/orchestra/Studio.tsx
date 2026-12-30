'use client'
import { useState, useEffect } from 'react'
import { Diagram } from './Diagram'
import styles from './studio.module.css'

const agent = {
    name: 'lead',
    runtime: '',
    model: '',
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
const card = styles.panel
const row = styles.row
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
        <label className={styles.field}>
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
        <div className={styles.picks}>
            <span>{title}</span>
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
        <section className={styles.metrics}>
            <h2>
                Performance · {runs.length} visible {runs.length === 1 ? 'run' : 'runs'}
            </h2>
            {!groups.size && <p className="text-dim">Metrics appear after the first attempt.</p>}
            {[...groups].map(([key, arr]) => {
                const sum = (f: (x: Attempt) => number) => arr.reduce((n, x) => n + f(x), 0)
                const count = (k: 'input' | 'tokens' | 'cost') =>
                    arr.every((a) => a[k] != null) ? sum((a) => a[k]!) : null
                const success = Math.round((100 * sum((a) => Number(!a.error))) / arr.length)
                return (
                    <div key={key} className={card}>
                        <strong className="break-all">{key}</strong>
                        <div className={styles.successBar} aria-hidden>
                            <span style={{ width: success + '%' }} />
                        </div>
                        <dl className={styles.stats}>
                            {Object.entries({
                                Attempts: arr.length,
                                Success: success + '%',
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
    const [view, navigate] = useState('Workflow')
    const [selected, select] = useState(0)
    const [runId, chooseRun] = useState<number>()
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
        if (!run && p.agents.some((a) => !a.runtime || !a.model)) {
            navigate('Agents & skills')
            fail('Choose a runtime and model for each agent.')
            return
        }
        lock(true)
        fail('')
        say('')
        try {
            const result = await request(op, run ? { run, name } : { plan: p })
            say(typeof result === 'number' ? 'Queued run #' + result : op === 'save' ? 'Template saved' : 'Run updated')
            if (typeof result === 'number') {
                chooseRun(result)
                navigate('Runs')
            }
            load(await request('list'))
        } catch (e) {
            fail(String(e))
        } finally {
            lock(false)
        }
    }
    const edit = (plan: Plan) => {
        navigate('Workflow')
        select(0)
        set(plan)
        say('')
        fail('')
        window.scrollTo(0, 0)
    }
    const available = data.workers.filter((w) => Date.now() - Date.parse(w.seen) < 90000)

    const profiles = [...new Set(available.flatMap((w) => w.runtimes))]
    const active = data.runs.filter((r) => r.status === 'active')
    const current = data.runs.find((r) => r.id === runId) ?? data.runs[0]
    function nextName(prefix: string, entries: { name: string }[]) {
        let index = 1
        while (entries.some((x) => x.name === prefix + index)) index++
        return prefix + index
    }
    function addStep() {
        select(p.steps.length)
        patch({
            steps: [
                ...p.steps,
                {
                    ...step,
                    name: nextName('step', p.steps),
                    prompt: '',
                    agent: p.agents[0].name,
                    after: p.steps.length ? [p.steps[selected].name] : [],
                },
            ],
        })
    }
    return (
        <div className={styles.studio}>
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

            <header className={styles.header}>
                <h1>Orchestra</h1>
                <button className={styles.online} data-empty={!available.length} onClick={() => navigate('Workers')}>
                    {available.length} {available.length === 1 ? 'worker' : 'workers'} online
                </button>
                {view === 'Workflow' && (
                    <fieldset disabled={busy} className={styles.actions}>
                        <button onClick={() => act('save')}>Save template</button>
                        <button onClick={() => act('plan')}>Generate plan</button>
                        <button onClick={() => act('delegate')}>Plan and execute</button>
                        <button className={styles.primary} onClick={() => act('start')}>
                            Start workflow <span aria-hidden>→</span>
                        </button>
                    </fieldset>
                )}
            </header>
            <nav className={styles.tabs} aria-label="Orchestra">
                {['Workflow', 'Agents & skills', 'Runs', 'Workers', 'Performance'].map((tab) => (
                    <button key={tab} aria-current={view === tab ? 'page' : undefined} onClick={() => navigate(tab)}>
                        {tab === 'Agents & skills' ? (
                            <>
                                <span>Agents</span>
                                <span className={styles.wide}> &amp; skills</span>
                            </>
                        ) : (
                            tab
                        )}
                        {tab === 'Runs' && active.length > 0 ? ' (' + active.length + ')' : ''}
                    </button>
                ))}
            </nav>
            {error && (
                <p role="alert" className={styles.error}>
                    {error}
                </p>
            )}
            {notice && (
                <p role="status" className={styles.notice}>
                    {notice}
                </p>
            )}
            {view === 'Workflow' && (
                <div className={styles.layout}>
                    <div className={styles.stack}>
                        <section className={card}>
                            <div className={styles.title}>
                                <h2>Workflow</h2>
                                {data.templates.length > 0 && (
                                    <select
                                        aria-label="Load template"
                                        value=""
                                        onChange={(e) => {
                                            const template = data.templates.find((t) => t.name === e.target.value)
                                            if (template) edit(template)
                                        }}
                                    >
                                        <option value="" disabled>
                                            Load template
                                        </option>
                                        {data.templates.map((t) => (
                                            <option key={t.name}>{t.name}</option>
                                        ))}
                                    </select>
                                )}
                            </div>
                            <div className={row}>
                                <Field label="Template name" value={p.name} set={(name) => patch({ name })} />
                                <Field
                                    label="Nightly item key (optional)"
                                    value={p.item}
                                    set={(item) => patch({ item })}
                                />
                            </div>
                            <Field label="Goal" multi value={p.goal} set={(goal) => patch({ goal })} />
                        </section>
                        <section className={styles.graph}>
                            <div className={styles.title}>
                                <h2>
                                    Steps <span>{p.steps.length}</span>
                                </h2>
                                <button onClick={addStep}>+ Step</button>
                            </div>
                            <Diagram steps={p.steps} agents={p.agents} selected={selected} select={select} />
                            <div className={styles.legend}>
                                {p.agents.map((a, i) => (
                                    <button key={i} onClick={() => navigate('Agents & skills')}>
                                        <i data-runtime={a.runtime} />
                                        {a.name}
                                        <span>{a.model || 'Choose model'}</span>
                                    </button>
                                ))}
                                <button onClick={() => navigate('Agents & skills')}>+ Agent</button>
                            </div>
                        </section>
                        {current && (
                            <button
                                className={styles.latest}
                                onClick={() => {
                                    chooseRun(data.runs[0].id)
                                    navigate('Runs')
                                }}
                            >
                                <span>Latest run</span>
                                <b>
                                    #{data.runs[0].id} {data.runs[0].plan.name}
                                </b>
                                <span className={styles.status} data-state={data.runs[0].status}>
                                    {data.runs[0].status}
                                </span>
                                <span>View run →</span>
                            </button>
                        )}
                    </div>
                    <div className={styles.stack}>
                        {p.steps.map((s, i) => {
                            if (i !== selected) return null
                            const update = (v: Partial<typeof s>) =>
                                patch({ steps: p.steps.map((x) => (x === s ? { ...s, ...v } : x)) })
                            return (
                                <section key={i} className={card}>
                                    <div className={styles.title}>
                                        <h2>Step settings</h2>
                                        <span>
                                            {i + 1} / {p.steps.length}
                                        </span>
                                    </div>
                                    <div className={row}>
                                        <Field
                                            label="Step name"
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
                                    <Field
                                        label="Assignment"
                                        multi
                                        value={s.prompt}
                                        set={(prompt) => update({ prompt })}
                                    />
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
                                    </div>
                                    <div className={styles.actionRow}>
                                        <label>
                                            <input
                                                type="checkbox"
                                                checked={s.approval}
                                                onChange={(e) => update({ approval: e.target.checked })}
                                            />{' '}
                                            Approval
                                        </label>
                                        <button
                                            onClick={() => {
                                                select(Math.max(0, i - 1))
                                                patch({
                                                    steps: p.steps
                                                        .filter((x) => x !== s)
                                                        .map((x) => ({
                                                            ...x,
                                                            after: x.after.filter((n) => n !== s.name),
                                                        })),
                                                })
                                            }}
                                        >
                                            Remove
                                        </button>
                                    </div>
                                </section>
                            )
                        })}

                        {p.agents.some((a) => !a.runtime || !a.model) && (
                            <button className={styles.primary} onClick={() => navigate('Agents & skills')}>
                                Choose runtime and model
                            </button>
                        )}
                        <div className={styles.hint}>
                            Generate plan opens a draft for review. Plan and execute starts the proposed steps
                            automatically.
                        </div>
                    </div>
                </div>
            )}
            {view === 'Agents & skills' && (
                <div className={styles.cards}>
                    {p.skills.map((s, i) => {
                        const update = (v: Partial<typeof s>) =>
                            patch({ skills: p.skills.map((x) => (x === s ? { ...x, ...v } : x)) })
                        return (
                            <div key={i} className={card}>
                                <Field
                                    label="Skill"
                                    value={s.name}
                                    set={(name) =>
                                        patch({
                                            skills: p.skills.map((x) => (x === s ? { ...s, name } : x)),
                                            agents: p.agents.map((a) => ({
                                                ...a,
                                                skills: a.skills.map((x) => (x === s.name ? name : x)),
                                            })),
                                        })
                                    }
                                />
                                <Field multi label="Instructions" value={s.body} set={(body) => update({ body })} />
                                <button
                                    onClick={() =>
                                        patch({
                                            skills: p.skills.filter((x) => x !== s),
                                            agents: p.agents.map((a) => ({
                                                ...a,
                                                skills: a.skills.filter((x) => x !== s.name),
                                            })),
                                        })
                                    }
                                >
                                    Remove
                                </button>
                            </div>
                        )
                    })}
                    {p.agents.map((a, i) => {
                        const update = (v: Partial<typeof a>) =>
                            patch({ agents: p.agents.map((x) => (x === a ? { ...x, ...v } : x)) })
                        return (
                            <div key={i} className={card}>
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
                                        set={(runtime) => update({ runtime, model: '' })}
                                    />
                                    <Field label="Model" value={a.model} set={(model) => update({ model })} />
                                </div>
                                <div className={row}>
                                    {!a.runtime &&
                                        profiles.map((runtime) => (
                                            <button key={runtime} onClick={() => update({ runtime, model: '' })}>
                                                {runtime}
                                            </button>
                                        ))}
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
                                    <button
                                        onClick={() =>
                                            patch({
                                                agents: p.agents.filter((x) => x !== a),
                                                steps: p.steps.map((s) =>
                                                    s.agent === a.name ? { ...s, agent: p.agents[0].name } : s,
                                                ),
                                            })
                                        }
                                    >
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
                                    agents: [...p.agents, { ...agent, name: nextName('agent', p.agents) }],
                                })
                            }
                        >
                            + Agent
                        </button>
                        <button
                            onClick={() =>
                                patch({
                                    skills: [...p.skills, { name: nextName('skill', p.skills), body: '' }],
                                })
                            }
                        >
                            + Skill
                        </button>
                    </div>

                    <p className={styles.hint}>
                        Managed tools depend on the selected runtime. CLI permissions also apply.
                    </p>
                </div>
            )}
            {view === 'Workers' && (
                <div className={styles.cards}>
                    {!available.length && <p>No worker online. Runs will queue until a matching worker connects.</p>}
                    {data.workers.map((w) => (
                        <div key={w.name} className={card}>
                            <div className={styles.title}>
                                <h2>{w.name}</h2>
                                <span className={styles.status} data-state={available.includes(w) ? 'done' : 'offline'}>
                                    {available.includes(w) ? 'Online' : 'Offline'}
                                </span>
                            </div>
                            <div className={styles.profiles}>
                                {w.runtimes.map((runtime) => (
                                    <div key={runtime}>
                                        <i data-runtime={runtime} />
                                        <b>{runtime}</b>
                                        <span>{w.models?.[runtime]?.join(', ')}</span>
                                    </div>
                                ))}
                            </div>
                            <p className="text-dim">{w.caps.join(' · ')}</p>
                            {w.tools.map((name) => (
                                <p key={name} className={styles.tool}>
                                    {name} <span className="text-dim">{w.descriptions?.[name]}</span>
                                </p>
                            ))}
                        </div>
                    ))}
                </div>
            )}
            {view === 'Performance' && <Metrics runs={data.runs} />}
            {view === 'Runs' && (
                <div className={styles.history}>
                    <div className={styles.runList}>
                        {data.runs.map((r) => (
                            <button key={r.id} aria-pressed={r.id === current?.id} onClick={() => chooseRun(r.id)}>
                                <b>
                                    #{r.id} {r.plan.name}
                                </b>
                                <span className={styles.status} data-state={r.status}>
                                    {r.status}
                                </span>
                                <small>{new Date(r.created).toLocaleString()}</small>
                            </button>
                        ))}
                    </div>
                    {current ? (
                        [current].map((r) => (
                            <section className={card} key={r.id}>
                                <div className={styles.title}>
                                    <b>
                                        #{r.id} {r.plan.name} {r.planner ? '· planner' : ''}
                                    </b>
                                    <span className={styles.status} data-state={r.status}>
                                        {r.status}
                                    </span>
                                    {r.status === 'active' && (
                                        <button disabled={busy} onClick={() => act('cancel', r.id)}>
                                            Cancel
                                        </button>
                                    )}
                                    <button onClick={() => edit(r.plan)}>Reuse</button>
                                    {r.proposal && <button onClick={() => edit(r.proposal!)}>Review proposal</button>}
                                </div>
                                <p className="text-dim">
                                    {new Date(r.created).toLocaleString()} · {r.plan.goal}
                                </p>
                                {r.steps.map((s) => (
                                    <div key={s.name} className={styles.result}>
                                        <div className={row}>
                                            <b>{s.name}</b>
                                            <span className={styles.status} data-state={s.status}>
                                                {s.status}
                                            </span>
                                            <span className="text-dim">
                                                {s.agent} {s.worker && '· ' + s.worker}
                                            </span>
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
                                                    {a.error ? 'Error' : 'Output'} ·{' '}
                                                    {((Date.parse(a.end) - Date.parse(a.start)) / 1000).toFixed(1)}s{' '}
                                                    {a.calls?.length ? '· ' + a.calls.join(', ') : ''}
                                                </summary>
                                                <pre className={styles.output}>
                                                    {a.error ?? outputs[r.id + '-' + s.name + '-' + i] ?? 'Loading…'}
                                                </pre>
                                            </details>
                                        ))}
                                    </div>
                                ))}
                            </section>
                        ))
                    ) : (
                        <p>No runs yet.</p>
                    )}
                </div>
            )}
        </div>
    )
}
