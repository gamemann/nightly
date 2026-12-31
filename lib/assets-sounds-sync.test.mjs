import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

const script = path.resolve(import.meta.dirname, '../scripts/assets-sounds-sync.sh')
const noRsync = spawnSync('rsync', ['--version']).status !== 0 && 'rsync is not installed'

test('sound sync keeps each path relative to its source root and refuses to leave it', { skip: noRsync }, () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sounds-')), at = (...p) => path.join(dir, ...p)
    try {
        mkdirSync(at('pack/audio/my gun'), { recursive: true })
        writeFileSync(at('pack/audio/my gun/body_0.ogg'), 'one')
        writeFileSync(at('pack/audio/other.ogg'), 'not listed')
        writeFileSync(at('cfg.json'), JSON.stringify({ sources: [{ name: 'pack', root: at('pack') }] }))
        const run = (rel) => {
            writeFileSync(at('snap.json'), JSON.stringify({ pack: { sounds: { my_gun: [{ rel }] } }, silent: {} }))
            return execFileSync('bash', [script, at('cfg.json'), at('snap.json')], { env: { ...process.env, NIGHTLY_REMOTE_FILE: at('none'), NIGHTLY_SOUNDS_DEST: at('out') }, stdio: 'pipe' })
        }
        run('audio/my gun/body_0.ogg')
        assert.equal(readFileSync(at('out/pack/audio/my gun/body_0.ogg'), 'utf8'), 'one')
        assert.ok(!existsSync(at('out/pack/audio/other.ogg')))
        assert.throws(() => run('../cfg.json'))
        assert.throws(() => run('audio/gone.ogg'))
    } finally { rmSync(dir, { recursive: true, force: true }) }
})
