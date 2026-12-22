import test from 'node:test'
import assert from 'node:assert/strict'
import { launcher, runGame } from './perf-run.mjs'
import * as PS from './perf-store.mjs'
import { DatabaseSync } from 'node:sqlite'

// 2026-12-10: `nightly perf run` ran on the DB host (remote-cli.sh) with a {"runAs":"gamedev"} route and failed for every game with
// "cd: /home/gamedev/godot/game-X: No such file or directory", because the repos live on the dev box. A route must be able to name the host.
const game = (routing) => ({ slug: 'g', repoPath: '/home/gamedev/godot/game-g', routing })
const db = new DatabaseSync(':memory:')
try { PS.migrate(db) } catch {}

test('runAs alone sudo-es on the local box', () => {
    assert.deepEqual(launcher({ runAs: 'gamedev' }), ['sudo', '-n', '-u', 'gamedev', 'bash', '-c'])
})

test('host + identity ssh to the repo box', () => {
    const l = launcher({ host: 'core@10.50.0.112', identity: '/k', runAs: 'gamedev' })
    assert.equal(l[0], 'ssh')
    assert.ok(l.includes('-i') && l.includes('/k') && l.at(-1) === 'core@10.50.0.112')
})

test('host + runAs runs the cd as that user on that host', () => {
    const r = runGame(db, game({ 'native/server': { host: 'core@10.50.0.112', runAs: 'gamedev' } }), { platform: 'native', role: 'server', dryRun: true })
    assert.match(r.command, /^ssh .* core@10\.50\.0\.112 sudo -n -u 'gamedev' bash -c .*cd .*game-g/)
})

test('the CLI wrappers give perf run/nightly the long timeout, not the 60 s default', async () => {
    const { readFileSync } = await import('node:fs')
    for (const f of ['../bin/nightly', '../scripts/remote-cli.sh']) {
        const s = readFileSync(new URL(f, import.meta.url), 'utf8')
        assert.match(s, /perf\)[\s\S]{0,300}run\|nightly|perf\) case \$sub in run \| nightly\)/, f)
    }
})

test('a perf.sh without the exec bit runs through bash', () => {
    const r = runGame(db, game({ 'native/server': { host: 'h', runAs: 'gamedev' } }), { platform: 'native', role: 'server', dryRun: true })
    assert.match(r.command, /\[ -x .*\$s.* \] \|\| pre=bash/)
})
