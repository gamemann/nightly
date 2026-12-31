#!/usr/bin/env node
// run-result.mjs <claude|qwen|gemini|codex> <result-file> -- print the agent's final message and the
// `::nightly-meta` line `nightly exec` reads. Exit 1 when the output itself reports a failure.
import { readFileSync } from 'node:fs'
import { parseRunResult } from '../lib/run-result.mjs'

const [format, file] = process.argv.slice(2)
const r = parseRunResult(format, readFileSync(file, 'utf8'))
console.log(r.text)
console.log(`--- turns ${r.meta.turns ?? '?'} | minutes ${r.meta.minutes ?? '?'} | stop ${r.stop ?? '?'} ---`)
console.log('::nightly-meta ' + JSON.stringify(r.meta))
process.exitCode = r.failed ? 1 : 0
