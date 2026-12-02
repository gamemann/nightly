import { assetsFreshness } from "~/server/assetsFreshness"

const ago = (h: number) => (h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : h < 48 ? `${Math.round(h)} h` : `${Math.round(h / 24)} days`)
const at = (s: string) => s.slice(0, 16).replace("T", " ")

/** "Last scanned" line for the Asset Manager and Map Manager; a warning when nothing was ingested within rsiAuditMaxHours or sources went unscanned. */
export async function AssetsFreshness() {
    const f = await assetsFreshness()
    const warn = f.stale || f.staleSources.length > 0
    return (
        <div className={`mx-auto mt-2 max-w-6xl px-6 text-[11px] max-md:px-3 ${warn ? "text-amber-300" : "text-muted"}`} data-testid="assets-freshness">
            {f.ageHours == null ? "Never scanned: no audit has been ingested." : `Last scanned ${ago(f.ageHours)} ago (audit ingested ${f.ingestedAt ? at(f.ingestedAt) : "never"} UTC${f.scannedAt ? `, newest source scan ${at(f.scannedAt)} UTC` : ""}).`}
            {f.stale && ` STALE: the "RSI audit" job has not landed for more than ${f.limitHours} h, so these tables may be out of date.`}
            {!f.stale && f.staleSources.length > 0 && ` Not scanned within ${f.limitHours} h: ${f.staleSources.slice(0, 8).join(", ")}${f.staleSources.length > 8 ? ` and ${f.staleSources.length - 8} more` : ""}.`}
        </div>
    )
}
