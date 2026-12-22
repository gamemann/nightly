export type TaskRow = { agent: string; started: number; description: string; type: string; key: string; minutes: number }
export type TypeRow = { type: string; count: number; median: number; p90: number; total: number }
export type ItemRow = { key: string; type: string; count: number; total: number }
export const TASK_TYPES: string[]
export const IDLE_GAP_MIN: number
export function taskReport(be: { q: (sql: string) => Promise<Record<string, any>[]> }, o?: { since?: number; idleGapMin?: number }): Promise<{ types: TypeRow[]; items: ItemRow[]; tasks: TaskRow[] }>
