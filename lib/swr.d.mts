export function swrCache(o?: { staleMs?: number; max?: number; now?: () => number }): { get(key: string, fn: () => Promise<unknown>, ttl: number): Promise<unknown>; clear(): void }
