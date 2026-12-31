import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseRunResult } from './run-result.mjs'

test('each CLI\'s output becomes text, status and columns', () => {
    const claude = parseRunResult('claude', JSON.stringify({ result: 'done', subtype: 'success', num_turns: 4, duration_ms: 125000, total_cost_usd: 1.5 }))
    assert.deepEqual([claude.text, claude.failed, claude.meta], ['done', false, { turns: 4, minutes: 2, costUsd: 1.5 }])
    const qwen = parseRunResult('qwen', JSON.stringify([{ type: 'system' }, { type: 'result', is_error: true, subtype: 'error_max_turns', result: 'stopped', num_turns: 9 }]))
    assert.deepEqual([qwen.text, qwen.failed, qwen.stop, qwen.meta.turns], ['stopped', true, 'error_max_turns', 9])
    assert.equal(parseRunResult('gemini', '{"response":"hi","stats":{}}').text, 'hi')
    assert.equal(parseRunResult('gemini', '{"error":{"message":"quota"}}').failed, true)
    const events = [{ type: 'thread.started' }, { type: 'item.completed', item: { type: 'agent_message', text: 'all good' } }, { type: 'turn.completed' }]
    const codex = parseRunResult('codex', events.map((e) => JSON.stringify(e)).join('\n'))
    assert.deepEqual([codex.text, codex.failed], ['all good', false])
    assert.equal(parseRunResult('codex', '{"type":"turn.failed","error":{"message":"rate limit"}}').failed, true)
    assert.match(parseRunResult('claude', 'garbage').text, /no JSON result/)
})

// scripts/run.sh end to end with stub CLIs: the flags each one is started with, and the exit status.
const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
function runner(env) {
    const root = mkdtempSync(path.join(os.tmpdir(), 'run-sh-'))
    const write = (rel, body) => { writeFileSync(path.join(root, rel), `#!/usr/bin/env bash\n${body}\n`); chmodSync(path.join(root, rel), 0o755) }
    mkdirSync(path.join(root, 'bin')); mkdirSync(path.join(root, 'ws'))
    for (const d of ['lib', 'scripts']) symlinkSync(path.join(REPO, d), path.join(root, d))
    write('bin/nightly', '[ "$1 $2" = "prompt show" ] && echo "DO THE WORK"; exit 0')
    // The stub records its arguments and stdin, then prints $STUB_OUT.
    write('stub', 'printf "%s\\n" "$@" > "$STUB_LOG"; cat >> "$STUB_LOG"; printf "%s" "$STUB_OUT"')
    const r = spawnSync('bash', [path.join(REPO, 'scripts', 'run.sh')], {
        encoding: 'utf8',
        env: {
            PATH: process.env.PATH, HOME: root, TMPDIR: root, NIGHTLY_RUN_ID: '1', NIGHTLY_ROOT: root, NIGHTLY_WORKSPACE: path.join(root, 'ws'),
            NIGHTLY_REQUIRED_TOOLS: 'bash', NIGHTLY_USAGE_SCRIPT: 'off', STUB_LOG: path.join(root, 'args'),
            ...Object.fromEntries(['CLAUDE', 'CODEX', 'GEMINI', 'QWEN', 'OPENCODE'].map((c) => [`NIGHTLY_${c}_BIN`, path.join(root, 'stub')])),
            ...env,
        },
    })
    let args = ''
    try { args = readFileSync(path.join(root, 'args'), 'utf8') } catch { /* the stub never ran */ }
    rmSync(root, { recursive: true, force: true })
    return { status: r.status, out: r.stdout + r.stderr, args: args.split('\n') }
}

test('run.sh starts each provider with its own flags and the schedule\'s model', () => {
    const cases = [
        ['claude-code', '{"result":"ok"}', ['-p', '--dangerously-skip-permissions', '--max-turns']],
        ['openai', '{"type":"item.completed","item":{"type":"agent_message","text":"ok"}}\n{"type":"turn.completed"}', ['exec', '--json', '--dangerously-bypass-approvals-and-sandbox', '-']],
        ['gemini', '{"response":"ok"}', ['-p', '--approval-mode=yolo', 'json']],
        ['qwen', '[{"type":"result","result":"ok"}]', ['-p', '--yolo', '--max-session-turns']],
        ['opencode', 'ok', ['run', '--standalone', '--auto']],
    ]
    for (const [provider, stubOut, flags] of cases) {
        const r = runner({ NIGHTLY_PROVIDER: provider, NIGHTLY_MODEL: 'some-model', STUB_OUT: stubOut })
        assert.equal(r.status, 0, `${provider}: ${r.out}`)
        for (const f of [...flags, '--model', 'some-model']) assert.ok(r.args.includes(f), `${provider} lacks ${f}: ${r.args.join(' ')}`)
        assert.ok(r.args.some((a) => a.includes('DO THE WORK')), `${provider} got no prompt`)
        assert.match(r.out, /^ok$/m, provider)
    }
})

test('run.sh: no model or permission flag unless asked, failures fail, other providers need a command', () => {
    const plain = runner({ STUB_OUT: '{"result":"ok"}', NIGHTLY_SKIP_PERMISSIONS: '0' })
    assert.ok(!plain.args.includes('--model') && !plain.args.includes('--dangerously-skip-permissions'), plain.args.join(' '))
    assert.equal(runner({ NIGHTLY_PROVIDER: 'gemini', STUB_OUT: '{"error":"quota"}' }).status, 1)
    const none = runner({ NIGHTLY_PROVIDER: 'copilot' })
    assert.equal(none.status, 1)
    assert.match(none.out, /NIGHTLY_CMD_COPILOT/)
    const custom = runner({ NIGHTLY_PROVIDER: 'my-cli', NIGHTLY_MODEL: 'm1', NIGHTLY_CMD_MY_CLI: 'echo "model=$NIGHTLY_MODEL"; cat' })
    assert.equal(custom.status, 0, custom.out)
    assert.match(custom.out, /model=m1\nDO THE WORK/)
})

test('remote-runner.sh sends the provider, the model and the provider settings to the work box', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'remote-'))
    const write = (rel, body) => { writeFileSync(path.join(root, rel), `#!/usr/bin/env bash\n${body}\n`); chmodSync(path.join(root, rel), 0o755) }
    mkdirSync(path.join(root, 'bin'))
    write('bin/nightly', 'echo "echo ran"')
    write('bin/ssh', 'printf "%s\\n" "${@: -1}" > "$SSH_LOG"')   // records the remote command
    const r = spawnSync('bash', [path.join(REPO, 'scripts', 'remote-runner.sh')], {
        encoding: 'utf8',
        env: { PATH: `${root}/bin:${process.env.PATH}`, NIGHTLY_ROOT: root, NIGHTLY_RUNNER_HOST: 'work', NIGHTLY_PROVIDER: 'gemini', NIGHTLY_MODEL: 'm1', NIGHTLY_CMD_GEMINI: 'x', NIGHTLY_CODEX_BIN: '/c', SSH_LOG: path.join(root, 'ssh') },
    })
    const sent = readFileSync(path.join(root, 'ssh'), 'utf8')
    rmSync(root, { recursive: true, force: true })
    assert.equal(r.status, 0, r.stderr)
    for (const want of ['NIGHTLY_PROVIDER=gemini', 'NIGHTLY_MODEL=m1', 'NIGHTLY_CMD_GEMINI=x', 'NIGHTLY_CODEX_BIN=/c']) assert.ok(sent.includes(want), want)
})
