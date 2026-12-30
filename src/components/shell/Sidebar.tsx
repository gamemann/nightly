'use client'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import {
    Bot,
    Box,
    Calendar,
    ChartNoAxesColumn,
    ChevronDown,
    Clock,
    Database,
    FileText,
    Folder,
    Gamepad2,
    Gauge,
    GitBranch,
    Globe,
    Hammer,
    History,
    House,
    LayoutGrid,
    List,
    ListChecks,
    LogOut,
    Map,
    Menu,
    MessagesSquare,
    Network,
    PanelLeftClose,
    PanelLeftOpen,
    Search,
    Server,
    Settings,
    Shield,
    Terminal,
    TriangleAlert,
    Users,
    Workflow,
    X,
    type LucideIcon,
} from 'lucide-react'
import type { Perms } from '../../../lib/permissions.mjs'
import { allowed, isActive, visibleNav } from '~/lib/nav'
import { api } from '~/trpc/react'
import { Moon } from './Moon'
import styles from './sidebar.module.css'

export type ShellViewer = { username: string; name: string; perms: Perms; admin: boolean }
const icons: Record<string, LucideIcon> = {
    Bot,
    Box,
    Calendar,
    ChartNoAxesColumn,
    Clock,
    Database,
    FileText,
    Folder,
    Gamepad2,
    Gauge,
    GitBranch,
    Globe,
    Hammer,
    History,
    House,
    LayoutGrid,
    List,
    ListChecks,
    Map,
    MessagesSquare,
    Network,
    Server,
    Settings,
    Shield,
    Terminal,
    TriangleAlert,
    Users,
    Workflow,
}
const railKey = 'nightly.sidebar.collapsed'
const groupsKey = 'nightly.sidebar.groups'
const defaults = { workspace: true, agents: true, automation: true } as Record<string, boolean>

export function Sidebar({ viewer }: { viewer: ShellViewer }) {
    const path = usePathname() ?? '/'
    const [collapsed, setCollapsed] = useState(false)
    const [open, setOpen] = useState(false)
    const [groups, setGroups] = useState<Record<string, boolean>>(defaults)
    const [search, setSearch] = useState('')
    const drawer = useRef<HTMLElement>(null)
    const trigger = useRef<HTMLButtonElement>(null)
    const nav = visibleNav(viewer.perms)
    const active = nav.find((s) => s.links.some((l) => isActive(path, l)))?.key
    const compact = collapsed && !open
    const counts = api.item.counts.useQuery(undefined, {
        refetchInterval: 30_000,
        enabled: allowed(viewer.perms, 'tasks.view'),
    })
    const live = api.agent.liveCount.useQuery(undefined, {
        refetchInterval: 15_000,
        enabled: allowed(viewer.perms, 'agents.view'),
    })
    const settings = api.setting.all.useQuery(undefined, { enabled: allowed(viewer.perms, 'admin.schedules') })

    useEffect(() => {
        try {
            setCollapsed(localStorage.getItem(railKey) === '1')
            const saved = JSON.parse(localStorage.getItem(groupsKey) ?? '{}')
            setGroups({ ...defaults, ...saved })
        } catch {
            setGroups(defaults)
        }
    }, [])
    useEffect(() => {
        setOpen(false)
        setSearch('')
        if (active) setGroups((prev) => ({ ...prev, [active]: true }))
    }, [path, active])
    useEffect(() => {
        if (!open) return
        const before = document.body.style.overflow
        document.body.style.overflow = 'hidden'
        drawer.current?.focus()
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setOpen(false)
            if (e.key !== 'Tab') return
            const items = drawer.current?.querySelectorAll<HTMLElement>('a,button:not(:disabled),input')
            if (!items?.length) return
            const visible = Array.from(items).filter((item) => item.getClientRects().length > 0)
            const first = visible[0]
            const last = visible.at(-1)
            if (!first || !last) return
            if (e.shiftKey && (document.activeElement === first || document.activeElement === drawer.current)) {
                e.preventDefault()
                last.focus()
            } else if (!e.shiftKey && document.activeElement === last) {
                e.preventDefault()
                first.focus()
            }
        }
        document.addEventListener('keydown', onKey)
        return () => {
            document.body.style.overflow = before
            document.removeEventListener('keydown', onKey)
            trigger.current?.focus()
        }
    }, [open])
    function toggle(key: string) {
        const next = { ...groups, [key]: !groups[key] }
        setGroups(next)
        try {
            localStorage.setItem(groupsKey, JSON.stringify(next))
        } catch {
            /* Storage may be disabled. */
        }
    }
    const term = search.trim().toLowerCase()
    const filtered = nav
        .map((s) => ({ ...s, links: s.links.filter((l) => (s.title + ' ' + l.label).toLowerCase().includes(term)) }))
        .filter((s) => s.links.length)
    const running = settings.data?.doRun === 'true'
    return (
        <>
            <button
                ref={trigger}
                className={styles.trigger}
                aria-label="Open menu"
                aria-expanded={open}
                onClick={() => setOpen(true)}
            >
                <Menu size={19} />
            </button>
            {open && <div className={styles.shade} onClick={() => setOpen(false)} />}
            <aside
                ref={drawer}
                tabIndex={-1}
                className={styles.rail}
                data-open={open}
                data-compact={compact}
                aria-label="Primary sidebar"
            >
                <div className={styles.brand}>
                    <Link href="/" title="Nightly" onClick={() => setOpen(false)}>
                        <Moon className="size-7" />
                        {!compact && 'Nightly'}
                    </Link>
                    <button
                        className={styles.fold}
                        aria-label={compact ? 'Expand sidebar' : 'Collapse sidebar'}
                        onClick={() => {
                            setCollapsed(!collapsed)
                            try {
                                localStorage.setItem(railKey, collapsed ? '0' : '1')
                            } catch {
                                /* Storage may be disabled. */
                            }
                            setSearch('')
                        }}
                    >
                        {compact ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
                    </button>
                    <button className={styles.close} aria-label="Close menu" onClick={() => setOpen(false)}>
                        <X size={18} />
                    </button>
                </div>
                {!compact && (
                    <label className={styles.search}>
                        <Search size={15} />
                        <input
                            type="search"
                            placeholder="Find a page"
                            aria-label="Find a page"
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                        />
                    </label>
                )}
                <nav className={styles.nav} aria-label="Main navigation">
                    {filtered.map((section) => {
                        const GroupIcon = icons[section.icon]
                        const expanded = compact || !!term || !!groups[section.key]
                        return (
                            <section key={section.key}>
                                {!compact && (
                                    <button
                                        className={styles.group}
                                        aria-expanded={expanded}
                                        aria-controls={'nav-' + section.key}
                                        data-active={section.key === active}
                                        disabled={!!term}
                                        onClick={() => toggle(section.key)}
                                    >
                                        <GroupIcon size={16} />
                                        {section.title}
                                        <ChevronDown size={15} />
                                    </button>
                                )}
                                <div id={'nav-' + section.key} hidden={!expanded}>
                                    {section.links.map((link) => {
                                        const Icon = icons[link.icon]
                                        const badge =
                                            link.count === 'live'
                                                ? live.data
                                                : link.count
                                                  ? counts.data?.[link.count]
                                                  : null
                                        return (
                                            <Link
                                                key={link.href}
                                                href={link.href}
                                                title={link.label}
                                                aria-current={isActive(path, link) ? 'page' : undefined}
                                                className={styles.item}
                                                onClick={() => setOpen(false)}
                                            >
                                                <Icon size={16} />
                                                {!compact && (
                                                    <>
                                                        <span>{link.label}</span>
                                                        {!!badge && <small>{badge}</small>}
                                                    </>
                                                )}
                                            </Link>
                                        )
                                    })}
                                </div>
                            </section>
                        )
                    })}
                    {!filtered.length && <p className="px-3 text-dim">No matching pages.</p>}
                </nav>
                <footer className={styles.footer}>
                    {allowed(viewer.perms, 'admin.schedules') && !compact && (
                        <Link href="/admin/schedules" className={styles.scheduler} data-running={running}>
                            <i />
                            Schedules {running ? 'active' : 'paused'}
                        </Link>
                    )}
                    <div className={styles.account}>
                        <Link
                            href="/account/settings"
                            title="Account settings"
                            aria-current={path.startsWith('/account') ? 'page' : undefined}
                        >
                            <b>{(viewer.name || viewer.username).slice(0, 1)}</b>
                            {!compact && <span>{viewer.name || viewer.username}</span>}
                        </Link>
                        {!compact && (
                            <form action="/api/logout" method="post">
                                <button title="Sign out" aria-label="Sign out">
                                    <LogOut size={16} />
                                </button>
                            </form>
                        )}
                    </div>
                </footer>
            </aside>
        </>
    )
}
