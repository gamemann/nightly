"use client"
import Link from "next/link"
import { DataTable, type Column } from "./DataTable"
import type { PageQuery } from "~/lib/paging"
import { RSI_DOMAINS, TIERS } from "~/lib/rsiDomains"
import type { RsiCause, RsiPageData, RsiRow } from "~/server/rsiPage"

const sevCls = (s: string) => (s === "error" ? "bg-red-400/15 text-red-300" : s === "warn" ? "bg-amber-400/15 text-amber-300" : "bg-hover text-dim")
const VERDICT_CLS: Record<string, string> = { pass: "text-emerald-300", unverified: "text-amber-300", judge_wrong: "text-red-300", fail: "text-red-300" }
const num = (n: number | null) => (n == null ? "-" : Number.isInteger(n) ? String(n) : n.toFixed(1))

function Trend({ r }: { r: RsiRow }) {
    if (r.trend == null) return <span className="text-muted">-</span>
    if (r.trend === 0) return <span className="text-muted">flat ({num(r.after)})</span>
    return <span className={`tabular-nums ${r.trend > 0 ? "text-emerald-300" : "text-red-300"}`}>{r.trend > 0 ? "up" : "down"} {num(r.before)} to {num(r.after)}</span>
}

const COLS: Column<RsiRow>[] = [
    { key: "subject", label: "Subject", sortable: true, render: (r) => <Link href={r.assetId ? `/tools/assets/${r.assetId}` : "/tools/assets"} className="hover:underline">{r.subject}</Link> },
    { key: "domain", label: "Domain", sortable: true, className: "text-dim", render: (r) => r.domain },
    { key: "code", label: "Finding", sortable: true, render: (r) => <><span className={`rounded px-1.5 py-px text-[11px] ${sevCls(r.severity)}`}>{r.code}</span>{r.tier && <span className="ml-1 text-[10px] text-muted">{r.tier}</span>}</> },
    { key: "status", label: "Status", sortable: true, render: (r) => r.status },
    { key: "verdict", label: "Verdict", render: (r) => <span className={VERDICT_CLS[r.verdict] ?? ""}>{r.verdict}</span> },
    { key: "trend", label: "Trend", sortable: true, render: (r) => <Trend r={r} /> },
    { key: "next", label: "Next action", className: "text-dim", render: (r) => r.nextAction },
]
const CAUSE_COLS: Column<RsiCause>[] = [
    { key: "domain", label: "Domain", sortable: true, className: "text-dim", render: (r) => r.domain },
    { key: "code", label: "Cause", sortable: true, render: (r) => <><span className={`rounded px-1.5 py-px text-[11px] ${sevCls(r.severity)}`}>{r.code}</span>{r.code === "UNVERIFIED" && <span className="ml-1 text-[10px] text-amber-300">no judge verdict</span>}{r.code === "JUDGE_WRONG" && <span className="ml-1 text-[10px] text-red-300">judge said wrong</span>}</> },
    { key: "pack", label: "Pack", sortable: true, render: (r) => r.pack },
    { key: "assets", label: "Assets", sortable: true, className: "tabular-nums", render: (r) => <Link href={r.href} className="underline hover:no-underline">{r.assets} {r.assets === 1 ? "asset" : "assets"}</Link> },
    { key: "severity", label: "Severity", sortable: true, render: (r) => r.severity },
    { key: "next", label: "Next action", className: "text-dim", render: (r) => r.nextAction },
]
const opts = (xs: readonly string[]) => xs.map((value) => ({ value }))

export function RsiPage({ d, q, cq }: { d: RsiPageData; q: PageQuery; cq: PageQuery }) {
    return (
        <div className="p-4">
            <h1 className="mb-3 text-lg font-semibold">RSI findings</h1>
            <div className="mb-3 flex flex-wrap gap-2">
                {d.domains.map((c) => (
                    <Link key={c.domain} href={`/tools/rsi?domain=${c.domain}`} className="rounded-lg border border-line bg-panel/60 px-3 py-2 hover:bg-hover/40">
                        <div className="text-[11px] font-semibold uppercase tracking-wide text-dim">{c.domain}</div>
                        <div className="text-[12px] tabular-nums"><span className={c.open ? "text-red-300" : "text-muted"}>{c.open} open</span> <span className="text-muted">/</span> <span className="text-emerald-300">{c.resolved} resolved</span></div>
                    </Link>
                ))}
            </div>
            <p className="mb-2 text-[12px] text-dim">Texture findings are judged per video-settings tier; showing <b>{d.tier}</b> ({TIERS.map((t) => <Link key={t} href={`/tools/rsi?tier=${t}`} className="mr-1 underline">{t}</Link>)}).</p>
            {d.view === "causes" ? (
                <>
                    <p className="mb-2 text-[12px] text-dim">Open findings grouped by root cause (flag and pack): each row is one cause, the asset count links to the individual assets. <Link href="/tools/rsi?view=assets" className="underline">All individual findings</Link></p>
                    <DataTable cols={CAUSE_COLS} data={d.causes} rowKey={(r) => `${r.domain}|${r.code}|${r.pack}`} sort={cq.sort} dir={cq.dir} q={cq.q} ns="c" searchHint="Search cause or asset"
                        empty="No open findings: run nightly assets refresh." />
                </>
            ) : (
                <>
                    <p className="mb-2 text-[12px] text-dim"><Link href="/tools/rsi" className="underline">Back to causes</Link>{q.f.code && <> | cause <b>{q.f.code}</b></>}{q.f.pack && <> in <b>{q.f.pack}</b></>}</p>
                <DataTable cols={COLS} data={d.findings} rowKey={(r) => r.id} sort={q.sort} dir={q.dir} q={q.q} active={q.f} searchHint="Search subject, code, message"
                    empty="No findings: run nightly assets refresh."
                    filters={[{ key: "domain", label: "Domain", options: opts(RSI_DOMAINS) }, { key: "status", label: "Status", options: opts(["open", "resolved"]) }, { key: "verdict", label: "Verdict", options: opts(["fail", "unverified", "judge_wrong", "pass"]) }]} />
                </>
            )}
        </div>
    )
}
