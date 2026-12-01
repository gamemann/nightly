// ASSETS: body manifests. A pack that ships player bodies lists them in a manifest next to its models (default `classes.json`, the
// dot-player-class format: {classes: [{id, body_id, model: {file, web_file}}]}). The files a manifest names are avatars, whatever the
// folder they sit in: a body called fc_swat.glb in assets/models/ matches no kind's path regex, would fall to "other", and an
// "other" asset needs no visual-judge verdict. Rules derived here join the source's own kindRules (after them, so a hand-written
// rule wins) in the scan, in `reclassify` and in the config the audit tool reads (assets-sources.effective). Nothing names a pack.
// Source config: bodyManifests [file...] (relative to the root; default ["classes.json"]), bodyKind (default "avatar").
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

export const DEFAULT_MANIFESTS = ['classes.json']
export const DEFAULT_BODY_KIND = 'avatar'
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The model stems a manifest names: each class's body_id and the stem of its model file(s). Pure. */
export function bodyStems(doc) {
    const out = new Set()
    const list = Array.isArray(doc?.classes) ? doc.classes : Array.isArray(doc) ? doc : []
    for (const c of list) {
        if (typeof c?.body_id === 'string' && c.body_id) out.add(c.body_id)
        for (const f of [c?.model?.file, c?.model?.web_file]) if (typeof f === 'string' && f) out.add(path.basename(f).replace(/(\.webp)?\.(glb|gltf)$/i, ''))
    }
    return [...out].filter((s) => /^[\w.-]+$/.test(s)).sort()
}
/** kindRules for a list of stems: the file's stem, with or without a `.webp`/`.lod` style suffix, in any folder. */
export const rulesFor = (stems, kind = DEFAULT_BODY_KIND) => stems.map((s) => ({ match: `(^|/)${esc(s)}(\\.[^/]*)?\\.(glb|gltf)$`, kind, derived: 'body-manifest' }))

/** Derived rules of a source root (empty when no manifest exists or one is unreadable). */
export function bodyRules(root, cfg = {}) {
    if (!root || !existsSync(root)) return []
    const rules = []
    for (const f of cfg.bodyManifests ?? DEFAULT_MANIFESTS) {
        const file = path.resolve(root, f)
        if (!file.startsWith(path.resolve(root) + path.sep) || !existsSync(file)) continue
        try { rules.push(...rulesFor(bodyStems(JSON.parse(readFileSync(file, 'utf8'))), cfg.bodyKind || DEFAULT_BODY_KIND)) } catch { /* not a manifest: ignore */ }
    }
    return rules
}
