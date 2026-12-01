import { db } from "~/server/db"
import { likeEsc, offsetOf, paged, type PageQuery, type PageSpec, type Paged } from "~/lib/paging"
import { RSI_DOMAINS, TIERS } from "~/lib/rsiDomains"

export type RsiRow = { id: number; domain: string; subject: string; assetId: number | null; code: string; tier: string; severity: string; status: string; state: string; verdict: string; before: number | null; after: number | null; trend: number | null; nextAction: string }
export type RsiDomainCount = { domain: string; open: number; resolved: number }
export type RsiCause = { domain: string; code: string; pack: string; severity: string; assets: number; findings: number; nextAction: string; href: string }
/** `view` is 'causes' (the default: one row per domain + flag + pack with the asset count) or 'assets' (the individual findings, the drill-down). */
export type RsiPageData = { tier: string; view: "causes" | "assets"; domains: RsiDomainCount[]; causes: Paged<RsiCause>; findings: Paged<RsiRow> }

export const RSI_SPEC: PageSpec = { sorts: ["subject", "domain", "code", "severity", "status", "trend"], sort: "severity", filters: ["domain", "status", "verdict", "code", "pack"] }
export const CAUSE_SPEC: PageSpec = { sorts: ["severity", "assets", "domain", "code", "pack"], sort: "severity" }
const CAUSE_SORT: Record<string, string> = { severity: "sev", assets: "assets", domain: "domain", code: "code", pack: "pack" }
const PACK_SQL = "substr(subject, 1, instr(subject || '/', '/') - 1)"
const SORT_SQL: Record<string, string> = {
    subject: "subject COLLATE NOCASE", domain: "domain", code: "code", status: "status", trend: "COALESCE(afterScore - beforeScore, 0)",
    severity: "CASE severity WHEN 'error' THEN 0 WHEN 'warn' THEN 1 WHEN 'info' THEN 2 ELSE 3 END",
}
const VERDICT_SQL = "CASE WHEN status = 'resolved' THEN 'pass' WHEN code = 'JUDGE_WRONG' THEN 'judge_wrong' WHEN state = 'fixed' OR code = 'UNVERIFIED' THEN 'unverified' ELSE 'fail' END"
const nn = (v: unknown) => Number(v ?? 0)

/** The asset findings (models, maps, animations, textures at one tier, sounds), one page at a time; the DB sorts, filters and counts. */
export async function loadRsiPage(tierParam: string | undefined, q: PageQuery, view: string | undefined = undefined, cq: PageQuery = q): Promise<RsiPageData> {
    const tier = (TIERS as readonly string[]).includes(tierParam ?? "") ? (tierParam as string) : "high"
    const doms = RSI_DOMAINS.map((d) => `'${d}'`).join(",")
    const base = `FROM RsiFinding WHERE domain IN (${doms}) AND (domain != 'textures' OR tier = ?)`
    const w: string[] = [], a: unknown[] = [tier]
    if (q.f.domain && (RSI_DOMAINS as readonly string[]).includes(q.f.domain)) { w.push("domain = ?"); a.push(q.f.domain) }
    if (q.f.code) { w.push("code = ?"); a.push(q.f.code) }
    if (q.f.pack) { w.push(`${PACK_SQL} = ?`); a.push(q.f.pack) }
    const w0 = [...w], a0 = a.slice(1)
    if (q.f.status) { w.push("status = ?"); a.push(q.f.status) }
    if (q.f.verdict) { w.push(`${VERDICT_SQL} = ?`); a.push(q.f.verdict) }
    if (q.q) { w.push("(subject LIKE ? ESCAPE '\\' OR code LIKE ? ESCAPE '\\' OR msg LIKE ? ESCAPE '\\')"); a.push(...[0, 1, 2].map(() => `%${likeEsc(q.q)}%`)) }
    const where = w.length ? ` AND ${w.join(" AND ")}` : ""
    const [counts, totalRow] = await Promise.all([
        db.$queryRawUnsafe<{ domain: string; open: unknown; resolved: unknown }[]>(`SELECT domain, SUM(status = 'open') open, SUM(status = 'resolved') resolved ${base} GROUP BY domain`, tier),
        db.$queryRawUnsafe<{ c: unknown }[]>(`SELECT COUNT(*) c ${base}${where}`, ...a),
    ])
    const total = nn(totalRow[0].c)
    const drill = view === "assets" || !!(q.f.code || q.f.pack || q.f.verdict || q.f.status || q.q)
    const by = new Map(counts.map((c) => [c.domain, c]))
    const domains = RSI_DOMAINS.map((d) => ({ domain: d, open: nn(by.get(d)?.open), resolved: nn(by.get(d)?.resolved) }))
    if (!drill) {
        // Grouped view: one entry per root cause (domain, flag code, pack) over the open findings; the asset count is distinct subjects.
        const cw = ["status = 'open'", ...w0], cargs = [tier, ...a0]
        if (cq.q) { cw.push("(subject LIKE ? ESCAPE '\\' OR code LIKE ? ESCAPE '\\')"); cargs.push(`%${likeEsc(cq.q)}%`, `%${likeEsc(cq.q)}%`) }
        const cwhere = ` AND ${cw.join(" AND ")}`
        const cgroup = `${base}${cwhere} GROUP BY domain, code, ${PACK_SQL}`
        const [n] = await db.$queryRawUnsafe<{ c: unknown }[]>(`SELECT COUNT(*) c FROM (SELECT 1 ${cgroup})`, ...cargs)
        const ctotal = nn(n.c)
        const crow = await db.$queryRawUnsafe<{ domain: string; code: string; pack: string; sev: unknown; assets: unknown; findings: unknown; nextAction: string }[]>(
            `SELECT domain, code, ${PACK_SQL} pack, MIN(CASE severity WHEN 'error' THEN 0 WHEN 'warn' THEN 1 WHEN 'info' THEN 2 ELSE 3 END) sev, COUNT(DISTINCT subject) assets, COUNT(*) findings, MAX(nextAction) nextAction ${cgroup}
             ORDER BY ${CAUSE_SORT[cq.sort] ?? "sev"} ${cq.dir === "desc" ? "DESC" : "ASC"}, assets DESC, domain, code, pack LIMIT ? OFFSET ?`, ...cargs, cq.size, offsetOf(ctotal, cq))
        const causes = crow.map((r): RsiCause => ({
            domain: r.domain, code: r.code, pack: r.pack, severity: ["error", "warn", "info"][nn(r.sev)] ?? "info", assets: nn(r.assets), findings: nn(r.findings), nextAction: r.nextAction,
            href: `/tools/rsi?view=assets&domain=${r.domain}&code=${encodeURIComponent(r.code)}&pack=${encodeURIComponent(r.pack)}&status=open${r.domain === "textures" ? `&tier=${tier}` : ""}`,
        }))
        return { tier, view: "causes", domains, causes: paged(causes, ctotal, cq), findings: paged([], 0, q) }
    }
    const rows = await db.$queryRawUnsafe<{ id: unknown; domain: string; subject: string; assetId: number | null; code: string; tier: string; severity: string; status: string; state: string; verdict: string; before: number | null; after: number | null; nextAction: string }[]>(
        `SELECT id, domain, subject, assetId, code, tier, severity, status, state, ${VERDICT_SQL} verdict, beforeScore before, afterScore after, nextAction ${base}${where}
         ORDER BY ${SORT_SQL[q.sort] ?? SORT_SQL.severity} ${q.dir === "desc" ? "DESC" : "ASC"}, id LIMIT ? OFFSET ?`, ...a, q.size, offsetOf(total, q))
    return {
        tier, view: "assets", domains, causes: paged([], 0, cq),
        findings: paged(rows.map((r) => ({ ...r, id: Number(r.id), trend: r.before != null && r.after != null ? r.after - r.before : null })), total, q),
    }
}
