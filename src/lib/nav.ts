import { can, type Perms } from '../../lib/permissions.mjs'

export type NavLink = {
    href: string
    label: string
    icon: string
    perm?: string | string[]
    also?: string[]
    exact?: boolean
    count?: 'queue' | 'in_progress' | 'review' | 'blocked' | 'issues' | 'checks' | 'done' | 'live'
}
export type NavSection = { key: string; title: string; icon: string; links: NavLink[] }

export const TASK_LINKS: NavLink[] = [
    { href: '/tasks/queue', label: 'Queue', icon: 'Inbox', count: 'queue' },
    { href: '/tasks/in-progress', label: 'In progress', icon: 'Clock', count: 'in_progress' },
    { href: '/tasks/review', label: 'Review', icon: 'Check', count: 'review' },
    { href: '/tasks/blocked', label: 'Blocked', icon: 'Ban', count: 'blocked' },
    { href: '/tasks/issues', label: 'Issues', icon: 'Bug', count: 'issues' },
    { href: '/tasks/done', label: 'Done', icon: 'Check', count: 'done' },
    { href: '/tasks/all', label: 'All items', icon: 'List' },
]

export const NAV: NavSection[] = [
    {
        key: 'workspace',
        title: 'Workspace',
        icon: 'LayoutGrid',
        links: [
            { href: '/', label: 'Overview', icon: 'House', exact: true },
            { href: '/projects', label: 'Projects', icon: 'Folder' },
            {
                href: '/tasks/queue',
                label: 'Tasks',
                icon: 'List',
                also: ['/tasks', '/item'],
                perm: 'tasks.view',
                count: 'queue',
            },
        ],
    },
    {
        key: 'agents',
        title: 'Agents',
        icon: 'Bot',
        links: [
            {
                href: '/automation/orchestra',
                label: 'Orchestra',
                icon: 'Workflow',
                perm: ['automation.view', 'admin.orchestra'],
            },
            { href: '/transcripts/agents', label: 'Agent board', icon: 'Users', perm: 'agents.view', count: 'live' },
            { href: '/transcripts', label: 'Conversations', icon: 'MessagesSquare', perm: 'transcripts.view' },
            { href: '/usage', label: 'Usage', icon: 'ChartNoAxesColumn', perm: 'usage.view' },
        ],
    },
    {
        key: 'automation',
        title: 'Automation',
        icon: 'Clock',
        links: [
            { href: '/admin/schedules', label: 'Schedules', icon: 'Calendar', perm: 'admin.schedules' },
            { href: '/admin/runs', label: 'Runs & reports', icon: 'History', perm: 'admin.runs' },
            {
                href: '/automation/checks',
                label: 'Checks',
                icon: 'ListChecks',
                perm: 'automation.view',
                count: 'checks',
            },
            { href: '/automation/workflows', label: 'CI & releases', icon: 'GitBranch', perm: 'automation.view' },
            { href: '/admin/jobs', label: 'Jobs & scripts', icon: 'Terminal', perm: 'admin.jobs' },
            { href: '/admin/prompts', label: 'Prompts', icon: 'FileText', perm: 'admin.prompts' },
        ],
    },
    {
        key: 'game',
        title: 'Game tools',
        icon: 'Gamepad2',
        links: [
            {
                href: '/tools/assets',
                label: 'Assets & QA',
                icon: 'Box',
                perm: 'tools.view',
                also: ['/tools/rsi', '/tools/reviews', '/tools/content'],
            },
            { href: '/tools/maps', label: 'Maps', icon: 'Map', perm: 'tools.view', also: ['/tools/map-converter'] },
            { href: '/tools/perf', label: 'Performance', icon: 'Gauge', perm: 'tools.view' },
            { href: '/tools/playtest', label: 'Playtests', icon: 'Gamepad2', perm: 'tools.view' },
        ],
    },
    {
        key: 'operations',
        title: 'Infrastructure',
        icon: 'Server',
        links: [
            { href: '/admin/nodes', label: 'Nodes', icon: 'Server', perm: 'admin.nodes' },
            { href: '/admin/builds', label: 'Builds', icon: 'Hammer', perm: 'admin.builds' },
            { href: '/admin/databases', label: 'Databases', icon: 'Database', perm: 'admin.databases' },
            { href: '/admin/communication', label: 'Connections', icon: 'Network', perm: 'admin.comm' },
            { href: '/admin/web', label: 'Web checks', icon: 'Globe', perm: 'admin.web' },
            {
                href: '/tools/crashes',
                label: 'Crashes',
                icon: 'TriangleAlert',
                perm: 'tools.view',
                also: ['/admin/crashlog'],
            },
            { href: '/admin/crashlog', label: 'Workspace failures', icon: 'TriangleAlert', perm: 'admin.crashlog' },
        ],
    },
    {
        key: 'admin',
        title: 'Administration',
        icon: 'Shield',
        links: [
            { href: '/admin/settings', label: 'Workspace settings', icon: 'Settings', perm: 'admin.settings' },
            { href: '/admin/users', label: 'Users', icon: 'Users', perm: 'admin.users' },
            { href: '/admin/roles', label: 'Roles & permissions', icon: 'Shield', perm: 'admin.roles' },
        ],
    },
]

export const ASSET_TABS = [
    ['/tools/assets', 'Assets'],
    ['/tools/rsi/overview', 'RSI overview'],
    ['/tools/rsi', 'Findings'],
    ['/tools/reviews', 'Reviews & QA'],
    ['/tools/content', 'Content'],
] as const

export const allowed = (perms: Perms | null | undefined, perm?: string | string[]) =>
    !perm || (Array.isArray(perm) ? perm : [perm]).every((k) => can(perms, k))

export function visibleNav(perms: Perms) {
    return NAV.map((section) => ({
        ...section,
        links: section.links.filter(
            (link) => allowed(perms, link.perm) && !(link.href === '/admin/crashlog' && allowed(perms, 'tools.view')),
        ),
    })).filter((section) => section.links.length)
}

export const isActive = (path: string, link: Pick<NavLink, 'href' | 'also' | 'exact'>) =>
    [link.href, ...(link.also ?? [])].some((h) => path === h || (!link.exact && path.startsWith(h + '/'))) &&
    !(link.href === '/transcripts' && path.startsWith('/transcripts/agents'))
