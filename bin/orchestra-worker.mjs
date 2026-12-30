import { readFileSync, accessSync, constants } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { execute, perform } from '../lib/orchestra-runtime.mjs'

const config = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const rpc = async (q) =>
    JSON.parse(
        await execute(
            config.coordinator ?? [process.execPath, resolve(import.meta.dirname, 'orchestra.mjs'), 'worker'],
            JSON.stringify(q),
            { timeout: 15000 },
        ),
    )
const bins = { 'claude-code': 'claude', openai: 'codex', opencode: 'opencode', gemini: 'gemini' }
function installed(bin) {
    return (
        bin.includes('/') ? [resolve(config.cwd, bin)] : process.env.PATH.split(':').map((dir) => resolve(dir, bin))
    ).some((path) => {
        try {
            accessSync(path, constants.X_OK)
            return true
        } catch {
            return false
        }
    })
}
const available = Object.keys(config.runtimes).filter((name) => {
    const r = config.runtimes[name]
    const ok =
        r.kind === 'api'
            ? !!r.url && (!r.keyEnv || !!process.env[r.keyEnv])
            : Object.hasOwn(bins, r.kind) && installed(r.bin ?? bins[r.kind])
    if (!ok) console.warn('Unavailable runtime:', name)
    return ok
})
if (!available.length) throw Error('No usable runtimes')
const worker = {
    name: config.name,
    caps: config.caps ?? [],
    tools: Object.keys(config.tools ?? {}).filter((name) => installed(config.tools[name].command[0])),
    runtimes: available,
    managed: available.filter((name) => ['api', 'claude-code', 'openai'].includes(config.runtimes[name].kind)),
    models: Object.fromEntries(available.map((name) => [name, config.runtimes[name].models ?? []])),
    descriptions: Object.fromEntries(
        Object.entries(config.tools ?? {}).map(([name, t]) => [name, t.description ?? '']),
    ),
}
accessSync(config.cwd, constants.R_OK)
async function poll() {
    const job = await rpc({ op: 'claim', worker })
    if (!job) return false
    const { run, name, token } = job
    const controller = new AbortController()
    const beat = setInterval(() => rpc({ op: 'beat', run, name, token }).catch(() => controller.abort()), 25000)
    try {
        const result = await perform(job, config, AbortSignal.any([controller.signal, AbortSignal.timeout(1800000)]))
        if (result.output) result.output = result.output.slice(0, 32000)
        await rpc({ op: 'finish', run, name, token, result })
        console.log(run, name, result.error ? 'failed' : 'done')
    } finally {
        clearInterval(beat)
    }
    return true
}
if (process.argv.includes('--once')) await poll()
else
    for (;;) {
        try {
            if (await poll()) continue
        } catch (e) {
            console.error(e.message)
        }
        await sleep(5000)
    }
