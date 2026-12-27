// Windows stations: a PC that dials in over TLS, takes queued jobs and sends results back. The opposite direction of the
// inbound station daemon (Node table), so it has its own tables. Like the ops tables they live outside schema.prisma and are
// created on demand (additive only): the listener (bin/station-listener.mjs) and the CLI are the only readers and writers.
// Everything that arrives from a station is untrusted. Protocol: docs/station.md.
import { createHash, randomBytes, X509Certificate } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import path from 'node:path'
import { ROOT, now, tx } from './store.mjs'

export const stationDir = () => process.env.NIGHTLY_STATION_DIR || path.join(ROOT, 'data', 'station')
export const jobDir = (id) => path.join(stationDir(), 'jobs', id)

const mb = (name, def) => (Number(process.env[name]) > 0 ? Number(process.env[name]) : def) * 1024 * 1024
export const limits = () => ({
    fileBytes: mb('NIGHTLY_STATION_MAX_FILE_MB', 2048),
    jobBytes: mb('NIGHTLY_STATION_MAX_JOB_MB', 8192),
    files: Number(process.env.NIGHTLY_STATION_MAX_FILES) || 5000,
    logBytes: 32 * 1024,
})

export function ensure(db) {
    db.exec(`
CREATE TABLE IF NOT EXISTS win_station (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, version TEXT NOT NULL DEFAULT '',
  programs TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL, last_seen_at TEXT, revoked_at TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS win_station_name ON win_station (name) WHERE revoked_at IS NULL;
CREATE TABLE IF NOT EXISTS win_code (code_hash TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT);
CREATE TABLE IF NOT EXISTS win_job (id TEXT PRIMARY KEY, station_id INTEGER NOT NULL, program TEXT NOT NULL, args TEXT NOT NULL DEFAULT '[]', inputs TEXT NOT NULL DEFAULT '[]',
  outputs TEXT NOT NULL DEFAULT '[]', timeout_seconds INTEGER, status TEXT NOT NULL DEFAULT 'queued', cancel_requested INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
  claimed_at TEXT, heartbeat_at TEXT, finished_at TEXT, seconds INTEGER, exit_code INTEGER, detail TEXT NOT NULL DEFAULT '', stdout TEXT NOT NULL DEFAULT '',
  stderr TEXT NOT NULL DEFAULT '', results TEXT NOT NULL DEFAULT '[]');
CREATE INDEX IF NOT EXISTS win_job_queue ON win_job (station_id, status, created_at);
`)
}

export class StationError extends Error {
    constructor(status, message) { super(message); this.status = status }
}
const fail = (status, message) => { throw new StationError(status, message) }

export const sha256 = (data) => createHash('sha256').update(data).digest('hex')

// The same rules the PC agent applies (Get-SafeSegments): a plain relative path that means the same file on Windows.
export function safeSegments(relative) {
    if (typeof relative !== 'string' || relative.length === 0 || relative.length > 200) fail(400, 'path: empty, too long or not a string')
    const parts = relative.split(/[\\/]/)
    if (parts.length > 12) fail(400, 'path: too deep')
    for (const s of parts) {
        if (s === '' || s === '.' || s === '..') fail(400, 'path: not a plain relative path')
        // eslint-disable-next-line no-control-regex
        if (/[<>:"|?*\x00-\x1f]/.test(s)) fail(400, 'path: forbidden character')
        if (/[. ]$/.test(s)) fail(400, 'path: trailing dot or space')
        if (/^(con|prn|aux|nul|com[0-9]|lpt[0-9]|conin\$|conout\$)\s*(\.|$)/i.test(s)) fail(400, 'path: reserved device name')
    }
    return parts
}

// Is an uploaded path one of the job's declared outputs (a file, or a folder written "dir/")?
export function declared(outputs, relative) {
    const p = safeSegments(relative).join('/').toLowerCase()
    return outputs.some((o) => {
        const want = o.replace(/\\/g, '/').toLowerCase()
        return want.endsWith('/') ? p.startsWith(want) : p === want
    })
}

/* --- certificate ------------------------------------------------------------ */

// Self-signed, made once. The PC pins its SHA-256, so it needs no name or CA. openssl is in the Docker image.
export function ensureCert(dir = stationDir()) {
    const tls = path.join(dir, 'tls')
    const cert = path.join(tls, 'cert.pem')
    const key = path.join(tls, 'key.pem')
    if (!existsSync(cert) || !existsSync(key)) {
        mkdirSync(tls, { recursive: true, mode: 0o700 })
        const tmp = `.${process.pid}.${randomBytes(4).toString('hex')}`
        const old = process.umask(0o077)
        try {
            const r = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:3072', '-sha256', '-nodes', '-days', '3650', '-subj', '/CN=nightly-station',
                '-keyout', key + tmp, '-out', cert + tmp], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 60_000 })
            if (r.status !== 0) throw new Error(`openssl failed: ${r.error?.message ?? String(r.stderr).slice(-500)}`)
            renameSync(key + tmp, key)
            renameSync(cert + tmp, cert)
        } finally {
            process.umask(old)
            rmSync(key + tmp, { force: true })
            rmSync(cert + tmp, { force: true })
        }
    }
    const pem = readFileSync(cert)
    return { cert: pem, key: readFileSync(key), fingerprint: new X509Certificate(pem).fingerprint256.replace(/:/g, '') }
}

/* --- enrolment and stations -------------------------------------------------- */

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const normaliseCode = (code) => String(code).toUpperCase().replace(/[^0-9A-Z]/g, '')

export function createCode(db, name, ttlMinutes = 10, at = Date.now()) {
    if (!NAME.test(name ?? '')) fail(400, `bad station name (letters, digits, . _ -, up to 40): ${name}`)
    if (!(ttlMinutes >= 1 && ttlMinutes <= 1440)) fail(400, '--ttl is 1..1440 minutes')
    if (db.prepare('SELECT 1 FROM win_station WHERE name = ? AND revoked_at IS NULL').get(name)) fail(409, `station "${name}" is already enrolled; revoke it first`)
    const raw = [...randomBytes(16)].map((b) => ALPHABET[b % 32]).join('')
    const code = raw.match(/.{4}/g).join('-')
    const expiresAt = new Date(at + ttlMinutes * 60_000).toISOString()
    tx(db, () => {
        // One live code per name, and old ones are dropped.
        db.prepare('DELETE FROM win_code WHERE name = ? OR expires_at < ?').run(name, new Date(at).toISOString())
        db.prepare('INSERT INTO win_code (code_hash, name, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(raw), name, new Date(at).toISOString(), expiresAt)
    })
    return { name, code, expiresAt }
}

export function enrol(db, code, version) {
    const hash = sha256(normaliseCode(code))
    const token = randomBytes(32).toString('base64url')
    return tx(db, () => {
        const at = now()
        const row = db.prepare('SELECT name FROM win_code WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?').get(hash, at)
        if (!row) fail(403, 'bad, used or expired code')
        if (db.prepare('SELECT 1 FROM win_station WHERE name = ? AND revoked_at IS NULL').get(row.name)) fail(403, 'bad, used or expired code')
        db.prepare('UPDATE win_code SET used_at = ? WHERE code_hash = ?').run(at, hash)
        db.prepare('INSERT INTO win_station (name, token_hash, version, created_at) VALUES (?, ?, ?, ?)').run(row.name, sha256(token), String(version ?? '').slice(0, 40), at)
        return { token, name: row.name }
    })
}

export const stationByToken = (db, token) =>
    db.prepare('SELECT * FROM win_station WHERE token_hash = ? AND revoked_at IS NULL').get(sha256(token))

export function getStation(db, name) {
    return db.prepare('SELECT * FROM win_station WHERE name = ? AND revoked_at IS NULL').get(name) ?? fail(404, `no enrolled station "${name}" (nightly station list)`)
}

export const listStations = (db) =>
    db.prepare('SELECT id, name, version, programs, created_at, last_seen_at, revoked_at FROM win_station ORDER BY revoked_at IS NOT NULL, name, id').all()
        .map((s) => ({ ...s, programs: JSON.parse(s.programs) }))

export function revoke(db, name) {
    return tx(db, () => {
        const codes = db.prepare('DELETE FROM win_code WHERE name = ?').run(name).changes
        const s = db.prepare('SELECT id FROM win_station WHERE name = ? AND revoked_at IS NULL').get(name)
        if (!s) {
            if (codes) return { name, revoked: false, codes: Number(codes), jobs: 0 }
            fail(404, `no enrolled station or pending code "${name}"`)
        }
        const at = now()
        db.prepare('UPDATE win_station SET revoked_at = ? WHERE id = ?').run(at, s.id)
        const jobs = db.prepare("UPDATE win_job SET status = 'cancelled', finished_at = ?, detail = 'station revoked' WHERE station_id = ? AND status IN ('queued', 'running')").run(at, s.id).changes
        return { name, revoked: true, codes: Number(codes), jobs: Number(jobs) }
    })
}

/* --- jobs ------------------------------------------------------------------- */

export const newJobId = () => `j${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${randomBytes(6).toString('hex')}`

// inputs: [{path, size, sha256}] whose bytes are already at jobDir(id)/inputs/<index>.
export function addJob(db, { id = newJobId(), station, program, args = [], inputs = [], outputs = [], timeoutSeconds = null }) {
    const s = getStation(db, station)
    if (typeof program !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(program)) fail(400, 'program must be a name from the station allowlist, not a path')
    const known = JSON.parse(s.programs)
    if (known.length && !known.includes(program)) fail(400, `station "${station}" offers no program "${program}" (it offers: ${known.join(', ')})`)
    if (!Array.isArray(args) || args.some((a) => typeof a !== 'string' || a.includes('\0'))) fail(400, 'args must be strings')
    if (args.reduce((n, a) => n + a.length, 0) > 16000) fail(400, 'arguments too long (16000 characters)')
    if (timeoutSeconds != null && !(Number.isInteger(timeoutSeconds) && timeoutSeconds >= 1 && timeoutSeconds <= 604800)) fail(400, '--timeout is 1..604800 seconds')
    for (const i of inputs) safeSegments(i.path)
    for (const o of outputs) safeSegments(o.replace(/[\\/]$/, ''))
    db.prepare('INSERT INTO win_job (id, station_id, program, args, inputs, outputs, timeout_seconds, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, s.id, program, JSON.stringify(args), JSON.stringify(inputs), JSON.stringify(outputs), timeoutSeconds, now())
    return id
}

// Hands each job out once. A station runs one job at a time and only polls when idle, so a job it still holds was
// abandoned (agent or PC restarted): it is marked lost, never sent again.
export function claim(db, station, { version, programs }) {
    const list = Array.isArray(programs) ? programs.filter((p) => typeof p === 'string').slice(0, 200).map((p) => p.slice(0, 64)) : []
    return tx(db, () => {
        const at = now()
        db.prepare('UPDATE win_station SET last_seen_at = ?, version = ?, programs = ? WHERE id = ?').run(at, String(version ?? '').slice(0, 40), JSON.stringify(list), station.id)
        db.prepare("UPDATE win_job SET status = 'lost', finished_at = ?, detail = 'the station polled again without sending a result' WHERE station_id = ? AND status = 'running'").run(at, station.id)
        const j = db.prepare("SELECT * FROM win_job WHERE station_id = ? AND status = 'queued' ORDER BY created_at, rowid LIMIT 1").get(station.id)
        if (!j) return null
        db.prepare("UPDATE win_job SET status = 'running', claimed_at = ? WHERE id = ?").run(at, j.id)
        const job = { id: j.id, program: j.program, args: JSON.parse(j.args) }
        const inputs = JSON.parse(j.inputs)
        const outputs = JSON.parse(j.outputs)
        // The station refuses unknown or empty-typed fields: send only what is set.
        if (inputs.length) job.inputs = inputs.map(({ path: p, sha256: h, size }) => ({ path: p, sha256: h, size }))
        if (outputs.length) job.outputs = outputs
        if (j.timeout_seconds) job.timeoutSeconds = j.timeout_seconds
        return job
    })
}

export function getJob(db, id) {
    const j = db.prepare('SELECT j.*, s.name AS station FROM win_job j JOIN win_station s ON s.id = j.station_id WHERE j.id = ?').get(id)
    if (!j) fail(404, `no job ${id}`)
    return { ...j, args: JSON.parse(j.args), inputs: JSON.parse(j.inputs), outputs: JSON.parse(j.outputs), results: JSON.parse(j.results) }
}

// A job as its own station sees it: someone else's job does not exist.
export function ownJob(db, station, id) {
    const j = getJob(db, id)
    if (j.station_id !== station.id) fail(404, `no job ${id}`)
    return j
}

export function listJobs(db, { station, limit = 20 } = {}) {
    const where = station ? 'WHERE s.name = ?' : ''
    return db.prepare(`SELECT j.id, s.name AS station, j.program, j.status, j.cancel_requested, j.created_at, j.claimed_at, j.finished_at, j.exit_code, j.detail FROM win_job j
        JOIN win_station s ON s.id = j.station_id ${where} ORDER BY j.created_at DESC, j.rowid DESC LIMIT ?`).all(...(station ? [station] : []), limit)
}

export function heartbeat(db, station, id, seconds) {
    const j = ownJob(db, station, id)
    if (j.status !== 'running') return { cancel: true }
    db.prepare('UPDATE win_job SET heartbeat_at = ?, seconds = ? WHERE id = ?').run(now(), Number.isFinite(seconds) ? Math.round(seconds) : null, id)
    db.prepare('UPDATE win_station SET last_seen_at = ? WHERE id = ?').run(now(), station.id)
    return { cancel: !!j.cancel_requested }
}

export function cancel(db, id) {
    return tx(db, () => {
        const j = getJob(db, id)
        if (j.status === 'queued') {
            db.prepare("UPDATE win_job SET status = 'cancelled', finished_at = ?, detail = 'cancelled before it was claimed' WHERE id = ?").run(now(), id)
            return { id, status: 'cancelled' }
        }
        if (j.status !== 'running') fail(409, `job ${id} already finished (${j.status})`)
        db.prepare('UPDATE win_job SET cancel_requested = 1 WHERE id = ?').run(id)
        return { id, status: 'cancel requested' }
    })
}

// Records an uploaded file (already verified and moved into place by the listener).
export function addResult(db, id, file) {
    tx(db, () => {
        const j = getJob(db, id)
        const results = j.results.filter((r) => r.path.toLowerCase() !== file.path.toLowerCase()).concat(file)
        db.prepare('UPDATE win_job SET results = ? WHERE id = ?').run(JSON.stringify(results), id)
    })
}

export const RESULT_STATUSES = ['ok', 'failed', 'timeout', 'cancelled', 'blocked-child', 'refused', 'error']

const tail = (s) => {
    const b = Buffer.from(typeof s === 'string' ? s : '', 'utf8')
    return b.length > limits().logBytes ? b.subarray(b.length - limits().logBytes).toString('utf8') : b.toString('utf8')
}

export function finish(db, station, id, body) {
    return tx(db, () => {
        const j = ownJob(db, station, id)
        if (j.status !== 'running') return { ok: true } // a retried or late result changes nothing
        if (!RESULT_STATUSES.includes(body?.status)) fail(400, 'bad status')
        let detail = String(body.detail ?? '').slice(0, 2000)
        // Only files the server itself received and checked count; say so if the station claims others.
        const missing = (Array.isArray(body.outputs) ? body.outputs : []).filter((o) => !j.results.some((r) => r.path === o?.path && r.sha256 === o?.sha256 && r.size === o?.size))
        if (missing.length) detail += ` [server: ${missing.length} reported output(s) were not received]`
        db.prepare('UPDATE win_job SET status = ?, exit_code = ?, detail = ?, stdout = ?, stderr = ?, finished_at = ? WHERE id = ?')
            .run(body.status, Number.isSafeInteger(body.exitCode) ? body.exitCode : null, detail, tail(body.stdout), tail(body.stderr), now(), id)
        return { ok: true }
    })
}
