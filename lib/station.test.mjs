// Run: node --test lib/station.test.mjs  (needs openssl)
// The Windows station routes over real TLS against a temporary database, and the CLI's file transfer through bin/nightly.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync, existsSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { request } from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as S from './store.mjs'
import * as ST from './station-store.mjs'
import { createStationServer, rateLimiter } from './station-server.mjs'
import { memDb } from './testdb.mjs'

const tmp = mkdtempSync(path.join(os.tmpdir(), 'station-'))
const dbFile = path.join(tmp, 'x.db')
const env = { ...process.env, NIGHTLY_DB: dbFile, NIGHTLY_STATION_DIR: path.join(tmp, 'station'), NIGHTLY_LOCAL: '1', NIGHTLY_NODE: process.execPath, NIGHTLY_STATION_MAX_FILE_MB: '1' }
Object.assign(process.env, { NIGHTLY_STATION_DIR: env.NIGHTLY_STATION_DIR, NIGHTLY_STATION_MAX_FILE_MB: '1' })
const nightly = fileURLToPath(new URL('../bin/nightly', import.meta.url))

let db, server, tls, port
before(async () => {
    memDb().exec(`VACUUM INTO '${dbFile}'`)
    db = S.open(dbFile)
    tls = ST.ensureCert()
    server = createStationServer(db, { ...tls, limit: rateLimiter({ perKey: 4 }) })
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    port = server.address().port
})
after(() => { server.closeAllConnections(); server.close(); rmSync(tmp, { recursive: true, force: true }) })

// Asynchronous on purpose: the server runs in this process.
const cli = (...args) => new Promise((resolve) => {
    execFile(nightly, args, { env, cwd: tmp, encoding: 'utf8' }, (err, stdout, stderr) => resolve({ status: err ? err.code : 0, stdout, stderr })).stdin.end()
})

function http(method, route, { token, body, headers = {} } = {}) {
    const data = body === undefined || Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body))
    return new Promise((resolve, reject) => {
        const req = request({
            host: '127.0.0.1', port, method, path: route.startsWith('/api') || route.startsWith('/login') ? route : `/api/station/v1${route}`, ca: tls.cert, checkServerIdentity: () => undefined, agent: false,
            headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(data ? { 'Content-Length': data.length } : {}), ...headers },
        }, (res) => {
            const chunks = []
            res.on('data', (c) => chunks.push(c))
            res.on('end', () => {
                const raw = Buffer.concat(chunks)
                resolve({ status: res.statusCode, raw, json: String(res.headers['content-type']).startsWith('application/json') ? JSON.parse(raw) : null })
            })
        })
        req.on('error', reject)
        req.end(data)
    })
}

const put = (token, id, rel, data, hash = ST.sha256(data)) =>
    http('PUT', `/jobs/${id}/outputs?path=${encodeURIComponent(rel)}`, { token, body: data, headers: { 'Content-Type': 'application/octet-stream', 'X-Content-SHA256': hash } })
const poll = (token) => http('POST', '/poll', { token, body: { version: '0.1.0', programs: ['godot', 'blender'] } })

async function enrolled(name) {
    const { code } = ST.createCode(db, name)
    return ST.enrol(db, code, '0.1.0').token
}

test('enrol: code from the CLI works once, expires, and only the station routes exist', async () => {
    const r = await cli('station', 'enrol-code', 'pc1', '--json')
    assert.equal(r.status, 0, r.stderr)
    const c = JSON.parse(r.stdout)
    assert.equal(c.certSha256, tls.fingerprint)
    assert.equal(statSync(path.join(env.NIGHTLY_STATION_DIR, 'tls', 'key.pem')).mode & 0o077, 0)

    for (const route of ['/login', '/api/trpc/x', '/api/station/v2/poll', '/api/station/v1']) assert.equal((await http('GET', route)).status, 404, route)
    const ok = await http('POST', '/enrol', { body: { code: c.code.toLowerCase(), version: '0.1.0' } })
    assert.equal(ok.status, 200)
    assert.ok(ok.json.token.length >= 43)
    assert.equal((await http('POST', '/enrol', { body: { code: c.code, version: '0.1.0' } })).status, 403, 'single use')

    const old = ST.createCode(db, 'pc-old', 1, Date.now() - 120_000)
    assert.equal((await http('POST', '/enrol', { body: { code: old.code } })).status, 403, 'expired')
    assert.equal((await http('POST', '/enrol', { body: Buffer.from('nope') })).status, 400)
    assert.equal((await http('POST', '/enrol', { body: { code: 'x' } })).status, 429, 'rate limit')

    const stored = JSON.stringify(db.prepare('SELECT * FROM win_station').all()) + JSON.stringify(db.prepare('SELECT * FROM win_code').all())
    assert.ok(!stored.includes(ok.json.token) && !stored.includes(c.code.replace(/-/g, '')), 'only hashes are stored')
    assert.match((await cli('station', 'enrol-code', 'pc1')).stderr, /already enrolled/)
    assert.equal((await poll('x'.repeat(43))).status, 401)
    assert.equal((await poll(undefined)).status, 401)
})

test('job: claimed once, inputs served, outputs checked, result recorded, fetched by the CLI', async () => {
    const token = await enrolled('pc2')
    const other = await enrolled('pc3')
    assert.deepEqual((await poll(token)).json, { job: null })

    const input = Buffer.from([0, 255, 10, 13, 34, 1])
    writeFileSync(path.join(tmp, 'in file.bin'), input)
    const run = await cli('station', 'run', 'pc2', 'godot', '--file', 'in file.bin=sub/in.bin', '--out', 'out/', '--out', 'log.txt', '--timeout', '60', '--', '--headless', '--file', 'a b', '--', ';x')
    assert.equal(run.status, 0, run.stderr)
    const id = run.stdout.trim()

    const { job } = (await poll(token)).json
    assert.deepEqual(job, {
        id, program: 'godot', args: ['--headless', '--file', 'a b', '--', ';x'],
        inputs: [{ path: 'sub/in.bin', sha256: ST.sha256(input), size: input.length }], outputs: ['out/', 'log.txt'], timeoutSeconds: 60,
    })
    assert.equal((await http('GET', `/jobs/${id}/inputs/0`, { token: other })).status, 404, 'not its job')
    assert.deepEqual((await http('GET', `/jobs/${id}/inputs/0`, { token })).raw, input)
    assert.equal((await http('GET', `/jobs/${id}/inputs/1`, { token })).status, 404)
    assert.deepEqual((await http('POST', `/jobs/${id}/heartbeat`, { token, body: { seconds: 3 } })).json, { cancel: false })

    const data = Buffer.from('result bytes')
    for (const bad of ['../x', 'out/../../x', '/etc/passwd', 'C:\\x', 'out\\..\\x', 'out/con.txt', 'out/a.', 'other.txt', 'outx/a', ''])
        assert.equal((await put(token, id, bad, data)).status, 400, bad)
    assert.equal((await put(token, id, 'out/a.txt', data, ST.sha256('other'))).status, 400, 'checksum')
    assert.equal((await put(token, id, 'out/big.bin', Buffer.alloc(1024 * 1024 + 1))).status, 413, 'size cap')
    assert.equal((await put(other, id, 'out/a.txt', data)).status, 404)
    assert.equal((await put(token, id, 'out/a.txt', data)).status, 200)
    assert.equal((await put(token, id, 'out/a.txt', data)).status, 200, 'retry')
    assert.equal((await put(token, id, 'log.txt', Buffer.alloc(0))).status, 200, 'empty file')
    assert.deepEqual(readdirSync(path.join(ST.jobDir(id), 'incoming')), [])

    const result = { status: 'ok', exitCode: 0, detail: '', outputs: [{ path: 'out/a.txt', size: data.length, sha256: ST.sha256(data) }], stdout: 'hello\u001b[31m', stderr: 'warn' }
    assert.equal((await http('POST', `/jobs/${id}/result`, { token, body: result })).status, 200)
    assert.equal((await http('POST', `/jobs/${id}/result`, { token, body: { ...result, status: 'failed' } })).status, 200, 'repeat')
    assert.equal((await put(token, id, 'out/b.txt', data)).status, 409, 'finished')
    assert.equal(ST.getJob(db, id).status, 'ok')
    assert.deepEqual((await http('POST', `/jobs/${id}/heartbeat`, { token, body: {} })).json, { cancel: true })
    assert.deepEqual((await poll(token)).json, { job: null }, 'never resent')

    assert.match((await cli('station', 'log', id)).stdout, /^hello\?\[31m/)
    assert.equal((await cli('station', 'log', id, '--stderr')).stdout.trim(), 'warn')
    assert.match((await cli('station', 'show', id)).stdout, /received: out\/a\.txt \(12\), log\.txt \(0\)/)

    const got = await cli('station', 'fetch', id, '--dir', 'got')
    assert.equal(got.status, 0, got.stderr)
    assert.deepEqual(readFileSync(path.join(tmp, 'got', 'out', 'a.txt')), data)
    assert.equal(statSync(path.join(tmp, 'got', 'log.txt')).size, 0)
    assert.notEqual((await cli('station', 'fetch', id, '--dir', 'got')).status, 0, 'no overwrite')
    mkdirSync(path.join(tmp, 'linked'))
    mkdirSync(path.join(tmp, 'elsewhere'))
    symlinkSync(path.join(tmp, 'elsewhere'), path.join(tmp, 'linked', 'out'))
    assert.match((await cli('station', 'fetch', id, '--dir', 'linked')).stderr, /through a link/)
    assert.deepEqual(readdirSync(path.join(tmp, 'elsewhere')), [])
})

test('cancel, abandoned jobs, unknown programs and revoke', async () => {
    const token = await enrolled('pc4')
    await poll(token)
    assert.match((await cli('station', 'run', 'pc4', 'cmd')).stderr, /offers no program "cmd"/)
    assert.match((await cli('station', 'run', 'pc4', 'godot', 'loose')).stderr, /after "--"/)
    assert.match((await cli('station', 'run', 'pc4', 'C:\\x.exe')).stderr, /not a path/)

    const queued = (await cli('station', 'run', 'pc4', 'godot')).stdout.trim()
    assert.match((await cli('station', 'cancel', queued)).stdout, /cancelled/)
    assert.equal((await poll(token)).json.job, null)

    const running = (await cli('station', 'run', 'pc4', 'godot')).stdout.trim()
    assert.equal((await poll(token)).json.job.id, running)
    assert.match((await cli('station', 'cancel', running)).stdout, /cancel requested/)
    assert.deepEqual((await http('POST', `/jobs/${running}/heartbeat`, { token, body: { seconds: 1 } })).json, { cancel: true })
    assert.equal((await poll(token)).json.job, null)
    assert.equal(ST.getJob(db, running).status, 'lost')

    const open = (await cli('station', 'run', 'pc4', 'blender')).stdout.trim()
    assert.match((await cli('station', 'revoke', 'pc4')).stdout, /revoked pc4; 1 open job/)
    assert.equal(ST.getJob(db, open).status, 'cancelled')
    assert.equal((await poll(token)).status, 401)
    assert.match((await cli('station', 'run', 'pc4', 'godot')).stderr, /no enrolled station/)
    assert.match((await cli('station', 'list')).stdout, /REVOKED/)

    writeFileSync(path.join(tmp, 'f'), 'x')
    const refused = await cli('station', 'run', 'pc4', 'godot', '--file', 'f')
    assert.equal(refused.status, 1, refused.stdout)
    assert.ok(!existsSync(path.join(env.NIGHTLY_STATION_DIR, 'jobs', 'undefined')))
})
