import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { resolveFile } from './assets-files.mjs'
import { withEvents } from './assets-events.mjs'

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
        writeFileSync(at('snap.json'), JSON.stringify({ game: { events: { fallback: { stockIdx: { dir: at('pack/audio'), files: ['other.ogg'] } } } } }))
        execFileSync('bash', [script, at('cfg.json'), at('snap.json')], { env: { ...process.env, NIGHTLY_REMOTE_FILE: at('none'), NIGHTLY_SOUNDS_DEST: at('audit/sounds') }, stdio: 'pipe' })
        assert.ok(existsSync(at('audit/sounds/game/event-stock/other.ogg')))
        const games = [{ game: 'game', table: {}, defs: new Map(), file: 'a.gd', fallback: { event: 'fire', file: 'a.gd', classMap: new Map([['ak', 'other']]), stockIdx: { dir: '/not/here', files: new Set(['other.ogg']), map: new Map() } } }]
        const old = process.env.NIGHTLY_ASSETS_DIR, play = (dirName) => {
            process.env.NIGHTLY_ASSETS_DIR = at(dirName)
            const rec = { pack: 'game', weapon_id: 'ak', sounds: [] }, files = { sounds: [] }
            withEvents(rec, files, games)
            return [rec.sounds[0].playable, resolveFile({ _files: files }, 'snd', 0)?.file]
        }
        try {
            assert.deepEqual(play('audit'), [true, at('audit/sounds/game/event-stock/other.ogg')])
            assert.deepEqual(play('empty'), [undefined, undefined])
        } finally { if (old === undefined) delete process.env.NIGHTLY_ASSETS_DIR; else process.env.NIGHTLY_ASSETS_DIR = old }
        assert.throws(() => run('../cfg.json'))
        assert.throws(() => run('audio/gone.ogg'))
    } finally { rmSync(dir, { recursive: true, force: true }) }
})
