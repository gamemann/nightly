/** The visual-judge state of an asset: good, wrong (score 0), unverified (no passing verdict yet, never shown as pass), or '' for kinds the judge does not cover. */
export function JudgeBadge({ verdict, note }: { verdict: string; note?: string }) {
    if (!verdict) return null
    const cls = verdict === "good" ? "bg-emerald-400/15 text-emerald-300" : verdict === "wrong" ? "bg-red-400/15 text-red-300" : "bg-amber-400/15 text-amber-300"
    const label = verdict === "good" ? "judge: good" : verdict === "wrong" ? "judge: wrong" : "unverified"
    const tip = verdict === "unverified" ? "No passing visual-judge verdict yet (nightly assets verdict / nightly review verdict)" : note || label
    return <span data-testid="judge-badge" title={tip} className={`rounded px-1.5 text-[11px] ${cls}`}>{label}</span>
}
