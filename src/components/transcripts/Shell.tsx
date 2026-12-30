'use client'
import Link from 'next/link'
import { useParams, usePathname } from 'next/navigation'
import { useState } from 'react'
import { ConvList } from './ConvList'
import { api } from '~/trpc/react'
import { allowed } from '~/lib/nav'

export function Shell({ children }: { children: React.ReactNode }) {
    const params = useParams<{ id?: string }>()
    const path = usePathname()
    const me = api.account.me.useQuery()
    const [listOpen, setListOpen] = useState(false)
    const id = params?.id && /^\d+$/.test(params.id) ? Number(params.id) : undefined
    const index = path === '/transcripts'
    if (path === '/transcripts/agents') return <>{children}</>
    if (me.data && !allowed(me.data.perms, 'transcripts.view')) return <>{children}</>
    const canStart = allowed(me.data?.perms, 'transcripts.run')
    return (
        <div className="panel-wrap panel-content">
            <header className="panel-head">
                <h1>Conversations</h1>
                <div className="flex gap-2">
                    {!index && (
                        <button
                            className="btn lg:hidden"
                            aria-expanded={listOpen}
                            onClick={() => setListOpen(!listOpen)}
                        >
                            History
                        </button>
                    )}
                    {canStart && path !== '/transcripts/new' && (
                        <Link href="/transcripts/new" className="btn-primary">
                            New conversation
                        </Link>
                    )}
                </div>
            </header>
            <div className="grid gap-4 lg:grid-cols-[minmax(270px,30%)_minmax(0,1fr)]">
                <aside
                    className={`glow-card min-w-0 overflow-hidden ${index ? 'lg:col-span-2' : listOpen ? '' : 'max-lg:hidden'} ${index ? 'h-[calc(100dvh-145px)]' : 'h-[55dvh] lg:h-[calc(100dvh-145px)]'}`}
                >
                    <ConvList activeId={id} onPick={() => setListOpen(false)} full={index} />
                </aside>
                {!index && (
                    <section className="glow-card h-[calc(100dvh-195px)] min-h-[460px] min-w-0 overflow-hidden lg:h-[calc(100dvh-145px)]">
                        {children}
                    </section>
                )}
            </div>
        </div>
    )
}
