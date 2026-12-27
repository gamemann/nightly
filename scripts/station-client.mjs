// Caller-side half of `nightly station run --file` and `station fetch`. bin/nightly starts it as the calling user, before
// any forwarding, so only this process touches the caller's files; the command itself gets them over stdin/stdout.
import { spawn } from 'node:child_process'
import { lstatSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFrame, writeFrame } from '../lib/station-frame.mjs'
import { safeSegments } from '../lib/station-store.mjs'

// NIGHTLY_BIN: a per-user wrapper that switches user (sudo -u core) runs this file first, so files are read as the caller.
const nightly = process.env.NIGHTLY_BIN || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'nightly')
const die = (msg) => { process.stderr.write(`nightly: ${msg}\n`); process.exit(1) }

const argv = process.argv.slice(2)
const dash = argv.indexOf('--')
const head = dash < 0 ? argv : argv.slice(0, dash)
const tail = dash < 0 ? [] : argv.slice(dash)

// Takes every `--flag v` / `--flag=v` out of head.
function take(flag) {
    const values = []
    for (let i = 0; i < head.length; i++) {
        if (head[i] === flag) { values.push(head[i + 1] ?? die(`${flag} needs a value`)); head.splice(i--, 2) }
        else if (head[i].startsWith(`${flag}=`)) { values.push(head[i].slice(flag.length + 1)); head.splice(i--, 1) }
    }
    return values
}

const exit = (child) => new Promise((resolve) => child.on('close', (code) => resolve(code ?? 1)))

try {
    if (head[1] === 'run') {
        const files = take('--file').map((spec) => {
            const eq = spec.lastIndexOf('=')
            const file = eq > 0 ? spec.slice(0, eq) : spec
            const name = eq > 0 ? spec.slice(eq + 1) : path.basename(spec)
            safeSegments(name)
            if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) die(`--file: not a regular file: ${file}`)
            return { file, path: name }
        })
        const child = spawn(nightly, [...head, '--files-stdin', ...tail], { stdio: ['pipe', 'inherit', 'inherit'] })
        const done = exit(child)
        // A command that fails early closes the pipe; its own message is the useful one.
        child.stdin.on('error', () => {})
        const sent = writeFrame(child.stdin, files).then(() => child.stdin.end())
        await Promise.race([sent.catch((e) => { if (e.code !== 'EPIPE' && e.code !== 'ERR_STREAM_DESTROYED') throw e }), done])
        process.exitCode = await done
    } else {
        const dirs = take('--dir')
        const id = head[2] ?? die('station fetch <id> [--dir DIR]')
        if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id)) die('bad job id')
        const dir = path.resolve(dirs.at(-1) ?? `station-${id}`)
        const child = spawn(nightly, ['station', 'fetch', id, '--stream'], { stdio: ['ignore', 'pipe', 'inherit'] })
        const done = exit(child)
        let got
        try {
            got = await readFrame(child.stdout, (f) => {
                // Never write through a link already in the destination.
                let at = dir
                for (const s of safeSegments(f.path)) {
                    at = path.join(at, s)
                    if (lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink()) die(`refusing to write through a link: ${at}`)
                }
                return at
            })
        } catch (e) {
            const code = await done
            if (code) process.exit(code) // the command said why
            throw e
        }
        process.exitCode = await done
        mkdirSync(dir, { recursive: true })
        console.log(`${got.length} file(s) in ${dir}`)
        for (const f of got) console.log(`  ${f.path} (${f.size})`)
    }
} catch (e) {
    die(e.message)
}
