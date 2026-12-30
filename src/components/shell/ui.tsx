import Link from 'next/link'
import type { ReactNode } from 'react'

// Small building blocks every page of the new shell uses. Server-safe (no hooks).

export function PageHeader({ title, sub, actions, children }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode; children?: ReactNode }) {
    return (
        <header className="px-6 pt-7 pb-1 max-md:px-4">
            <div className="panel-head">
                <div className="min-w-0">
                    <h1 className="font-semibold tracking-tight">{title}</h1>
                    {sub && <p className="mt-0.5 text-[13px] text-dim">{sub}</p>}
                </div>
                {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
            </div>
            {children}
        </header>
    )
}

export function EmptyState({ title, children }: { title: ReactNode; children?: ReactNode }) {
    return (
        <div className="glow-card mx-auto my-10 max-w-md p-6 text-center">
            <div className="text-sm font-medium">{title}</div>
            {children && <div className="mt-1.5 text-[13px] text-dim">{children}</div>}
        </div>
    )
}

export function NoAccess({ perm }: { perm: string | string[] }) {
    return (
        <EmptyState title="No access">
            This page needs the permission {(Array.isArray(perm) ? perm : [perm]).map((p) => <code key={p} className="mx-0.5 rounded bg-panel-2 px-1">{p}</code>)}. Ask an admin.
        </EmptyState>
    )
}

/** A page a later phase fills in. The page renders this until its component lands. */
export function Scaffold({ title, phase, children, links }: { title: string; phase: number; children: ReactNode; links?: [string, string][] }) {
    return (
        <div>
            <PageHeader title={title} sub={`Coming in phase ${phase}`} />
            <div className="glow-card m-6 max-w-2xl space-y-3 p-5 text-[13px] text-dim">
                <div>{children}</div>
                {links?.length ? (
                    <div className="flex flex-wrap gap-2 pt-1">
                        {links.map(([href, label]) => <Link key={href} href={href} className="btn">{label}</Link>)}
                    </div>
                ) : null}
            </div>
        </div>
    )
}

/** Tabs as links (server-rendered). `active` is the href of the current tab. */
export function LinkTabs({ tabs, active }: { tabs: readonly (readonly [string, string])[]; active: string }) {
    return (
        <nav className="panel-tabs mx-6 max-md:mx-4">
            {tabs.map(([href, label]) => (
                <Link key={href} href={href} aria-current={href===active?'page':undefined}>{label}</Link>
            ))}
        </nav>
    )
}
