'use client'
import Link from 'next/link'
import { usePathname } from 'next/navigation'

export function ClientTabs({
    tabs,
    label = 'Views',
}: {
    tabs: readonly (readonly [string, string])[]
    label?: string
}) {
    const path = usePathname() ?? ''
    const active = tabs
        .map(([h]) => h)
        .filter((h) => path === h || path.startsWith(h + '/'))
        .sort((a, b) => b.length - a.length)[0]
    return (
        <nav className="panel-tabs" aria-label={label}>
            {tabs.map(([href, name]) => (
                <Link key={href} href={href} aria-current={active === href ? 'page' : undefined}>
                    {name}
                </Link>
            ))}
        </nav>
    )
}
