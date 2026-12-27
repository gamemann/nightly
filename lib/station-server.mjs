// The HTTPS listener for Windows stations. It serves /api/station/v1 and nothing else, so opening its port to the LAN
// does not expose the panel. TLS only; no plain HTTP mode.
import { createServer } from 'node:https'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import * as ST from './station-store.mjs'

const PREFIX = '/api/station/v1'
const fail = (status, message) => { throw new ST.StationError(status, message) }

function send(res, status, body) {
    const text = JSON.stringify(body)
    const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text), 'Cache-Control': 'no-store' }
    // An error may leave the request body unread: close instead of parsing it as the next request.
    if (status >= 400) headers.Connection = 'close'
    res.writeHead(status, headers)
    res.end(text)
}

async function readJson(req, max) {
    const chunks = []
    let size = 0
    const timer = setTimeout(() => req.destroy(), 20_000)
    try {
        for await (const chunk of req) {
            size += chunk.length
            if (size > max) fail(413, 'body too large')
            chunks.push(chunk)
        }
    } finally { clearTimeout(timer) }
    try {
        const doc = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (doc && typeof doc === 'object') return doc
    } catch { /* below */ }
    return fail(400, 'not a JSON object')
}

// Enrol is the only route without a token: a few tries per address and in total per minute.
export function rateLimiter({ perKey = 5, total = 30, windowMs = 60_000 } = {}) {
    const hits = new Map()
    let all = []
    return (key, at = Date.now()) => {
        all = all.filter((t) => at - t < windowMs)
        const mine = (hits.get(key) ?? []).filter((t) => at - t < windowMs)
        if (mine.length >= perKey || all.length >= total) return false
        mine.push(at)
        all.push(at)
        hits.set(key, mine)
        if (hits.size > 1000) hits.clear()
        return true
    }
}

async function receiveOutput(db, req, job, url) {
    if (job.status !== 'running') fail(409, 'the job is not running')
    const relative = url.searchParams.get('path') ?? ''
    const segments = ST.safeSegments(relative)
    const name = segments.join('/')
    if (!ST.declared(job.outputs, name)) fail(400, 'not a declared output of this job')
    const wanted = String(req.headers['x-content-sha256'] ?? '').toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(wanted)) fail(400, 'X-Content-SHA256 is required')

    const max = ST.limits()
    const others = job.results.filter((r) => r.path.toLowerCase() !== name.toLowerCase())
    if (others.length >= max.files) fail(413, 'too many output files')
    const room = Math.min(max.fileBytes, max.jobBytes - others.reduce((n, r) => n + r.size, 0))
    if (Number(req.headers['content-length']) > room) fail(413, 'output too large')

    const root = ST.jobDir(job.id)
    const incoming = path.join(root, 'incoming')
    mkdirSync(incoming, { recursive: true })
    const temp = path.join(incoming, randomBytes(8).toString('hex'))
    const target = path.join(root, 'outputs', ...segments)
    const hash = createHash('sha256')
    let size = 0
    const meter = new Transform({
        transform(chunk, _enc, done) {
            size += chunk.length
            if (size > room) return done(new ST.StationError(413, 'output too large'))
            hash.update(chunk)
            done(null, chunk)
        },
    })
    try {
        await pipeline(req, meter, createWriteStream(temp, { flags: 'wx' }))
        if (hash.digest('hex') !== wanted) fail(400, 'checksum mismatch')
        try {
            mkdirSync(path.dirname(target), { recursive: true })
            renameSync(temp, target)
        } catch { fail(400, 'output path clashes with another file or folder') }
    } finally { rmSync(temp, { force: true }) }
    ST.addResult(db, job.id, { path: name, size, sha256: wanted })
}

export function createStationServer(db, { cert, key, log = () => {}, limit = rateLimiter() }) {
    ST.ensure(db)

    async function route(req, res, ctx) {
        const url = new URL(req.url, 'https://station.invalid')
        if (!url.pathname.startsWith(`${PREFIX}/`)) fail(404, 'not found')
        const route = url.pathname.slice(PREFIX.length)

        if (route === '/enrol' && req.method === 'POST') {
            if (!limit(req.socket.remoteAddress ?? '')) fail(429, 'too many attempts')
            const body = await readJson(req, 4096)
            const { token, name } = ST.enrol(db, body.code ?? '', body.version)
            ctx.station = name
            return send(res, 200, { token })
        }

        const bearer = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(req.headers.authorization ?? '')
        const station = bearer && ST.stationByToken(db, bearer[1])
        if (!station) fail(401, 'unknown or revoked token')
        ctx.station = station.name

        if (route === '/poll' && req.method === 'POST') return send(res, 200, { job: ST.claim(db, station, await readJson(req, 64 * 1024)) })

        const m = /^\/jobs\/([A-Za-z0-9][A-Za-z0-9_-]{0,63})\/(heartbeat|result|outputs|inputs\/(\d{1,5}))$/.exec(route)
        if (!m) fail(404, 'not found')
        const [, id, what, index] = m

        if (what === 'heartbeat' && req.method === 'POST') {
            const body = await readJson(req, 4096)
            return send(res, 200, ST.heartbeat(db, station, id, body.seconds))
        }
        if (what === 'result' && req.method === 'POST') return send(res, 200, ST.finish(db, station, id, await readJson(req, 1024 * 1024)))
        if (what === 'outputs' && req.method === 'PUT') {
            await receiveOutput(db, req, ST.ownJob(db, station, id), url)
            return send(res, 200, { ok: true })
        }
        if (index !== undefined && req.method === 'GET') {
            const job = ST.ownJob(db, station, id)
            if (job.status !== 'running' || !job.inputs[Number(index)]) fail(404, 'no such input')
            const file = path.join(ST.jobDir(job.id), 'inputs', String(Number(index)))
            res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': statSync(file).size, 'Cache-Control': 'no-store' })
            return pipeline(createReadStream(file), res)
        }
        return fail(404, 'not found')
    }

    const server = createServer({ cert, key, minVersion: 'TLSv1.2' }, (req, res) => {
        const ctx = { station: '-' }
        res.on('finish', () => log(`${req.socket.remoteAddress} ${ctx.station} ${req.method} ${req.url.split('?')[0].slice(0, 120).replace(/[^\x20-\x7e]/g, '?')} ${res.statusCode}`))
        route(req, res, ctx).catch((e) => {
            if (res.headersSent) return res.destroy()
            if (!(e instanceof ST.StationError)) log(`error: ${e.message}`)
            send(res, e instanceof ST.StationError ? e.status : 500, { error: e instanceof ST.StationError ? e.message : 'server error' })
        })
    })
    server.headersTimeout = 20_000
    server.requestTimeout = 31 * 60_000 // the station gives an upload 30 minutes
    server.maxConnections = 64
    return server
}
