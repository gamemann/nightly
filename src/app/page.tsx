import Link from 'next/link'
import { redirect } from 'next/navigation'
import { ArrowUpRight, Folder, ListChecks, MessagesSquare, Workflow } from 'lucide-react'
import { OverviewStats } from '~/components/OverviewStats'
import { allowed } from '~/lib/nav'
import { getViewer } from '~/server/auth'
import { db } from '~/server/db'
import { StatusPill } from '~/components/pills'

export default async function Home({
    searchParams,
}: {
    searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
    const viewer = await getViewer()
    if (!viewer) redirect('/login')
    const sp = await searchParams
    const can = (key: string | string[]) => allowed(viewer.perms, key)
    // Preserve existing audit bookmarks, including each list's paging and filters.
    if (can('tools.view') && Object.keys(sp).length) {
        const query = new URLSearchParams()
        for (const [key, value] of Object.entries(sp)) {
            for (const entry of Array.isArray(value) ? value : [value])
                if (entry !== undefined) query.append(key, entry)
        }
        redirect('/tools/rsi/overview?' + query)
    }
    const tasks = can('tasks.view')
    const runs = can('admin.runs')
    const [items, reports] = await Promise.all([
        tasks
            ? db.item.findMany({
                  where: { status: { in: ['in_progress', 'review', 'blocked'] } },
                  orderBy: { updatedAt: 'desc' },
                  take: 8,
                  select: { key: true, title: true, status: true },
              })
            : [],
        runs
            ? db.run.findMany({
                  orderBy: { startedAt: 'desc' },
                  take: 6,
                  select: { id: true, startedAt: true, status: true, schedule: { select: { name: true } } },
              })
            : [],
    ])
    const shortcuts = [
        { href: '/projects', label: 'Projects', icon: Folder, show: true },
        { href: '/transcripts', label: 'Conversations', icon: MessagesSquare, show: can('transcripts.view') },
        {
            href: '/automation/orchestra',
            label: 'Orchestra',
            icon: Workflow,
            show: can(['admin.orchestra', 'automation.view']),
        },
        { href: '/tools/rsi/overview', label: 'RSI overview', icon: ListChecks, show: can('tools.view') },
    ]
    return (
        <div className="panel-wrap panel-content">
            <header className="panel-head">
                <h1>Overview</h1>
                <div className="flex flex-wrap gap-2">
                    {shortcuts
                        .filter((s) => s.show)
                        .map(({ href, label, icon: Icon }) => (
                            <Link key={href} href={href} className="btn">
                                <Icon size={16} />
                                {label}
                            </Link>
                        ))}
                </div>
            </header>
            {(tasks || runs) && <OverviewStats tasks={tasks} runsLink={runs} />}
            <div className="grid gap-5 lg:grid-cols-2">
                {tasks && (
                    <section className="glow-card min-w-0 p-5">
                        <div className="panel-head">
                            <h2>Recent work</h2>
                            <Link href="/tasks/all" className="text-sm text-accent">
                                All tasks →
                            </Link>
                        </div>
                        {items.map((item) => (
                            <Link
                                key={item.key}
                                href={'/item/' + encodeURIComponent(item.key)}
                                className="flex items-center gap-3 border-t border-line py-3 hover:text-accent"
                            >
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate font-medium">{item.title}</span>
                                    <span className="text-xs text-muted">{item.key}</span>
                                </span>
                                <StatusPill status={item.status} />
                                <ArrowUpRight size={15} className="shrink-0 text-muted" />
                            </Link>
                        ))}
                        {!items.length && <p className="text-dim">No tasks in progress, in review, or blocked.</p>}
                    </section>
                )}
                {runs && (
                    <section className="glow-card min-w-0 p-5">
                        <div className="panel-head">
                            <h2>Recent runs</h2>
                            <Link href="/admin/runs" className="text-sm text-accent">
                                All reports →
                            </Link>
                        </div>
                        {reports.map((run) => (
                            <Link
                                key={run.id}
                                href={'/admin/runs/' + run.id}
                                className="flex items-center gap-3 border-t border-line py-3 hover:text-accent"
                            >
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate font-medium">
                                        {run.schedule?.name || 'Run'} · #{run.id}
                                    </span>
                                    <span className="text-xs text-muted">
                                        {run.startedAt.toISOString().slice(0, 16).replace('T', ' ')} UTC
                                    </span>
                                </span>
                                <StatusPill status={run.status} />
                                <ArrowUpRight size={15} className="shrink-0 text-muted" />
                            </Link>
                        ))}
                        {!reports.length && <p className="text-dim">No runs recorded.</p>}
                    </section>
                )}
            </div>
        </div>
    )
}
