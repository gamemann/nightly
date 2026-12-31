import { readFile } from "node:fs/promises"
import path from "node:path"
import { dataDir } from "~/server/mapMappings"
import { toolViewer } from "~/server/toolsServer"
import { soundFile } from "../../../../../../lib/map-mappings.mjs"

export const dynamic = "force-dynamic"

const MIME: Record<string, string> = { ".ogg": "audio/ogg", ".wav": "audio/wav", ".mp3": "audio/mpeg" }

// ?side=original|replacement&name  ->  the sound copied into the data folder. Signed-in viewers only.
export async function GET(req: Request) {
    const auth = await toolViewer(req, "tools.view")
    if ("deny" in auth) return auth.deny
    const p = new URL(req.url).searchParams
    const file = soundFile(dataDir(), p.get("side") ?? "", p.get("name") ?? "")
    if (!file) return new Response("not found", { status: 404 })
    return new Response(await readFile(file), { headers: { "Content-Type": MIME[path.extname(file)] ?? "application/octet-stream", "Cache-Control": "private, max-age=300", "X-Content-Type-Options": "nosniff" } })
}
