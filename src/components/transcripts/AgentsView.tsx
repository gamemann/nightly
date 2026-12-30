'use client'
import Link from 'next/link'
import { useState } from 'react'
import { api } from '~/trpc/react'
import { ago } from '~/components/pills'
import { short, tokens } from './types'

export function AgentsView() {
    const [q, setQ] = useState('')
    const a = api.transcripts.agents.useQuery({ q }, { refetchInterval: 15_000, placeholderData: (p) => p })
    return (
        <div className="panel-wrap panel-content">
            <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-3">
                    <h2>Subagent threads</h2>
                    <input
                        className="input ml-auto w-64 text-[12px]"
                        placeholder="Search agents and parents"
                        value={q}
                        onChange={(e) => setQ(e.target.value)}
                    />
                </div>
                <div className="overflow-hidden rounded-lg border border-line bg-panel">
                    {a.error && <div className="p-3 text-[12px] text-red-300">{a.error.message}</div>}
                    {a.data?.threads.map((t) => (
                        <Link
                            key={t.id}
                            href={`/transcripts/${t.id}`}
                            className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 text-sm last:border-0 hover:bg-hover"
                        >
                            <span className="w-28 shrink-0 truncate font-medium text-accent">
                                {String(t.agentType) || 'agent'}
                            </span>
                            <span className="min-w-0 flex-1 truncate text-dim">
                                {short(String(t.description) || '(no description)', 120)}
                            </span>
                            <span className="hidden w-48 truncate text-muted md:block" title="Parent conversation">
                                {t.parentTitle ? short(String(t.parentTitle), 40) : ''}
                            </span>
                            <span className="w-24 text-right text-muted">
                                {t.messageCount} msgs · {tokens(t.outTokens)}
                            </span>
                            <span className="w-14 text-right text-muted">{ago(String(t.lastAt))}</span>
                        </Link>
                    ))}
                    {a.data && !a.data.threads.length && (
                        <div className="p-4 text-center text-[12px] text-muted">No subagent threads.</div>
                    )}
                </div>
            </div>
        </div>
    )
}
