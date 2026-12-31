// Token prices for the Usage tab: USD per million tokens, per provider and model, kept in the `usagePrices` setting
// (JSON, edited in the panel). These are ESTIMATES: list prices change, plans and discounts differ, and a subscription
// is not billed per token at all. The defaults are generic family prices, nothing more; set your own per provider/model.
export const KINDS = ['input', 'output', 'cache_read', 'cache_5m', 'cache_1h']

/**
 * Keys are matched case-insensitively against the provider and model:
 *   "provider:model-substring" (or "provider/*") scopes a price to one provider;
 *   "model-substring" matches a model on any provider (kept for older price tables);
 *   "provider/model" matches a provider-qualified model id (e.g. OpenCode's "anthropic/claude-sonnet-4-5");
 *   "model-substring" also matches the bare model part of a provider-qualified model id;
 *   "*" is the fallback. Provider-scoped keys win over unscoped ones, then the longest match.
 */
export const DEFAULT_PRICES = {
    opus: { input: 5, output: 25, cache_read: 0.5, cache_5m: 6.25, cache_1h: 10 },
    sonnet: { input: 3, output: 15, cache_read: 0.3, cache_5m: 3.75, cache_1h: 6 },
    haiku: { input: 1, output: 5, cache_read: 0.1, cache_5m: 1.25, cache_1h: 2 },
    'openai:gpt-5': { input: 1.25, output: 10, cache_read: 0.125, cache_5m: 0, cache_1h: 0 },
    'openai:gpt-4o': { input: 2.5, output: 10, cache_read: 1.25, cache_5m: 0, cache_1h: 0 },
    'openai:o3': { input: 2, output: 8, cache_read: 0.5, cache_5m: 0, cache_1h: 0 },
    'opencode:gpt-5': { input: 1.25, output: 10, cache_read: 0.125, cache_5m: 0, cache_1h: 0 },
    'opencode:gemini-2.5-pro': { input: 1.25, output: 10, cache_read: 0.31, cache_5m: 0, cache_1h: 0 },
    // Other vendors, list prices read 2026-12-30. Unscoped: the same model costs the same through any tool.
    'gpt-5': { input: 1.25, output: 10, cache_read: 0.125, cache_5m: 0, cache_1h: 0 },
    'gemini-2.5-pro': { input: 1.25, output: 10, cache_read: 0.31, cache_5m: 0, cache_1h: 0 },
    'gemini-3.1-pro': { input: 2, output: 12, cache_read: 0.2, cache_5m: 0, cache_1h: 0 },
    'gemini-3.8-flash': { input: 1.5, output: 7.5, cache_read: 0.15, cache_5m: 0, cache_1h: 0 },
    'gemini-3-flash': { input: 0.5, output: 3, cache_read: 0.05, cache_5m: 0, cache_1h: 0 },
    'gemini-3.5-flash-lite': { input: 0.3, output: 2.5, cache_read: 0.03, cache_5m: 0, cache_1h: 0 },
    'gemini-3.1-flash-lite': { input: 0.25, output: 1.5, cache_read: 0.025, cache_5m: 0, cache_1h: 0 },
    'grok-4': { input: 2, output: 6, cache_read: 0.5, cache_5m: 0, cache_1h: 0 },
    'grok-4.3': { input: 1.25, output: 2.5, cache_read: 0.2, cache_5m: 0, cache_1h: 0 },
    'deepseek': { input: 0.15, output: 0.6, cache_read: 0.003, cache_5m: 0, cache_1h: 0 },
    'deepseek-v4-pro': { input: 0.66, output: 1.98, cache_read: 0.022, cache_5m: 0, cache_1h: 0 },
    'mistral-large': { input: 0.7, output: 2.1, cache_read: 0.07, cache_5m: 0, cache_1h: 0 },
    'mistral-small': { input: 0.15, output: 0.6, cache_read: 0.15, cache_5m: 0, cache_1h: 0 },
    'ollama/': { input: 0, output: 0, cache_read: 0, cache_5m: 0, cache_1h: 0 },
    '*': { input: 3, output: 15, cache_read: 0.3, cache_5m: 3.75, cache_1h: 6 },
}

/** Read the setting's JSON; anything malformed or non-numeric is an error, never a silent default. */
export function parsePrices(text) {
    if (text === null || text === undefined || String(text).trim() === '') return structuredClone(DEFAULT_PRICES)
    let o
    try { o = JSON.parse(text) } catch (e) { throw new Error(`usagePrices is not valid JSON: ${e.message}`) }
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('usagePrices must be a JSON object: {"provider:model-substring": {"input": 3, ...}}')
    for (const [m, p] of Object.entries(o)) for (const k of KINDS) {
        const v = p?.[k]
        if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`usagePrices["${m}"].${k} must be a number >= 0 (USD per million tokens)`)
    }
    return o
}

/** The price row for a provider+model id, plus whether it was a real match (not the fallback). */
export function priceFor(prices, model, provider = '') {
    const m = String(model || '').toLowerCase()
    const p = String(provider || '').toLowerCase()
    const bare = m.includes('/') ? m.slice(m.lastIndexOf('/') + 1) : m
    const qual = p ? `${p}/${m}` : m
    const candidates = [...new Set([m, bare, qual].filter(Boolean))]
    let best = null
    for (const key of Object.keys(prices)) {
        if (key === '*') continue
        const kl = key.toLowerCase()
        const ci = kl.indexOf(':')
        let scoped = false, pat = kl
        if (ci > 0) {
            if (!p || kl.slice(0, ci) !== p) continue
            scoped = true
            pat = kl.slice(ci + 1)
        }
        const hit = pat === '*' || candidates.some((c) => c.includes(pat))
        if (!hit) continue
        // A runner prefix ("ollama/") beats any model name: the model ran locally.
        const score = (scoped ? 10_000 : 0) + (pat.endsWith('/') ? 1000 : 0) + (pat === '*' ? -1 : pat.length)
        if (!best || score > best.score || (score === best.score && kl.length > best.len)) best = { key, score, len: kl.length }
    }
    if (best) return { price: prices[best.key], matched: best.key }
    return { price: prices['*'] ?? DEFAULT_PRICES['*'], matched: '' }
}

/** Estimated USD for a token tally { input, output, cache_read, cache_5m, cache_1h } on one provider+model. */
export function cost(prices, model, t, provider = '') {
    const { price } = priceFor(prices, model, provider)
    let usd = 0
    for (const k of KINDS) usd += ((Number(t[k]) || 0) * price[k]) / 1e6
    return usd
}
