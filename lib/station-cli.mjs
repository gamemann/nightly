// `nightly station ...`: enrol Windows stations, queue jobs and read their results (docs/station.md).
import { mkdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import * as ST from './station-store.mjs'
import { readFrame, writeFrame } from './station-frame.mjs'

export const STATION_BOOL = ['filesStdin', 'stream', 'stderr']
export const STATION_HELP = `  station enrol-code <name> [--ttl MIN]                  one-time code (default 10 min) plus the certificate fingerprint for a Windows station
  station list | revoke <name>                           stations and the programs each offers; revoke kills its token and open jobs
  station run <station> <program> [--file LOCAL[=NAME]].. [--out FILE|DIR/].. [--timeout SEC] [-- args..]   queue a job (a program name and arguments, never a shell)
  station jobs [--station N] [--limit N] | show <id> | log <id> [--stderr] | cancel <id>
  station fetch <id> [--dir DIR]                         download a job's output files (default ./station-<id>)
      docs/station.md`

// What a station sends is untrusted: keep control characters (terminal escapes) out of the text output.
// eslint-disable-next-line no-control-regex
const clean = (s) => String(s ?? '').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '?')

const jobLine = (j) => clean(`${j.id}  ${j.station.padEnd(12)} ${j.program.padEnd(12)} ${j.status}${j.cancel_requested && j.status === 'running' ? ' (cancelling)' : ''}` +
    `${j.exit_code === null ? '' : ` exit ${j.exit_code}`}  ${j.created_at.slice(0, 19)}`)

const publicUrl = () => process.env.NIGHTLY_STATION_URL || `https://<nightly-lan-address>:${process.env.NIGHTLY_STATION_PORT || 4443}`

export async function runStationCommand({ db, pos, opt, multi, rest, out, die }) {
    ST.ensure(db)
    const sub = pos.shift() ?? 'list'
    const need = (what) => pos.shift() ?? die(`station ${sub} ${what}`)
    try {
        if (sub === 'enrol-code') {
            const { fingerprint } = ST.ensureCert()
            const c = ST.createCode(db, need('<name>'), Number(opt.ttl ?? 10))
            const url = publicUrl()
            const command = `.\\Enroll-Station.ps1 -Server ${url} -Code ${c.code} -CertSha256 ${fingerprint} -TokenFile <token file>`
            return out({ ...c, url, certSha256: fingerprint, command }, () => `station ${c.name}: code ${c.code} (single use, expires ${c.expiresAt})\ncertificate SHA-256 ${fingerprint}\non the PC:\n  ${command}`)
        }
        if (sub === 'list') {
            const rows = ST.listStations(db)
            return out(rows, () => rows.map((s) => clean(`${s.name.padEnd(16)} ${s.revoked_at ? 'REVOKED' : `seen ${s.last_seen_at?.slice(0, 19) ?? 'never'}`}  v${s.version}  programs: ${s.programs.join(', ') || '-'}`)).join('\n') || '(no stations)')
        }
        if (sub === 'revoke') {
            const r = ST.revoke(db, need('<name>'))
            return out(r, () => (r.revoked ? `revoked ${r.name}; ${r.jobs} open job(s) cancelled` : `pending code for ${r.name} removed`))
        }
        if (sub === 'run') {
            const station = need('<station> <program>')
            const program = need('<station> <program>')
            // Program arguments only after "--", so a mistyped flag never silently becomes one.
            if (pos.length !== rest.length) die('station run: put the program arguments after "--"')
            ST.getStation(db, station)
            const id = ST.newJobId()
            const dir = ST.jobDir(id)
            let queued = false
            try {
                let inputs = []
                if (opt.filesStdin) {
                    mkdirSync(path.join(dir, 'inputs'), { recursive: true })
                    const max = ST.limits()
                    inputs = await readFrame(process.stdin, (_f, i) => path.join(dir, 'inputs', String(i)), { fileBytes: max.fileBytes, totalBytes: max.jobBytes, maxFiles: max.files })
                }
                ST.addJob(db, {
                    id, station, program, args: rest, inputs,
                    outputs: [].concat(multi.out ?? []).map((o) => o.replace(/\\/g, '/')),
                    timeoutSeconds: opt.timeout === undefined ? null : Number(opt.timeout),
                })
                queued = true
            } finally { if (!queued) rmSync(dir, { recursive: true, force: true }) }
            return out({ id, station, program, status: 'queued' }, () => id)
        }
        if (sub === 'jobs') {
            const rows = ST.listJobs(db, { station: opt.station, limit: Number(opt.limit ?? 20) })
            return out(rows, () => rows.map(jobLine).join('\n') || '(no jobs)')
        }
        if (sub === 'show') {
            const j = ST.getJob(db, need('<id>'))
            return out(j, () => [
                jobLine(j),
                `args: ${clean(JSON.stringify(j.args))}`,
                `inputs: ${clean(j.inputs.map((i) => `${i.path} (${i.size})`).join(', ') || '-')}`,
                `declared outputs: ${clean(j.outputs.join(', ') || '-')}`,
                `received: ${clean(j.results.map((r) => `${r.path} (${r.size})`).join(', ') || '-')}`,
                `claimed: ${j.claimed_at ?? '-'}  heartbeat: ${j.heartbeat_at ?? '-'}  finished: ${j.finished_at ?? '-'}`,
                `detail: ${clean(j.detail) || '-'}`,
            ].join('\n'))
        }
        if (sub === 'log') {
            const j = ST.getJob(db, need('<id> [--stderr]'))
            return out({ id: j.id, status: j.status, stdout: j.stdout, stderr: j.stderr }, () => clean(opt.stderr ? j.stderr : j.stdout))
        }
        if (sub === 'cancel') {
            const r = ST.cancel(db, need('<id>'))
            return out(r, () => `${r.id}: ${r.status}`)
        }
        if (sub === 'fetch') {
            const j = ST.getJob(db, need('<id>'))
            if (!opt.stream) die('station fetch writes a file stream: run it through bin/nightly, which unpacks it')
            const root = path.join(ST.jobDir(j.id), 'outputs')
            return await writeFrame(process.stdout, j.results.map((r) => ({ path: r.path, file: path.join(root, ...ST.safeSegments(r.path)) })))
        }
        die(`unknown: station ${sub} (see: nightly help)`)
    } catch (e) {
        die(e.message)
    }
}
