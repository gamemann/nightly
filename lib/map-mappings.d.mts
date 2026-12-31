export declare const USE_KINDS: string[]
export declare const EDIT_KINDS: string[]
export declare const SCOPES: string[]
export declare const LICENCES: string[]
export declare const EDIT_KIND_OF: Record<string, string | null>
export declare const TREATMENTS: string[]
export declare function checkRow(row: object): string | null
export declare function rowApplies(row: { kind: string; original: string; matching: string }, name: string): boolean
export declare function rowData(kind: string, before: string | null | undefined, form?: { tint?: string; replacement?: string }): string
export declare function modelFile(dataDir: string, replacement: string, file?: string | null): string | null
export declare function soundFile(dataDir: string, side: string, name: string): string | null
