import { Agents } from '~/components/Agents'
import { AgentsView } from '~/components/transcripts/AgentsView'
import { guarded } from '~/server/pageGuard'
import { allowed } from '~/lib/nav'

export default async function AgentsPage() {
    const {viewer,no} = await guarded('agents.view')
    if (!viewer) return no
    return <>
        <Agents />
        {allowed(viewer.perms,'transcripts.view') && <AgentsView />}
    </>
}
