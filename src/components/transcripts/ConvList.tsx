'use client'
import Link from 'next/link'
import { useState } from 'react'
import { api } from '~/trpc/react'
import { ago } from '~/components/pills'
import { providerLabel } from '~/lib/providers'
import { baseName, short } from './types'

export function ConvList({ activeId, onPick, full }: { activeId?: number; onPick: () => void; full: boolean }) {
    const [q, setQ] = useState('')
    const [provider, setProvider] = useState('')
    const list = api.transcripts.list.useQuery(
        { q, provider, limit: 200 },
        { refetchInterval: 10_000, placeholderData: (p) => p },
    )
    const providers = api.transcripts.providers.useQuery()
    return (
        <div className="flex h-full min-h-0 flex-col">
            <div className="flex flex-wrap gap-3 border-b border-line p-4">
                <input
                    className="input min-w-0 flex-1"
                    placeholder="Search conversations"
                    aria-label="Search conversations"
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                />
                {providers.data && providers.data.length > 1 && (
                    <select
                        className="select"
                        aria-label="Provider"
                        value={provider}
                        onChange={(e) => setProvider(e.target.value)}
                    >
                        <option value="">All providers</option>
                        {providers.data.map((id) => (
                            <option key={id} value={id}>
                                {providerLabel(id)}
                            </option>
                        ))}
                    </select>
                )}
            </div>
            <div className="min-h-0 flex-1 overflow-auto">
                {list.error && <div className="p-4 text-sm text-red-300">{list.error.message}</div>}
                {list.isLoading && <div className="p-8 text-center text-dim">Loading conversations…</div>}
                {list.data
                    ?.filter((c) => !provider || c.provider === provider)
                    .map((c) => (
                        <Link
                            href={'/transcripts/' + c.id}
                            key={c.id}
                            prefetch={false}
                            onClick={onPick}
                            aria-current={c.id === activeId ? 'page' : undefined}
                            className="flex items-center gap-4 border-b border-line px-5 py-4 hover:bg-panel-2 aria-[current=page]:bg-hover"
                        >
                            <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2">
                                    {c.live && (
                                        <span className="size-2 shrink-0 rounded-full bg-emerald-300" title="Live" />
                                    )}
                                    <span className="truncate font-medium">
                                        {short(c.title || c.description || 'Untitled conversation', 100)}
                                    </span>
                                </div>
                                <div className="mt-1 truncate text-xs text-dim">
                                    {baseName(c.cwd)} · {c.osUser} · {providerLabel(c.provider)}
                                </div>
                            </div>
                            {full && <span className="hidden text-sm text-dim md:block">{c.model}</span>}
                            {full && (
                                <span className="hidden text-xs text-dim lg:block">{c.messageCount} messages</span>
                            )}
                            <span className="shrink-0 text-xs text-dim">{ago(c.lastAt)}</span>
                        </Link>
                    ))}
                {list.data && !list.data.length && (
                    <div className="p-10 text-center text-dim">
                        {q || provider ? 'No matching conversations.' : 'No conversations yet.'}
                    </div>
                )}
            </div>
        </div>
    )
}
