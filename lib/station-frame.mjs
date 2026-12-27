// Files over stdin/stdout for `nightly station run --file` and `station fetch`: the CLI may run on another host and as
// another user, which cannot read the caller's files. Format: one JSON line {"files":[{path,size}]}, then the bytes in order.
import { createReadStream, createWriteStream, mkdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { safeSegments } from './station-store.mjs'

export async function writeFrame(out, files) {
    const list = files.map((f) => ({ path: f.path, size: statSync(f.file).size }))
    const put = async (chunk) => { if (!out.write(chunk)) await once(out, 'drain') }
    await put(`${JSON.stringify({ files: list })}\n`)
    for (let i = 0; i < files.length; i++) {
        let sent = 0
        if (list[i].size) for await (const chunk of createReadStream(files[i].file, { end: list[i].size - 1 })) { sent += chunk.length; await put(chunk) }
        if (sent !== list[i].size) throw new Error(`${files[i].file} changed while being sent`)
    }
}

// Reads a frame and writes file i to target(entry, i). Paths are checked; existing files are never overwritten.
// Returns [{path, size, sha256}].
export async function readFrame(input, target, { fileBytes = Infinity, totalBytes = Infinity, maxFiles = 5000 } = {}) {
    const it = input[Symbol.asyncIterator]()
    let buf = Buffer.alloc(0)
    const more = async () => {
        const { value, done } = await it.next()
        if (done) throw new Error('file stream ended early')
        return value
    }
    let nl
    while ((nl = buf.indexOf(10)) < 0) {
        if (buf.length > 4 * 1024 * 1024) throw new Error('not a file stream')
        buf = Buffer.concat([buf, await more()])
    }
    const { files } = JSON.parse(buf.subarray(0, nl).toString('utf8'))
    buf = buf.subarray(nl + 1)
    if (!Array.isArray(files) || files.length > maxFiles) throw new Error('too many files')
    let total = 0
    const seen = new Set()
    for (const f of files) {
        safeSegments(f.path)
        if (!Number.isSafeInteger(f.size) || f.size < 0 || f.size > fileBytes || (total += f.size) > totalBytes) throw new Error(`too large: ${f.path}`)
        const key = f.path.replace(/\\/g, '/').toLowerCase()
        if (seen.has(key)) throw new Error(`listed twice: ${f.path}`)
        seen.add(key)
    }
    const done = []
    for (let i = 0; i < files.length; i++) {
        const file = target(files[i], i)
        mkdirSync(path.dirname(file), { recursive: true })
        const out = createWriteStream(file, { flags: 'wx' })
        const closed = once(out, 'finish')
        closed.catch(() => {})
        await once(out, 'open')
        const hash = createHash('sha256')
        let left = files[i].size
        while (left > 0) {
            if (!buf.length) buf = await more()
            const chunk = buf.subarray(0, left)
            buf = buf.subarray(chunk.length)
            left -= chunk.length
            hash.update(chunk)
            if (!out.write(chunk)) await once(out, 'drain')
        }
        out.end()
        await closed
        done.push({ path: files[i].path.replace(/\\/g, '/'), size: files[i].size, sha256: hash.digest('hex') })
    }
    return done
}
