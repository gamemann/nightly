'use client'
import Link from 'next/link'
import { useState } from 'react'
import { api } from '~/trpc/react'
import { validateRules } from '../../lib/naming-rules.mjs'
import { validateNameRules } from '../../lib/asset-names.mjs'

// The fallbacks are the runner's own defaults (the run.sh prompt), so an unset key shows what it uses.
const USAGE_LIMITS = [
    { key: 'usageMaxFiveHour', label: '5-hour window', fallback: '80' },
    { key: 'usageMaxWeekly', label: 'Weekly window', fallback: '90' },
]
// With several Runner accounts (`nightly account`), a run starts on the one with the lowest weekly use
// that is under both of these, and moves to another when the 5-hour limit stops it (up to the restart cap).
const ACCOUNT_LIMITS = [
    { key: 'accountMaxFiveHour', label: 'Skip account at 5-hour', fallback: '90', unit: '%', max: 100 },
    { key: 'accountMaxWeekly', label: 'Skip account at weekly', fallback: '98', unit: '%', max: 100 },
    { key: 'spillMaxRestarts', label: 'Restarts after a limit', fallback: '3', unit: 'times', max: 10 },
]
// Ops group: validated numeric limits and a switch; the CLI tick reads the same keys (lib/ops-cli.mjs tickHook).
const OPS_LIMITS = [
    { key: 'ghWarnPct', label: 'GitHub budget warning', fallback: '20', unit: '% left', min: 1, max: 90 },
    { key: 'ghMinLeft', label: 'GitHub reserve', fallback: '100', unit: 'calls', min: 0, max: 5000 },
]
const HIDDEN = new Set([
    'transcriptDirs',
    'transcriptsIdleMinutes',
    'transcriptsDefaultUser',
    'ciAutoSync',
    'namingRules',
    ...OPS_LIMITS.map((u) => u.key),
    'doRun',
    'runner',
    'lastTickAt',
    'lastTickBy',
    'authEnabled',
    'authUser',
    'ingestOpen',
    ...USAGE_LIMITS.map((u) => u.key),
    ...ACCOUNT_LIMITS.map((u) => u.key),
])

export function Settings() {
    const utils = api.useUtils()
    const s = api.setting.all.useQuery()
    const set = api.setting.set.useMutation({ onSuccess: () => utils.setting.all.invalidate() })
    const [tab, setTab] = useState('Automation')
    return (
        <div className="panel-wrap panel-content">
            <h1>Workspace settings</h1>
            <nav className="panel-tabs" aria-label="Settings">
                {['Automation', 'Conversations', 'Naming rules', 'Integrations', 'Other'].map((name) => (
                    <button key={name} aria-pressed={tab === name} onClick={() => setTab(name)}>
                        {name}
                    </button>
                ))}
            </nav>
            {tab === 'Automation' && (
                <div className="glow-card flex flex-wrap items-center justify-between gap-4 p-5">
                    <div>
                        <h2>Schedules</h2>
                        <p className="mt-1 text-sm text-dim">Manage automatic execution and individual schedules.</p>
                    </div>
                    <Link className="btn" href="/admin/schedules">
                        Manage schedules
                    </Link>
                </div>
            )}
            {tab === 'Automation' && (
                <div className="grid gap-4 lg:grid-cols-2">
                    <div className="glow-card mt-4 min-w-0 p-5">
                        <div className="font-semibold">Usage limits</div>
                        <p className="mt-2 mb-4 text-sm text-dim">
                            The runner checks these limits before starting and between tasks.
                        </p>
                        {USAGE_LIMITS.map(({ key, label, fallback }) => (
                            <label key={key} className="flex flex-wrap items-center gap-3 py-1 text-sm">
                                <span className="w-40 text-dim">{label}</span>
                                <input
                                    type="number"
                                    min={1}
                                    max={100}
                                    step={1}
                                    disabled={!s.data || set.isPending}
                                    key={s.data?.[key] ?? fallback}
                                    defaultValue={s.data?.[key] ?? fallback}
                                    onBlur={(e) => {
                                        const n = Math.round(Number(e.target.value))
                                        if (n >= 1 && n <= 100 && String(n) !== (s.data?.[key] ?? fallback))
                                            set.mutate({ key, value: String(n) })
                                    }}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') e.currentTarget.blur()
                                    }}
                                    className="w-20 rounded border border-line bg-transparent px-2 py-1 font-mono"
                                />
                                <span className="text-muted">%</span>
                            </label>
                        ))}
                    </div>
                    <div className="glow-card mt-4 min-w-0 p-5">
                        <div className="font-semibold">Runner accounts</div>
                        <p className="mt-2 mb-4 text-sm text-dim">
                            When multiple accounts are configured, the runner selects an eligible account with the
                            lowest weekly usage.
                        </p>
                        {ACCOUNT_LIMITS.map(({ key, label, fallback, unit, max }) => (
                            <label key={key} className="flex flex-wrap items-center gap-3 py-1 text-sm">
                                <span className="w-40 text-dim">{label}</span>
                                <input
                                    type="number"
                                    min={unit === '%' ? 1 : 0}
                                    max={max}
                                    step={1}
                                    disabled={!s.data || set.isPending}
                                    key={s.data?.[key] ?? fallback}
                                    defaultValue={s.data?.[key] ?? fallback}
                                    onBlur={(e) => {
                                        const n = Math.round(Number(e.target.value))
                                        if (
                                            n >= (unit === '%' ? 1 : 0) &&
                                            n <= max &&
                                            String(n) !== (s.data?.[key] ?? fallback)
                                        )
                                            set.mutate({ key, value: String(n) })
                                    }}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') e.currentTarget.blur()
                                    }}
                                    className="w-20 rounded border border-line bg-transparent px-2 py-1 font-mono"
                                />
                                <span className="text-muted">{unit}</span>
                            </label>
                        ))}
                    </div>

                    <div className="glow-card mt-4 min-w-0 p-5">
                        <div className="font-semibold">Automation and GitHub</div>
                        <p className="mt-2 mb-4 text-sm text-dim">
                            CI sync and the GitHub API budget (
                            <Link href="/usage/github" className="text-accent hover:underline">
                                usage
                            </Link>
                            ). Out-of-range values are rejected.
                        </p>
                        <label className="flex flex-wrap items-center gap-3 py-1 text-sm">
                            <span className="w-40 text-dim">Sync CI on each tick</span>
                            <input
                                type="checkbox"
                                disabled={!s.data || set.isPending}
                                checked={s.data?.ciAutoSync === 'true'}
                                onChange={(e) => set.mutate({ key: 'ciAutoSync', value: String(e.target.checked) })}
                            />
                        </label>
                        {OPS_LIMITS.map(({ key, label, fallback, unit, min, max }) => (
                            <label key={key} className="flex flex-wrap items-center gap-3 py-1 text-sm">
                                <span className="w-40 text-dim">{label}</span>
                                <input
                                    type="number"
                                    min={min}
                                    max={max}
                                    step={1}
                                    disabled={!s.data || set.isPending}
                                    key={s.data?.[key] ?? fallback}
                                    defaultValue={s.data?.[key] ?? fallback}
                                    onBlur={(e) => {
                                        const n = Math.round(Number(e.target.value))
                                        if (n >= min && n <= max && String(n) !== (s.data?.[key] ?? fallback))
                                            set.mutate({ key, value: String(n) })
                                        else e.target.value = s.data?.[key] ?? fallback
                                    }}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') e.currentTarget.blur()
                                    }}
                                    className="w-20 rounded border border-line bg-transparent px-2 py-1 font-mono"
                                />
                                <span className="text-muted">{unit}</span>
                            </label>
                        ))}
                    </div>

                    <div className="glow-card mt-4 min-w-0 p-5">
                        <div className="font-semibold">Runner</div>
                        <p className="mt-2 mb-4 text-sm text-dim">
                            The script a schedule starts, through <code className="font-mono">nightly exec</code>. Empty
                            = the{' '}
                            <Link href="/admin/prompts/run.sh" className="text-dim hover:text-accent">
                                run.sh
                            </Link>{' '}
                            script in Prompts; a path here overrides it. It decides which repositories are safe and
                            launches the configured runtime.
                        </p>
                        <input
                            key={s.data?.runner ?? ''}
                            defaultValue={s.data?.runner ?? ''}
                            placeholder="run.sh from Prompts"
                            disabled={!s.data || set.isPending}
                            onBlur={(e) =>
                                e.target.value.trim() !== (s.data?.runner ?? '') &&
                                set.mutate({ key: 'runner', value: e.target.value.trim() })
                            }
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') e.currentTarget.blur()
                            }}
                            className="input w-full font-mono"
                            spellCheck={false}
                        />
                    </div>
                </div>
            )}
            {tab === 'Conversations' && <TranscriptSettings />}
            {tab === 'Naming rules' && (
                <div className="grid gap-4 lg:grid-cols-2">
                    <NamingRulesSettings />
                    <AssetNameRulesSettings />
                </div>
            )}
            {tab === 'Integrations' && <IngestSettings />}
            {tab === 'Other' && s.data && (
                <div className="glow-card mt-4 min-w-0 p-5">
                    <h2>Other settings</h2>
                    {!Object.keys(s.data).some((k) => !HIDDEN.has(k)) && (
                        <p className="mt-3 text-dim">No additional settings.</p>
                    )}
                    {Object.entries(s.data)
                        .filter(([k]) => !HIDDEN.has(k))
                        .map(([k, v]) => (
                            <div key={k} className="flex flex-wrap gap-3 border-b border-line py-2 text-sm">
                                <span className="w-40 font-mono text-muted">{k}</span>
                                <span className="min-w-0 flex-1 break-words text-dim">{v}</span>
                            </div>
                        ))}
                </div>
            )}
        </div>
    )
}

/** ingestOpen: scripts may post to the ingest routes (qa, review, perf, assets, usage, heartbeats) without a session or token. */
function IngestSettings() {
    const utils = api.useUtils()
    const s = api.setting.all.useQuery()
    const set = api.setting.set.useMutation({ onSuccess: () => utils.setting.all.invalidate() })
    const on = s.data?.ingestOpen === 'true'
    return (
        <div className="glow-card flex items-center justify-between gap-6 p-5">
            <div>
                <div className="font-medium">Open ingest</div>
                <p className="mt-0.5 text-[12px] text-muted">
                    On: scripts on the network may post QA, reviews, perf reports, assets, usage and heartbeats without
                    a token. Off: they need a Bearer token (<code className="font-mono">nightly perf token add</code>).
                    Users and roles are under{' '}
                    <Link href="/admin/users" className="text-dim hover:text-accent">
                        Users
                    </Link>
                    .
                </p>
            </div>
            <button
                role="switch"
                aria-checked={on}
                disabled={!s.data || set.isPending}
                onClick={() => set.mutate({ key: 'ingestOpen', value: on ? 'false' : 'true' })}
                className={`relative h-6 w-11 shrink-0 rounded-full transition ${on ? 'bg-emerald-500' : 'bg-zinc-700'}`}
            >
                <span
                    className={`absolute top-0.5 size-5 rounded-full bg-white shadow transition-all ${on ? 'left-[22px]' : 'left-0.5'}`}
                />
            </button>
        </div>
    )
}

/** Transcripts (docs/transcripts.md): where `nightly transcripts scan` looks, when a session counts as finished, whose files the panel reads. */
function TranscriptSettings() {
    const utils = api.useUtils()
    const s = api.setting.all.useQuery()
    const set = api.setting.set.useMutation({ onSuccess: () => utils.setting.all.invalidate() })
    const save = (key: string, value: string, fallback = '') => {
        if (value !== (s.data?.[key] ?? fallback)) set.mutate({ key, value })
    }
    const off = !s.data || set.isPending
    return (
        <div className="glow-card mt-4 min-w-0 p-5">
            <div className="font-medium">Transcripts</div>
            <p className="mt-2 mb-4 text-sm text-dim">
                Where <code className="font-mono">nightly transcripts scan</code> finds provider sessions, and when a
                quiet session counts as finished. Leave blank to use default discovery. Files outside these folders are
                never read.{' '}
                <Link href="/transcripts" className="text-dim hover:text-accent">
                    Transcripts
                </Link>
            </p>
            <label className="flex items-start gap-3 py-1 text-[12px]">
                <span className="w-40 pt-1 text-dim">Folders (one per line)</span>
                <textarea
                    key={s.data?.transcriptDirs ?? ''}
                    defaultValue={s.data?.transcriptDirs ?? ''}
                    rows={3}
                    disabled={off}
                    spellCheck={false}
                    placeholder="provider=/path/to/sessions"
                    onBlur={(e) =>
                        save(
                            'transcriptDirs',
                            e.target.value
                                .split('\n')
                                .map((x) => x.trim())
                                .filter(Boolean)
                                .join('\n'),
                        )
                    }
                    className="input min-w-0 flex-1 font-mono"
                />
            </label>
            <label className="flex flex-wrap items-center gap-3 py-1 text-sm">
                <span className="w-40 text-dim">Idle before finished</span>
                <input
                    type="number"
                    min={1}
                    max={1440}
                    step={1}
                    disabled={off}
                    key={s.data?.transcriptsIdleMinutes ?? '30'}
                    defaultValue={s.data?.transcriptsIdleMinutes ?? '30'}
                    onBlur={(e) => {
                        const n = Math.round(Number(e.target.value))
                        if (n >= 1 && n <= 1440) save('transcriptsIdleMinutes', String(n), '30')
                        else e.target.value = s.data?.transcriptsIdleMinutes ?? '30'
                    }}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur()
                    }}
                    className="w-20 rounded border border-line bg-transparent px-2 py-1 font-mono"
                />
                <span className="text-muted">minutes</span>
            </label>
            <label className="flex flex-wrap items-center gap-3 py-1 text-sm">
                <span className="w-40 text-dim">Default OS user</span>
                <input
                    key={s.data?.transcriptsDefaultUser ?? ''}
                    defaultValue={s.data?.transcriptsDefaultUser ?? ''}
                    disabled={off}
                    placeholder="the panel's own user"
                    spellCheck={false}
                    onBlur={(e) => save('transcriptsDefaultUser', e.target.value.trim())}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur()
                    }}
                    className="input w-48 font-mono"
                />
                <span className="text-muted">whose sessions a user without a node mapping reads</span>
            </label>
            {set.error && <div className="mt-2 text-[12px] text-red-300">{set.error.message}</div>}
        </div>
    )
}

/** A JSON rules Setting edited as text, checked by its module's validator before Save. */
function JsonRulesSetting({
    k,
    title,
    validate,
    rows = 14,
    children,
}: {
    k: string
    title: string
    validate: (t: string) => string
    rows?: number
    children: React.ReactNode
}) {
    const utils = api.useUtils()
    const s = api.setting.all.useQuery()
    const set = api.setting.set.useMutation({ onSuccess: () => utils.setting.all.invalidate() })
    const [text, setText] = useState<string | null>(null)
    const cur = text ?? s.data?.[k] ?? ''
    const bad = cur.trim() ? validate(cur) : ''
    return (
        <div className="glow-card mt-4 min-w-0 p-5">
            <div className="font-medium">{title}</div>
            <p className="mt-2 mb-4 text-sm text-dim">{children}</p>
            <textarea
                value={cur}
                onChange={(e) => setText(e.target.value)}
                rows={rows}
                spellCheck={false}
                disabled={!s.data}
                className="input w-full font-mono text-[12px]"
            />
            <div className="mt-2 flex items-center gap-3 text-[12px]">
                <button
                    disabled={!!bad || set.isPending || text === null}
                    onClick={() => set.mutate({ key: k, value: cur }, { onSuccess: () => setText(null) })}
                    className="rounded border border-line px-3 py-1 hover:border-accent disabled:opacity-40"
                >
                    Save
                </button>
                {bad && <span className="text-red-300">{bad}</span>}
                {set.error && <span className="text-red-300">{set.error.message}</span>}
            </div>
        </div>
    )
}

/** The `namingRules` Setting (lib/naming-rules.mjs): repo renames, aliases, game keywords, repo classes. Per-source scan rules
 *  (weaponDefs, soundKinds, eventTable ...) are edited as JSON on each source in Tools > Assets > Sources. */
function NamingRulesSettings() {
    return (
        <JsonRulesSetting k="namingRules" title="Naming rules" validate={validateRules}>
            JSON that maps this workspace&apos;s repo names to projects: renames, rewrites, packGames, gameKeywords,
            gameAliases, lateAliases, repoClasses, twins, skipRepo, webRepo, backbone/dev patterns. Empty = generic
            rules only. Keys are documented at the top of <code className="font-mono">lib/naming-rules.mjs</code>;
            changes apply within 30 seconds.
        </JsonRulesSetting>
    )
}

/** The `assetNameRules` Setting (lib/asset-names.mjs): how asset ids become readable names, which rows are kit parts or map pieces. */
function AssetNameRulesSettings() {
    return (
        <JsonRulesSetting k="assetNameRules" title="Asset name rules" validate={validateNameRules} rows={8}>
            JSON for readable asset names and list rules: stripPrefix, hideSegment, labelStrip (regexes), noise, generic
            (path words), partPatterns (weapon-kit part ids, SQL LIKE), piecePacks, pieceDirs (map pieces). A key
            replaces its default; empty = generic defaults. Documented at the top of{' '}
            <code className="font-mono">lib/asset-names.mjs</code>; changes apply within 30 seconds.
        </JsonRulesSetting>
    )
}
