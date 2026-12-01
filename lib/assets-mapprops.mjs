// ASSETS: the props of a converted-map pack. A pack with `maps` in its source config carries the models its worlds place
// (worlds/<map>/models/<vendor>/..., or a flat model-library/): they are props, not weapons or buildings because a filename
// says "rifle" or "wall". Without a rule they fell to kind "other" (no budget, needs no judge verdict) or to whatever loose
// kind regex matched the path (a cardboard box became a vehicle). Rules derived here join the source's kindRules after the
// hand-written ones (assets-sources.effective), so the scan, `reclassify` and the config the audit tool reads all agree.
// A prop and a vehicle both have a texture budget (no flat-colour exemption) and both are judged kinds.
// Source config: mapPropKind (default "prop"), mapVehicleKind (default "vehicle"), mapPropRules: false turns the derivation off.
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
export const DEFAULT_PROP_KIND = 'prop'
export const DEFAULT_VEHICLE_KIND = 'vehicle'
/** Where a map pack keeps the models its worlds place. */
const IN_MODELS = '(^|/)(worlds/(.+/)?models|model-library)/'
/** A vehicle by a whole word in the file name (car, truck, bus ...): not cardboard, carton, propane_tank or handtruck. */
const VEHICLE_WORD = '(?<![a-z])(cars?|carsedan[a-z]*|sedan|truck|boxtruck|bus|van|panelvan|taxi|jeep|tractor|helicopter|heli|boat|plane|armouredcarrier)(?![a-z])'

/** kindRules for a source that lists converted maps; empty otherwise. Pure. */
export function mapPropRules(cfg = {}) {
    if (!cfg.maps?.length || cfg.mapPropRules === false) return []
    return [
        { match: `${IN_MODELS}(.*/)?[^/]*${VEHICLE_WORD}[^/]*\\.(glb|gltf)$`, kind: cfg.mapVehicleKind || DEFAULT_VEHICLE_KIND, derived: 'map-props' },
        { match: `${IN_MODELS}.*\\.(glb|gltf)$`, kind: cfg.mapPropKind || DEFAULT_PROP_KIND, derived: 'map-props' },
    ]
}

/** Manifest globs a map pack gets by convention, with no hand-written `maps`: `worlds/<s>/<s>.json` (gs-bsp-mesh world) and `maps/<s>/<s>.json`
 *  (old definition) when at least one such file exists under `root`. `mapsAuto: false` in the source config turns it off. */
const CONVENTION = [['worlds', 'worlds/*/*.json'], ['maps', 'maps/*/*.json']]
export function conventionMaps(root) {
    const out = []
    if (!root || !existsSync(root)) return out
    for (const [dir, glob] of CONVENTION) {
        let subs = []
        try { subs = readdirSync(path.join(root, dir), { withFileTypes: true }).filter((e) => e.isDirectory()) } catch { continue }
        if (subs.some((e) => existsSync(path.join(root, dir, e.name, `${e.name}.json`)))) out.push(glob)
    }
    return out
}
/** Files that sit in a world folder but are no map: docs, coverage reports, credits. Matched on the relative path. */
export const MAP_NOISE = /(^|\/)(credits\.json|[^/]*\.(doc|coverage)\.json)$/i
