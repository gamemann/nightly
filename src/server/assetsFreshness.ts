import { db } from "./db"

export type Freshness = { ingestedAt: string | null; scannedAt: string | null; ageHours: number | null; limitHours: number; stale: boolean; staleSources: string[] }

const DEFAULT_LIMIT = 36   // lib/rsi.mjs rsiAuditMaxHours

/** How current the asset and map tables are: the newest audit ingest, the newest source scan, and the sources not scanned within the limit (the Setting rsiAuditMaxHours, 0 = no warning). */
export async function assetsFreshness(now = Date.now()): Promise<Freshness> {
    const [hist, sources, setting] = await Promise.all([
        db.assetAuditHistory.findFirst({ orderBy: [{ at: "desc" }, { id: "desc" }], select: { at: true } }),
        db.assetSource.findMany({ where: { enabled: true }, select: { name: true, lastScanAt: true } }),
        db.setting.findUnique({ where: { key: "rsiAuditMaxHours" } }),
    ])
    const n = setting ? Number(setting.value) : DEFAULT_LIMIT
    const limitHours = Number.isFinite(n) ? n : DEFAULT_LIMIT
    const ingestedAt = hist?.at ?? null
    const scannedAt = sources.map((s) => s.lastScanAt).filter(Boolean).sort().at(-1) ?? null
    const newest = [ingestedAt, scannedAt].filter(Boolean).sort().at(-1) ?? null
    const ageHours = newest ? (now - Date.parse(newest)) / 3600_000 : null
    const staleSources = limitHours ? sources.filter((s) => !s.lastScanAt || (now - Date.parse(s.lastScanAt)) / 3600_000 > limitHours).map((s) => s.name).sort() : []
    return { ingestedAt, scannedAt, ageHours, limitHours, stale: !!limitHours && (ageHours == null || ageHours > limitHours), staleSources }
}
