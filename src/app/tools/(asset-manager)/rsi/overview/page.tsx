import { RsiBoard } from "~/components/RsiBoard"
import { parsePage } from "~/lib/paging"
import { BLOCKER_SPEC, CAUSE_SPEC, FINDING_SPEC, WORST_SPEC, loadBoard } from "~/server/rsiBoard"
import { guard } from '~/server/pageGuard'

export const dynamic = "force-dynamic"

/** RSI overview (findings per domain, worst assets, blockers). The findings table is paged, sorted, filtered and searched in SQL. */
export default async function AuditOverview({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
    const no = await guard('tools.view')
    if (no) return no
    const sp = await searchParams
    const tier = Array.isArray(sp.tier) ? sp.tier[0] : sp.tier
    const q = parsePage(sp, FINDING_SPEC)
    const bq = parsePage(sp, BLOCKER_SPEC, "b")
    const wq = parsePage(sp, WORST_SPEC, "w")
    const cq = parsePage(sp, CAUSE_SPEC, "c")
    return <RsiBoard b={await loadBoard(tier, q, bq, wq, cq)} q={q} bq={bq} wq={wq} cq={cq} />
}
