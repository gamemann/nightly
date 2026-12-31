import { db } from "~/server/db"
import { toolViewer } from "~/server/toolsServer"
import { checkRow, rowData } from "../../../../../lib/map-mappings.mjs"

export const dynamic = "force-dynamic"

// POST form: save a map_mapping row (used by the next conversion), or delete one (action=delete&id). Redirects back to `back`.
export async function POST(req: Request) {
    const auth = await toolViewer(req, "tools.edit")
    if ("deny" in auth) return auth.deny
    const form = await req.formData()
    const s = (k: string) => String(form.get(k) ?? "").trim()
    const back = s("back").startsWith("/tools/maps/mappings") ? s("back") : "/tools/maps/mappings"
    const u = new URL(back, "http://panel")
    const done = () => new Response(null, { status: 303, headers: { Location: u.pathname + u.search } })
    if (s("action") === "delete") {
        const id = Number(s("id"))
        if (!Number.isInteger(id)) return Response.json({ error: "bad id" }, { status: 400 })
        await db.map_mapping.deleteMany({ where: { id } })
        return done()
    }
    const scope = s("scope")
    const key = { scope, game: scope === "global" ? "" : s("game"), map: scope === "map" ? s("map") : "", kind: s("kind"), original: s("original") }
    const row = { ...key, matching: s("matching") === "pattern" ? "pattern" : "exact", replacement: s("replacement"), source: s("source"), url: s("url"), author: s("author"), licence: s("licence"), note: s("note") }
    const bad = checkRow(row)
    if (bad) return Response.json({ error: bad }, { status: 400 })
    const where = { scope_game_map_kind_original: key }
    const before = await db.map_mapping.findUnique({ where, select: { data: true } })
    let data: string
    // the form shows the tint only: what else the row carries (a class's component, a material's water) stays
    try { data = rowData(key.kind, before?.data, { tint: s("tint"), replacement: row.replacement }) } catch (e) { return Response.json({ error: (e as Error).message }, { status: 400 }) }
    const now = new Date().toISOString()
    const set = { matching: row.matching, replacement: row.replacement, source: row.source, url: row.url, author: row.author, licence: row.licence, note: row.note, data, updatedAt: now, updatedBy: auth.viewer.username }
    await db.map_mapping.upsert({ where, create: { ...key, ...set, enabled: 1, createdAt: now }, update: set })
    return done()
}
