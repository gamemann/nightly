import { getViewer } from '~/server/auth'
import { allowed } from '~/lib/nav'
import { ClientTabs } from './ClientTabs'

export async function CrashTabs() {
    const viewer = await getViewer()
    if (!allowed(viewer?.perms, ['tools.view', 'admin.crashlog'])) return null
    return (
        <div className="mx-auto max-w-6xl px-6 pt-2 max-md:px-4">
            <ClientTabs
                label="Crash reports"
                tabs={[
                    ['/tools/crashes', 'Game crashes'],
                    ['/admin/crashlog', 'Workspace failures'],
                ]}
            />
        </div>
    )
}
