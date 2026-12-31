// What a runner's agent printed, turned into the run log's closing lines and columns.
// One shape per output format: { text, stop, failed, meta: { turns, minutes, costUsd } }.
// Fields a CLI does not report stay null; `nightly exec` then fills minutes from the clock and
// `nightly usage ingest` prices the tokens from the provider's own session files.

const json = (raw) => { try { return JSON.parse(raw) } catch { return null } }
const mins = (ms) => (ms == null ? null : Math.floor(Number(ms) / 60000))
const errText = (e) => (typeof e === 'string' ? e : e?.message ?? JSON.stringify(e))
const result = (text, { stop = null, failed = false, turns = null, minutes = null, costUsd = null } = {}) =>
    ({ text: text || '(no final message)', stop, failed, meta: { turns, minutes, costUsd } })
const unreadable = (raw) => result(`--- no JSON result: the run was killed before it could report ---\n${raw.slice(-4000)}`)

/** `claude -p --output-format json` (object) and `qwen --output-format json` (array ending in a result). */
function claudeLike(raw) {
    const data = json(raw)
    const d = Array.isArray(data) ? data.findLast((m) => m?.type === 'result') : data
    if (!d) return unreadable(raw)
    return result(d.result ?? (d.error ? errText(d.error) : ''), {
        stop: d.subtype || d.stop_reason || null,
        failed: !!d.is_error,
        turns: d.num_turns ?? null,
        minutes: mins(d.duration_ms),
        costUsd: d.total_cost_usd ?? null,
    })
}

/** `gemini -o json`: { response, stats, error? }. */
function gemini(raw) {
    const d = json(raw)
    if (!d) return unreadable(raw)
    return result(d.response ?? (d.error ? errText(d.error) : ''), { failed: !!d.error, stop: d.error ? 'error' : null })
}

/** `codex exec --json`: one event per line; the last agent_message is the answer. */
function codex(raw) {
    const events = raw.split('\n').map(json).filter(Boolean)
    if (!events.length) return unreadable(raw)
    let text = '', error = null, done = 0
    for (const e of events) {
        if (e.type === 'item.completed' && e.item?.type === 'agent_message') text = e.item.text ?? text
        else if (e.type === 'turn.completed') { done++; error = null }
        else if (e.type === 'turn.failed' || e.type === 'error') error = errText(e.error ?? e.message ?? e)
    }
    const failed = !!error || !done
    return result(error ? `${text}\n${error}`.trim() : text, { failed, stop: failed ? 'error' : 'completed', turns: done || null })
}

const FORMATS = { claude: claudeLike, qwen: claudeLike, gemini, codex }

/** `format` is one of claude, qwen, gemini, codex. */
export function parseRunResult(format, raw) {
    const parse = FORMATS[format]
    if (!parse) throw new Error(`unknown result format "${format}"`)
    return parse(String(raw))
}
