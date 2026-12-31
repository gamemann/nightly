import { preview } from "~/server/mapMappings"
import { toolViewer } from "~/server/toolsServer"

export const dynamic = "force-dynamic"

// ?type=texture|model&side=original|converted&kind&original&replacement  ->  an image (or a colour swatch) or a GLB of that one prop.
// Original game content: signed-in viewers only, never cached by a shared cache.
export async function GET(req: Request) {
    const auth = await toolViewer(req, "tools.view")
    if ("deny" in auth) return auth.deny
    const p = new URL(req.url).searchParams
    const type = p.get("type"), side = p.get("side"), kind = p.get("kind"), original = p.get("original")
    if ((type !== "texture" && type !== "model") || (side !== "original" && side !== "converted") || !kind || !original) return new Response("bad request", { status: 400 })
    const x = await preview(type, side, { kind, original, replacement: p.get("replacement") ?? "" })
    if (!x) return new Response("no preview", { status: 404 })
    const headers = { "Cache-Control": "private, max-age=300", "X-Content-Type-Options": "nosniff" }
    if (x.bytes) return new Response(Uint8Array.from(x.bytes), { headers: { ...headers, "Content-Type": x.mime ?? "application/octet-stream" } })
    const [r, g, b] = (x.color ?? []).map((c) => Math.round(255 * Math.min(1, Math.max(0, Number(c) || 0)) ** (1 / 2.2)))
    return new Response(`<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="rgb(${r},${g},${b})"/></svg>`, { headers: { ...headers, "Content-Type": "image/svg+xml" } })
}
