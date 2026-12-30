// Display-side copy of lib/providers.mjs (client components cannot import the node half).
// Keep ids, labels and option lists in step with the registry and its tests.
export type ProviderId = string

export type ProviderInfo = {
    id: ProviderId
    label: string
    usage: 'detailed' | 'totals' | 'optional' | 'none' | 'unknown'
    exposesUsage: boolean
    models: readonly string[]
    efforts: readonly string[]
    modes: readonly string[]
}

export const DEFAULT_PROVIDER: ProviderId = 'claude-code'

export const PROVIDERS: Record<string, ProviderInfo> = {
    'claude-code': {
        id: 'claude-code', label: 'Claude Code', usage: 'detailed', exposesUsage: true,
        models: ['', 'opus', 'sonnet', 'haiku'], efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        modes: ['default', 'acceptEdits', 'plan', 'auto', 'bypass'],
    },
    opencode: {
        id: 'opencode', label: 'OpenCode', usage: 'detailed', exposesUsage: true,
        models: ['', 'anthropic/claude-sonnet-4-5', 'openai/gpt-5', 'google/gemini-2.5-pro'],
        efforts: ['low', 'medium', 'high'], modes: ['default', 'plan', 'auto', 'bypass'],
    },
    openai: {
        id: 'openai', label: 'OpenAI (Codex)', usage: 'optional', exposesUsage: true,
        models: ['', 'gpt-5', 'gpt-5-codex', 'o3'], efforts: ['low', 'medium', 'high'], modes: ['default', 'bypass'],
    },
}

export const PROVIDER_LIST: ProviderInfo[] = Object.values(PROVIDERS)

export function providerOf(id?: string | null): ProviderInfo {
    const pid = String(id || '').trim().toLowerCase()
    if (PROVIDERS[pid]) return PROVIDERS[pid]
    if (pid === 'claude' || pid === 'anthropic') return PROVIDERS['claude-code']
    if (pid === 'codex' || pid === 'openai-codex') return PROVIDERS.openai
    if (!pid) return PROVIDERS[DEFAULT_PROVIDER]
    return { id: pid, label: pid, usage: 'unknown', exposesUsage: false, models: [''], efforts: ['low', 'medium', 'high'], modes: ['default', 'bypass'] }
}

export const providerLabel = (id?: string | null) => providerOf(id).label
