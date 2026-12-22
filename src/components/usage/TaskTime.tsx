'use client'
import { Suspense, useState } from 'react'
import { api } from '~/trpc/react'
import { parsePage } from '~/lib/paging'
import { Pagination, useUrlParams } from '../Pagination'
import { Empty, Err, Page, TH } from '../ui/Page'
import { USAGE_TABS } from './tabs'

const RANGES: [string, number][] = [['24h', 1], ['7d', 7], ['30d', 30], ['90d', 90], ['all', 0]]
const min = (n: number) => (n >= 600 ? (n / 60).toFixed(1) + ' h' : n.toFixed(1) + ' min')
const when = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ')
const table = 'w-full text-[12px] tabular-nums'
const box = 'mb-4 overflow-x-auto rounded-lg border border-line bg-panel/40'

export function TaskTime() {
    return <Suspense fallback={null}><Report /></Suspense>
}

function Report() {
    const [days, setDays] = useState(30)
    const [type, setType] = useState('')
    const { sp, set } = useUrlParams()
    const { page, size } = parsePage(sp, { sorts: [], sort: '' })
    const q = api.usage.tasks.useQuery({ days, type, page, size }, { refetchInterval: 60_000, placeholderData: (prev) => prev })
    const d = q.data
    const pick = (t: string) => { setType(t === type ? '' : t); set({ page: '' }) }
    return (
        <Page title="Usage" tabs={USAGE_TABS}
            hint={`Active agent minutes per kind of task, from each subagent's spawn description. Waiting calls, heavy queue waits and silent gaps over ${d?.idleGapMin ?? 10} min are left out. Click a type to filter.`}
            actions={RANGES.map(([l, n]) => <button key={l} onClick={() => { setDays(n); set({ page: '' }) }} className={`rounded border border-line px-2 py-1 text-[12px] hover:bg-hover ${days === n ? 'bg-hover text-sky-300' : ''}`}>{l}</button>)}>
            <Err e={q.error} />
            {q.isLoading && <div className="p-6 text-center text-muted">Loading…</div>}
            {!q.isLoading && !q.error && !d && <Empty>No task data yet: it arrives with the next <code>scripts/usage-ship.sh</code> run (or <code>nightly usage ingest</code>).</Empty>}
            {d && (
                <>
                    <div className={box}>
                        <table className={table}>
                            <thead className="text-muted"><tr><TH>Task type</TH><TH right>Count</TH><TH right>Median</TH><TH right>Slowest 10% from</TH><TH right>Total</TH></tr></thead>
                            <tbody>{d.types.map((t) => (
                                <tr key={t.type} className={`cursor-pointer border-t border-line hover:bg-hover ${type === t.type ? 'bg-hover' : ''}`} onClick={() => pick(t.type)}>
                                    <td className="px-2 py-1">{t.type}</td><td className="px-2 text-right">{t.count}</td><td className="px-2 text-right">{min(t.median)}</td><td className="px-2 text-right">{min(t.p90)}</td><td className="px-2 text-right">{min(t.total)}</td>
                                </tr>
                            ))}</tbody>
                        </table>
                    </div>
                    <h2 className="mb-1 text-[13px] font-semibold">Per map / item {d.itemCount > d.items.length && <span className="font-normal text-muted">(top {d.items.length} of {d.itemCount} by time)</span>}</h2>
                    <div className={box}>
                        <table className={table}>
                            <thead className="text-muted"><tr><TH>Map / item</TH><TH>Type</TH><TH right>Runs</TH><TH right>Total</TH></tr></thead>
                            <tbody>{d.items.map((i) => (
                                <tr key={i.key + i.type} className="border-t border-line"><td className="px-2 py-1">{i.key}</td><td className="px-2">{i.type}</td><td className="px-2 text-right">{i.count}</td><td className="px-2 text-right">{min(i.total)}</td></tr>
                            ))}</tbody>
                        </table>
                    </div>
                    <h2 className="mb-1 text-[13px] font-semibold">Runs</h2>
                    <div className={box}>
                        <table className={table}>
                            <thead className="text-muted"><tr><TH>Started (UTC)</TH><TH>Task</TH><TH>Type</TH><TH>Map / item</TH><TH right>Active</TH></tr></thead>
                            <tbody>{d.tasks.rows.map((t) => (
                                <tr key={t.agent + t.started} className="border-t border-line"><td className="px-2 py-1 whitespace-nowrap">{when(t.started)}</td><td className="px-2">{t.description}</td><td className="px-2 whitespace-nowrap">{t.type}</td><td className="px-2">{t.key}</td><td className="px-2 text-right whitespace-nowrap">{min(t.minutes)}</td></tr>
                            ))}</tbody>
                        </table>
                    </div>
                    <Pagination p={d.tasks} />
                </>
            )}
        </Page>
    )
}
