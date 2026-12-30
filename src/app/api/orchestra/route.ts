import { execFile } from 'node:child_process'
import { viewerFromRequest } from '~/server/auth'
import { allowed } from '~/lib/nav'

export async function POST(req: Request) {
    const viewer = await viewerFromRequest(req)
    if (!allowed(viewer?.perms, 'admin.orchestra')) return new Response(null, { status: 403 })
    const input = await req.text()
    if (input.length > 512000) return new Response(null, { status: 413 })
    return new Promise<Response>((resolve) => {
        const child = execFile(
            process.execPath,
            ['--no-warnings', 'bin/orchestra.mjs'],
            { timeout: 15000, maxBuffer: 64 * 1024 * 1024 },
            (err, out, stderr) => {
                if (err)
                    resolve(
                        Response.json({ error: stderr.slice(0, 600) || 'Coordinator unavailable' }, { status: 400 }),
                    )
                else resolve(new Response(out, { headers: { 'Content-Type': 'application/json' } }))
            },
        )
        child.stdin?.on('error', () => {})
        child.stdin?.end(input)
    })
}
