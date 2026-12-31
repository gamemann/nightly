// AI provider registry. One place that says which providers Nightly knows, where each keeps
// local session data, whether it exposes token usage, and how to label it in the panel.
// Keep the display fields in step with src/lib/providers.ts (client components cannot import
// this file because it is part of the CLI's node half).
//
// A provider is identified by a short slug (claude-code, opencode, openai, gemini, ...). Aliases resolve to
// the canonical id. Unknown slugs are accepted as generic providers: their transcripts can be
// indexed when configured, but their token usage is recorded as "not reported" unless a parser
// recognises their files.

export const DEFAULT_PROVIDER = 'claude-code'

/** A model name as passed to a CLI flag: never starts with '-'; empty = the CLI's own default. */
export const MODEL_RE = /^(|[A-Za-z0-9][\w.:/@#\[\]-]{0,127})$/

export const PROVIDERS = {
  'claude-code': {
    id: 'claude-code',
    label: 'Claude Code',
    aliases: ['claude', 'claude-code', 'anthropic'],
    usage: 'detailed',          // detailed | totals | optional | none
    exposesUsage: true,
    transcripts: true,
    bin: 'claude',
    binDirs: ['.local/bin'],
    usageRoots: ['~/.claude/projects'],
    transcriptRoots: ['~/.claude/projects'],
    models: ['', 'opus', 'sonnet', 'haiku'],
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    modes: ['default', 'acceptEdits', 'plan', 'auto', 'bypass'],
    stripEnv: [/^ANTHROPIC_/, 'CLAUDE_CODE_OAUTH_TOKEN'],
  },
  opencode: {
    id: 'opencode',
    label: 'OpenCode',
    aliases: ['opencode'],
    usage: 'detailed',
    exposesUsage: true,
    transcripts: true,
    bin: 'opencode',
    binDirs: ['.opencode/bin', '.local/bin'],
    usageRoots: ['~/.local/share/opencode', '~/.config/opencode'],
    transcriptRoots: ['~/.local/share/opencode/storage', '~/.config/opencode'],
    models: ['', 'anthropic/claude-sonnet-4-5', 'openai/gpt-5', 'google/gemini-2.5-pro'],
    efforts: ['low', 'medium', 'high'],
    modes: ['default', 'plan', 'auto', 'bypass'],
    stripEnv: [],
  },
  openai: {
    id: 'openai',
    label: 'OpenAI (Codex)',
    aliases: ['openai', 'codex', 'openai-codex'],
    usage: 'optional',          // Codex emits token_count events; plain API sessions may not report usage
    exposesUsage: true,
    transcripts: true,
    bin: 'codex',
    binDirs: ['.local/bin', '.cargo/bin'],
    usageRoots: ['~/.codex/sessions'],
    transcriptRoots: ['~/.codex/sessions'],
    models: ['', 'gpt-5', 'gpt-5-codex', 'o3'],
    efforts: ['low', 'medium', 'high'],
    modes: ['default', 'bypass'],
    stripEnv: [/^OPENAI_/, 'CODEX_API_KEY'],
  },
  gemini: {
    id: 'gemini',
    label: 'Gemini CLI',
    aliases: ['gemini', 'gemini-cli', 'google'],
    usage: 'detailed',
    exposesUsage: true,
    transcripts: true,
    bin: 'gemini',
    binDirs: ['.local/bin', '.npm-global/bin'],
    usageRoots: ['~/.gemini/tmp'],
    transcriptRoots: ['~/.gemini/tmp'],
    models: ['', 'pro', 'flash', 'gemini-3.1-pro-preview', 'gemini-3.8-flash'],
    efforts: [],
    modes: ['default', 'bypass'],
    stripEnv: [/^GEMINI_/, /^GOOGLE_/],
  },
  qwen: {
    id: 'qwen',
    label: 'Qwen Code',
    aliases: ['qwen', 'qwen-code'],
    usage: 'detailed',
    exposesUsage: true,
    transcripts: true,
    bin: 'qwen',
    binDirs: ['.local/bin', '.npm-global/bin'],
    usageRoots: ['~/.qwen/tmp', '~/.qwen/projects'],
    transcriptRoots: ['~/.qwen/tmp', '~/.qwen/projects'],
    models: ['', 'qwen3-coder-plus'],
    efforts: [],
    modes: ['default', 'bypass'],
    stripEnv: [/^DASHSCOPE_/, /^OPENAI_/],
  },
}

const ALIAS = new Map()
for (const p of Object.values(PROVIDERS)) {
  ALIAS.set(p.id, p.id)
  for (const a of p.aliases) ALIAS.set(a.toLowerCase(), p.id)
}

/** Canonical provider id; unknown slugs are kept (lowercase, safe chars) so custom providers work. */
export function normProvider(id) {
  const s = String(id ?? '').trim().toLowerCase()
  if (!s) return DEFAULT_PROVIDER
  if (ALIAS.has(s)) return ALIAS.get(s)
  return /^[a-z0-9][a-z0-9._-]{0,31}$/.test(s) ? s : DEFAULT_PROVIDER
}

/** Descriptor for a provider id. Unknown providers get a generic descriptor with usage: 'unknown'. */
export function providerOf(id) {
  const pid = normProvider(id)
  if (PROVIDERS[pid]) return PROVIDERS[pid]
  return {
    id: pid,
    label: pid,
    aliases: [pid],
    usage: 'unknown',
    exposesUsage: false,
    transcripts: true,
    bin: pid,
    binDirs: ['.local/bin'],
    usageRoots: [],
    transcriptRoots: [],
    models: [''],
    efforts: ['low', 'medium', 'high'],
    modes: ['default', 'bypass'],
    stripEnv: [],
  }
}

export const PROVIDER_IDS = Object.keys(PROVIDERS)
export const ALL_PROVIDERS = Object.values(PROVIDERS)

/** True when the provider normally reports token usage. Unknown providers are treated as "may not". */
export function providerReportsUsage(id) {
  const p = providerOf(id)
  return p.exposesUsage || p.usage === 'unknown'
}

/** All metadata the panel needs (no paths or env details beyond labels/options). */
export function providerList() {
  return Object.values(PROVIDERS).map((p) => ({ id: p.id, label: p.label, usage: p.usage, exposesUsage: p.exposesUsage, models: p.models, efforts: p.efforts, modes: p.modes }))
}

/** Parse a `usageDirs` / `transcriptDirs` entry: `dir`, `provider=dir` or `provider:dir`. */
export function parseDirEntry(raw, fallback = DEFAULT_PROVIDER) {
  const s = String(raw ?? '').trim()
  if (!s) return null
  const m = /^([a-z][a-z0-9._-]{0,31})[=:](\/.*|~.*)$/i.exec(s)
  if (m) return { provider: normProvider(m[1]), dir: m[2] }
  return { provider: normProvider(fallback), dir: s }
}
