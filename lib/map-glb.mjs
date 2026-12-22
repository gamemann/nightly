// ASSETS: converted-map manifests to GLB. A map converter writes `<name>.json` (manifest) + `<name>.bin` (geometry); this turns
// one into a single GLB the Assets 3D viewer can fly through: world surfaces chunked into a spatial grid (so three.js can cull
// them), one material per surface material (colour + texture file when one exists beside the manifest), and optional overlay
// meshes named by group: `world_*` (the map), `collision_<kind>` (convex hulls), `trigger_<kind>` (zone boxes), `entity_spawns`
// (markers). The scene `extras` carry { map: { spawns, bounds, stats } } for the viewer. Pure Node, no dependencies.
//
// Two manifest layouts are read, told apart by their content (nothing about any game or path is built in):
//   mesh   `format: "dot-bsp-mesh"`: per-surface position/normal/uv/index offsets in metres (gzip bin allowed), hulls with points.
//   tier   a `surfaces[]` list with vertex_offset/index_offset (10 floats per vertex: pos, normal, uv, uv2) in source units,
//          `collision.hull_offset` convex hulls (u32 count + xyz), `spawn`/`spawns`, `zones`; `units` names the metre scale.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { checkerFile } from './map-checker.mjs'
import { Glb, bounds } from './glb-build.mjs'
import { ImageSet } from './map-images.mjs'
import { loadGltf, mergeInto, instantiate, trs } from './gltf-merge.mjs'
import { classGroup, mapInfo, planePoints, rawOf, readPoints, slug, vec } from './map-items.mjs'
import { boxesMesh, worldPackManifest } from './map-defs.mjs'
import { findCompanion, hashColour, materialIndex, modelFor, proxyBox } from './map-textures.mjs'

export const DEFAULT_METRES_PER_UNIT = 0.01905

/** 'mesh' | 'tier' | '' for a parsed manifest. */
export function manifestLayout(j) {
    if (!j || typeof j !== 'object' || !Array.isArray(j.surfaces)) return ''
    if ((j.format === 'dot-bsp-mesh' || j.format === 'gs-bsp-mesh')) return 'mesh'
    if (j.surfaces.length && j.surfaces[0].vertex_offset != null) return 'tier'
    if (j.surfaces.length === 0 && j.collision?.hull_offset != null) return 'tier'
    return ''
}

const findImage = (dir, material) => {
    const base = String(material ?? '').replace(/\\/g, '/')
    if (!base || base.includes('..')) return null
    for (const rel of [base, path.basename(base)]) for (const root of [path.join(dir, 'textures'), dir]) for (const ext of ['', '.png', '.jpg', '.jpeg']) {
        if (ext === '' && !/\.(png|jpe?g)$/i.test(rel)) continue   // a manifest's `texture` is often a full file name (props_x.png)
        const f = path.join(root, rel + ext)
        if (existsSync(f)) return f
    }
    return null
}
const mimeOfFile = (f) => (/\.png$/i.test(f) ? 'image/png' : 'image/jpeg')
const f32 = (blob, o, c) => new Float32Array(blob.buffer.slice(blob.byteOffset + o, blob.byteOffset + o + c * 4))

/** World-space tiling UVs (the game draws these textures triplanar): `scale` repeats per metre on the plane facing each vertex. */
export function worldUv(pos, nor, uv, scale) {
    for (let v = 0; v < pos.length / 3; v++) {
        const ax = Math.abs(nor[v * 3]), ay = Math.abs(nor[v * 3 + 1]), az = Math.abs(nor[v * 3 + 2])
        const [a, b] = ay >= ax && ay >= az ? [0, 2] : ax >= az ? [2, 1] : [0, 1]
        uv[v * 2] = pos[v * 3 + a] * scale; uv[v * 2 + 1] = -pos[v * 3 + b] * scale
    }
}
const matKey = (s) => `${s.material}|${s.translucent}|${!!s.alphaTest}`
/** Surfaces of a manifest: { material, colour, translucent, skip, pos (metres), nor, uv, idx, texture }. */
function readSurfaces(j, blob, layout, k, dir, matIdx, texScale, extra = {}) {
    const out = []
    for (const s of j.surfaces) {
        const n = s.vertex_count | 0, ic = s.index_count | 0
        if (n <= 0 || ic <= 0) continue
        let pos, nor, uv
        if (layout === 'mesh') {
            if (s.position_offset == null || s.index_offset + ic * 4 > blob.length) continue
            pos = f32(blob, s.position_offset, n * 3); nor = f32(blob, s.normal_offset, n * 3)
            uv = s.uv_offset != null ? f32(blob, s.uv_offset, n * 2) : new Float32Array(n * 2)
        } else {
            if (s.vertex_offset + n * 40 > blob.length || s.index_offset + ic * 4 > blob.length) continue
            const raw = f32(blob, s.vertex_offset, n * 10)
            pos = new Float32Array(n * 3); nor = new Float32Array(n * 3); uv = new Float32Array(n * 2)
            for (let v = 0; v < n; v++) {
                for (let c = 0; c < 3; c++) { pos[v * 3 + c] = raw[v * 10 + c]; nor[v * 3 + c] = raw[v * 10 + 3 + c] }
                uv[v * 2] = raw[v * 10 + 6]; uv[v * 2 + 1] = raw[v * 10 + 7]
            }
        }
        const idx = new Uint32Array(blob.buffer.slice(blob.byteOffset + s.index_offset, blob.byteOffset + s.index_offset + ic * 4))
        if (k !== 1) for (let i = 0; i < pos.length; i++) pos[i] *= k
        const mapped = matIdx?.get(s.material) ?? null
        let tex = mapped ? mapped.albedo : findImage(dir, typeof s.texture === 'string' && s.texture ? s.texture : s.material)
        const lower = String(s.material ?? '').toLowerCase()
        // an original (lib/map-originals.mjs) names its own texture in `orig`, relative to the manifest. tools/* are not drawn in game (toolsblack
        // is black); a material that draws no texture (water) keeps its average colour; one whose file is missing gets a neutral checker and is listed
        let tint = null, hide = false, flagged = false
        if (extra.original) {
            tex = typeof s.orig === 'string' && s.orig && existsSync(path.join(dir, s.orig)) ? path.join(dir, s.orig) : null
            hide = !!s.hidden
            if (lower.startsWith('tools/')) { tex = null; if (lower === 'tools/toolsblack') tint = [0, 0, 0]; else hide = true }
            else if (s.decal && !tex) hide = true
            else if (!tex && s.material in (j.original?.no_texture ?? {})) tint = s.colour ?? null
            else if (!tex) { tex = extra.checker; flagged = true }
        }
        if (mapped) worldUv(pos, nor, uv, texScale)
        out.push({ raw: rawOf(s, ['vertex_offset', 'index_offset', 'position_offset', 'normal_offset', 'uv_offset', 'material', 'texture', 'colour', 'tint', 'orig']), material: s.material ?? '', colour: tint ?? (extra.original ? null : (s.colour ?? s.tint ?? mapped?.colour ?? null)), noTexture: flagged, translucent: !!(s.translucent || s.material_flags?.includes?.('translucent')), alphaTest: !!(extra.original && s.alpha_test), skip: !!(s.sky3d || (s.decal && !extra.original)) || hide, pos, nor, uv, idx, texture: tex, normalMap: mapped?.normal ?? null })
    }
    return out
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const norm = (a) => { const l = Math.hypot(...a) || 1; return a.map((x) => x / l) }

/** Triangles (flat xyz) of a convex point set. `planes` ([nx,ny,nz,d], n.p = d) are used when given, else faces are
 *  found from point triples (sets over 24 points without planes are skipped). */
export function hullTriangles(points, planes) {
    const P = points
    if (P.length < 4) return []
    const faces = []
    if (planes?.length) for (const q of planes) faces.push({ n: [q[0], q[1], q[2]], d: q[3] })
    else {
        if (P.length > 24) return []
        const seen = new Set()
        for (let a = 0; a < P.length; a++) for (let b = a + 1; b < P.length; b++) for (let c = b + 1; c < P.length; c++) {
            const cr = cross(sub(P[b], P[a]), sub(P[c], P[a]))
            if (Math.hypot(...cr) < 1e-9) continue
            let n = norm(cr), d = dot(n, P[a])
            let pos = 0, neg = 0
            for (const p of P) { const e = dot(n, p) - d; if (e > 1e-4) pos++; else if (e < -1e-4) neg++ }
            if (pos && neg) continue
            if (pos) { n = n.map((x) => -x); d = -d }
            const key = [...n, d].map((x) => Math.round(x * 1e3)).join(',')
            if (!seen.has(key)) { seen.add(key); faces.push({ n, d }) }
        }
    }
    const tris = []
    const cen = [0, 1, 2].map((k) => P.reduce((s, p) => s + p[k], 0) / P.length)
    for (const { n, d } of faces) {
        let face = P.filter((p) => Math.abs(dot(n, p) - d) < 1e-3)
        if (face.length < 3) continue
        const c = [0, 1, 2].map((k) => face.reduce((s, p) => s + p[k], 0) / face.length)
        const e1 = norm(cross(Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], n)), e2 = cross(n, e1)
        face = face.map((p) => ({ p, a: Math.atan2(dot(sub(p, c), e2), dot(sub(p, c), e1)) })).sort((x, y) => x.a - y.a).map((x) => x.p)
        const out = dot(n, sub(c, cen)) >= 0
        for (let i = 1; i + 1 < face.length; i++) for (const p of out ? [face[0], face[i], face[i + 1]] : [face[0], face[i + 1], face[i]]) tris.push(p[0], p[1], p[2])
    }
    return tris
}

/** Triangles (flat xyz) of an axis-aligned box. */
export function boxTriangles(min, max) {
    const [x0, y0, z0] = min, [x1, y1, z1] = max
    const v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]
    const t = []
    for (const q of [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [2, 3, 7, 6], [1, 2, 6, 5], [0, 4, 7, 3]]) for (const i of [q[0], q[1], q[2], q[0], q[2], q[3]]) t.push(...v[i])
    return t
}

const asVec = (a, k) => (Array.isArray(a) && a.length >= 3 && a.slice(0, 3).every(Number.isFinite) ? a.slice(0, 3).map((x) => x * k) : null)
/** Spawn points [{x,y,z,yaw,team}] in metres from `spawn` / `spawns` (list or { team: list }); entries use `origin` (source units) or `at` (metres). */
export function readSpawns(j, k) {
    const out = []
    const take = (e, team) => {
        if (!e || typeof e !== 'object') return
        const p = e.at ? asVec(e.at, 1) : asVec(e.origin, k)
        if (p) out.push({ x: p[0], y: p[1], z: p[2], yaw: Number(e.yaw ?? 0), team })
    }
    if (j.spawn) take(j.spawn, '')
    const s = j.spawns
    if (Array.isArray(s)) for (const e of s) take(e, e?.team ?? '')
    else if (s && typeof s === 'object') for (const [team, list] of Object.entries(s)) if (Array.isArray(list)) for (const e of list) take(e, team)
    return out
}
/** Trigger boxes [{kind,min,max}] in metres from `zones` / `volumes` / `respawn_volumes` (min+max in source units, or at+size in metres). */
export function readTriggers(j, k) {
    const out = []
    for (const [key, list] of [['zones', j.zones], ['volumes', j.volumes], ['respawn_volumes', j.respawn_volumes]]) {
        if (!Array.isArray(list)) continue
        for (const z of list) {
            let mn = asVec(z?.min, k), mx = asVec(z?.max, k)
            if (!mn && z?.at && z?.size) { const at = asVec(z.at, 1), sz = asVec(z.size, 1); if (at && sz) { mn = at.map((v, i) => v - sz[i] / 2); mx = at.map((v, i) => v + sz[i] / 2) } }
            if (mn && mx) out.push({ kind: String(z.kind ?? key).toLowerCase().replace(/[^a-z0-9]+/g, '_'), min: mn.map((v, i) => Math.min(v, mx[i])), max: mn.map((v, i) => Math.max(v, mx[i])) })
        }
    }
    return out
}

/** Hulls [{kind, points (metres), planes?}]. */
function readHulls(j, blob, layout, k) {
    const out = []
    if (layout === 'mesh') {
        for (const h of j.hulls ?? []) {
            if (h.point_offset == null || h.point_offset + h.point_count * 12 > blob.length) continue
            const f = f32(blob, h.point_offset, h.point_count * 3)
            const points = []
            for (let i = 0; i < h.point_count; i++) points.push([f[i * 3], f[i * 3 + 1], f[i * 3 + 2]])
            const planes = []
            if (h.plane_offset != null && h.plane_offset + h.plane_count * 16 <= blob.length) {
                const pf = f32(blob, h.plane_offset, h.plane_count * 4)
                for (let i = 0; i < h.plane_count; i++) planes.push([pf[i * 4], pf[i * 4 + 1], pf[i * 4 + 2], pf[i * 4 + 3]])
            }
            out.push({ kind: h.kind || 'solid', points, planes })
        }
        return out
    }
    const c = j.collision
    if (!c || c.hull_offset == null) return out
    const kindOf = new Map()
    for (const [kind, list] of Object.entries(c.hull_kinds ?? {})) if (Array.isArray(list)) for (const i of list) kindOf.set(i, kind)
    let off = c.hull_offset
    for (let h = 0; h < (c.hull_count | 0) && off + 4 <= blob.length; h++) {
        const n = blob.readUInt32LE(off); off += 4
        if (off + n * 12 > blob.length) break
        const f = f32(blob, off, n * 3); off += n * 12
        const points = []
        for (let i = 0; i < n; i++) points.push([f[i * 3] * k, f[i * 3 + 1] * k, f[i * 3 + 2] * k])
        out.push({ kind: kindOf.get(h) || 'solid', points })
    }
    return out
}

/** Split one surface into grid chunks (cell edge `chunk` metres; 0 = one chunk): [{pos,nor,uv,idx}] with compact vertices. */
export function chunkSurface(s, chunk) {
    const cells = new Map()
    for (let t = 0; t < s.idx.length / 3; t++) {
        let key = '0'
        if (chunk > 0) {
            const a = s.idx[t * 3], b = s.idx[t * 3 + 1], c = s.idx[t * 3 + 2]
            key = [0, 1, 2].map((i) => Math.floor((s.pos[a * 3 + i] + s.pos[b * 3 + i] + s.pos[c * 3 + i]) / 3 / chunk)).join(',')
        }
        const l = cells.get(key)
        if (l) l.push(t); else cells.set(key, [t])
    }
    const out = []
    for (const list of cells.values()) {
        const remap = new Map()
        const pos = [], nor = [], uv = [], idx = []
        for (const t of list) for (let c = 0; c < 3; c++) {
            const v = s.idx[t * 3 + c]
            let n = remap.get(v)
            if (n === undefined) { n = remap.size; remap.set(v, n); pos.push(s.pos[v * 3], s.pos[v * 3 + 1], s.pos[v * 3 + 2]); nor.push(s.nor[v * 3], s.nor[v * 3 + 1], s.nor[v * 3 + 2]); uv.push(s.uv[v * 2], s.uv[v * 2 + 1]) }
            idx.push(n)
        }
        out.push({ pos: new Float32Array(pos), nor: new Float32Array(nor), uv: new Float32Array(uv), idx: new Uint32Array(idx) })
    }
    return out
}

const COLOURS = { clip: [0.9, 0.3, 0.3], glass: [0.4, 0.8, 1], sky: [0.5, 0.5, 1], solid: [0.9, 0.7, 0.2], spawns: [0.2, 1, 0.4], trigger: [0.8, 0.3, 1] }
const push = (m, key, arr) => { const l = m.get(key); if (l) for (const x of arr) l.push(x); else m.set(key, [...arr]) }

/** Convert one manifest. opts: { chunk: metres (default 32), overlays: bool (default true), metresPerUnit, cacheDir, texMax (px, 1024), texFormat (webp|jpg|png),
 *  texBudgetMb (256, 0 = none), texScale (repeats per metre, 0.5), companions (templates of the mesh manifest beside a tier one), pbrRoots, modelRoots,
 *  sourceRoot (base of relative roots), props (false = skip models) }. Returns null when the file is not a
 *  map manifest, else { glb (Buffer|null), layout, stats, findings }. stats = { tris, surfaces, materials, textured, untextured, untexturedTris,
 *  missingTextures: [names], spawns, hulls, triggers, chunks, bounds }. */
export function mapToGlb(manifestFile, opts = {}) {
    const dir = path.dirname(manifestFile)
    let j
    try { j = JSON.parse(readFileSync(manifestFile, 'utf8')) } catch { return null }
    let layout = manifestLayout(j)
    let blob
    if (!layout) {   // a definition: its world pack's manifest carries the geometry, else its boxes are the geometry
        const pack = worldPackManifest(manifestFile, j, opts.sourceRoot)
        if (pack) return mapToGlb(pack, opts)
        if (j?.world?.pack) return { glb: null, layout: '', stats: null, findings: [{ code: 'MAP_NO_WORLD', severity: 'error', msg: `world pack ${j.world.pack} not found beside the definition` }] }
        const bm = boxesMesh(j)
        if (!bm) return null
        j = bm.json; blob = bm.blob; layout = 'mesh'
    }
    const binName = j.bin?.file ?? path.basename(manifestFile).replace(/\.json$/i, '.bin')
    const binFile = path.join(dir, binName)
    if (!blob && !existsSync(binFile)) return { glb: null, layout, stats: null, findings: [{ code: 'MAP_NO_BIN', severity: 'error', msg: `geometry file ${binName} is missing` }] }
    blob ??= readFileSync(binFile)
    if (blob[0] === 0x1f && blob[1] === 0x8b) blob = gunzipSync(blob)
    const unit = Number(/\*\s*([0-9.]+)/.exec(String(j.units ?? ''))?.[1])
    const k = layout === 'mesh' ? 1 : (opts.metresPerUnit ?? (unit > 0 ? unit : DEFAULT_METRES_PER_UNIT))
    const chunk = opts.chunk ?? 32
    const texScale = Number(opts.texScale) > 0 ? Number(opts.texScale) : 0.5
    const comp = layout === 'mesh' ? { file: manifestFile, json: j } : findCompanion(manifestFile, opts.companions ?? [], opts.sourceRoot)
    const matIdx = comp && !opts.original ? materialIndex(comp, opts) : new Map()
    const surfaces = readSurfaces(j, blob, layout, k, dir, matIdx, texScale, opts.original ? { original: true, checker: opts.cacheDir ? checkerFile(opts.cacheDir) : null } : {})
    const imgs = new ImageSet({ cacheDir: opts.cacheDir, max: opts.texMax, format: opts.texFormat, budgetMb: opts.texBudgetMb })
    const wants = new Map()   // material key -> { a, n } image ids
    for (const s of surfaces) {
        if (s.skip) continue
        const key = matKey(s)
        if (!wants.has(key)) wants.set(key, { a: imgs.want(s.texture), n: imgs.want(s.normalMap) })
    }
    // props: load each distinct model once (its images join the batch), then convert everything
    const props = opts.props === false || !comp ? [] : (Array.isArray(comp.json.props) ? comp.json.props : [])
    // a prop is named by its stand-in; one the converter left without a stand-in keeps its source model path as its name
    const propId = (p) => String(p.stand_in || p.model || '')
    const models = new Map()
    for (const p of props) {
        const id = propId(p)
        if (models.has(id)) continue
        const file = p.stand_in ? modelFor(String(p.stand_in), comp, opts) : null
        models.set(id, file ? { file, m: loadGltf(file, imgs) } : { file: null, m: { error: p.stand_in ? 'no model file found' : 'no stand-in mapped for this source model' } })
    }
    imgs.process()
    const g = new Glb()
    const matIds = new Map()
    const matFor = (s) => {
        const key = matKey(s)
        let id = matIds.get(key)
        if (id === undefined) {
            const w = wants.get(key), a = w.a && imgs.out.get(w.a), nm = w.n && imgs.out.get(w.n)
            s.textured = !!a
            const pbr = { baseColorFactor: [...(s.colour?.slice(0, 3) ?? hashColour(s.material)), 1], metallicFactor: 0, roughnessFactor: 1 }
            const m = { name: s.material || 'material', doubleSided: true, pbrMetallicRoughness: pbr }
            if (a) { pbr.baseColorTexture = { index: g.texture(`${w.a}|${imgs.usedMax}`, a.bytes, a.mime) }; pbr.baseColorFactor = [1, 1, 1, 1] }
            if (a && nm) m.normalTexture = { index: g.texture(`${w.n}|${imgs.usedMax}`, nm.bytes, nm.mime) }
            if (s.translucent) m.alphaMode = 'BLEND'
            else if (s.alphaTest) { m.alphaMode = 'MASK'; m.alphaCutoff = 0.5 }
            id = g.material(m); matIds.set(key, id)
            matIds.set(`ok|${key}`, s.textured)
        }
        s.textured = matIds.get(`ok|${key}`)
        return id
    }
    const st = { tris: 0, surfaces: 0, materials: 0, textured: 0, untextured: 0, untexturedTris: 0, missingTextures: [], mappedMaterials: 0, spawns: 0, hulls: 0, triggers: 0, chunks: 0, bounds: null, props: 0, propsPlaced: 0, propsMissing: 0, missingModels: [], textureMb: imgs.gpuMb ?? 0, textureMax: imgs.usedMax ?? 0, imageError: imgs.error || '' }
    const noTex = new Set(), missing = new Set(), mats = new Set(), okMats = new Set()
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
    let world = 0
    const matList = new Map()
    let si = -1
    for (const s of surfaces) {
        si++
        if (s.skip) continue
        const tris = s.idx.length / 3
        st.surfaces++; st.tris += tris; mats.add(s.material)
        const mat = matFor(s)
        const ml = matList.get(s.material) ?? { name: s.material, tris: 0, surfaces: 0, textured: false, translucent: s.translucent, colour: s.colour ?? hashColour(s.material), albedo: s.texture ? path.basename(s.texture) : '', normal: s.normalMap ? path.basename(s.normalMap) : '' }
        ml.tris += tris; ml.surfaces++; ml.textured = ml.textured || !!s.textured; matList.set(s.material, ml)
        if (s.noTexture) { noTex.add(s.material); st.untextured++; st.untexturedTris += tris; missing.add(s.material) } else if (s.textured) { st.textured++; okMats.add(s.material) } else { st.untextured++; st.untexturedTris += tris; missing.add(s.material) }
        for (const c of chunkSurface(s, chunk)) { g.mesh(`world_${world++}_${(s.material || 'm').replace(/[^\w-]+/g, '_').slice(0, 40)}`, c.pos, c.nor, c.uv, c.idx, mat, { class: 'brush', kind: s.translucent ? 'translucent' : 'world', material: s.material || '', tris: c.idx.length / 3, textured: !!s.textured, surface: si, ...(Object.keys(s.raw).length ? { raw: s.raw } : {}) }); st.chunks++ }
        const b = bounds(s.pos)
        for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], b.min[i]); hi[i] = Math.max(hi[i], b.max[i]) }
    }
    st.materials = mats.size; st.mappedMaterials = okMats.size
    st.missingTextures = [...missing].sort()
    st.noTexture = [...noTex].sort()
    st.bounds = lo[0] === Infinity ? null : { min: lo.map((v) => +v.toFixed(3)), max: hi.map((v) => +v.toFixed(3)) }
    // props: instanced models, labelled boxes for the missing ones
    const missingIds = new Set(), tplOf = new Map(), box = { mat: -1 }
    const propList = new Map()
    props.forEach((p, i) => {
        const at = asVec(p.at, 1); if (!at) return
        st.props++
        const id = propId(p), M = models.get(id)
        const rot = [0, Math.sin(((Number(p.yaw) || 0) + 90) * Math.PI / 360), 0, Math.cos(((Number(p.yaw) || 0) + 90) * Math.PI / 360)]
        const safe = id.replace(/[^\w-]+/g, '_').slice(0, 40)
        const pl = propList.get(id) ?? { model: id, file: M?.file ? path.basename(M.file) : '', count: 0, placed: false, size: Number(p.size) || 0, reason: '' }
        pl.count++; propList.set(id, pl)
        const pex = (placed) => ({ class: 'prop', kind: slug(p.classname || p.kind || 'prop'), model: id, placed, ...(M?.file ? { file: path.basename(M.file) } : {}), size: Number(p.size) || 0, yaw: Number(p.yaw) || 0, scale: Number(p.scale) || 1, raw: rawOf(p, ['at']) })
        if (M?.m && !M.m.error) {
            if (!tplOf.has(id)) { try { tplOf.set(id, mergeInto(g, M.m, imgs)) } catch (e) { tplOf.set(id, null); M.m = { error: e.message } } }
        }
        const t = tplOf.get(id)
        if (t?.bounds) {
            const { min, max } = t.bounds, longest = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2])
            const fit = Number(p.size) > 0 && longest > 0.001 ? Number(p.size) / longest : 1, sc = (Number(p.scale) || 1) * fit
            const inner = g.node({ translation: [-(min[0] + max[0]) / 2, -min[1], -(min[2] + max[2]) / 2], children: instantiate(g, t.tpl) }, false)
            g.node({ name: `prop_${safe}_${i}`, translation: at, rotation: rot, scale: [sc, sc, sc], children: [inner], extras: pex(true) })
            st.propsPlaced++; propList.get(id).placed = true
            return
        }
        st.propsMissing++; missingIds.add(id || '(none)'); propList.get(id).reason = M?.m?.error ?? 'no model file found'
        if (box.mat < 0) box.mat = g.material({ name: 'missing_model', doubleSided: true, alphaMode: 'BLEND', pbrMetallicRoughness: { baseColorFactor: [1, 0.2, 0.7, 0.55], metallicFactor: 0, roughnessFactor: 1 } })
        const [w, h, d] = proxyBox(p), sc = Number(p.scale) || 1
        const n = g.mesh(`missing_${safe}_${i}`, new Float32Array(boxTriangles([-w / 2, 0, -d / 2], [w / 2, h, d / 2])), null, null, null, box.mat, { ...pex(false), label: id || '(no model)', reason: M?.m?.error ?? '' })
        Object.assign(g.json.nodes[n], { translation: at, rotation: rot, scale: [sc, sc, sc] })
    })
    st.missingModels = [...missingIds].sort()
    const spawns = readSpawns(j, k), triggers = readTriggers(j, k), hulls = readHulls(j, blob, layout, k)
    st.spawns = spawns.length; st.triggers = triggers.length; st.hulls = hulls.length
    if (opts.overlays !== false) {
        const overlay = (name, c, a) => g.material({ name, doubleSided: true, alphaMode: 'BLEND', pbrMetallicRoughness: { baseColorFactor: [...c, a], metallicFactor: 0, roughnessFactor: 1 } })
        const byKind = new Map()
        for (const h of hulls) push(byKind, h.kind, hullTriangles(h.points, h.planes))
        for (const [kind, t] of byKind) if (t.length) g.mesh(`collision_${kind}`, new Float32Array(t), null, null, null, overlay(`collision_${kind}`, COLOURS[kind] ?? COLOURS.solid, 0.35), { class: 'hull', kind, count: hulls.filter((h) => h.kind === kind).length, tris: t.length / 9 })
        const tk = new Map()
        for (const z of triggers) push(tk, z.kind, boxTriangles(z.min, z.max))
        for (const [kind, t] of tk) g.mesh(`trigger_${kind}`, new Float32Array(t), null, null, null, overlay(`trigger_${kind}`, COLOURS.trigger, 0.3), { class: 'trigger', kind, count: triggers.filter((z) => z.kind === kind).length })
        if (spawns.length) {
            const t = []
            for (const p of spawns) t.push(...boxTriangles([p.x - 0.3, p.y, p.z - 0.3], [p.x + 0.3, p.y + 1.8, p.z + 0.3]))
            g.mesh('entity_spawns', new Float32Array(t), null, null, null, overlay('entity_spawns', COLOURS.spawns, 0.8), { class: 'spawn', kind: 'spawns', count: spawns.length })
        }
    }
    const bb = (pts) => { const a = [Infinity, Infinity, Infinity], b = [-Infinity, -Infinity, -Infinity]; for (const p of pts) for (let i = 0; i < 3; i++) { a[i] = Math.min(a[i], p[i]); b[i] = Math.max(b[i], p[i]) } return pts.length ? { min: a.map((v) => +v.toFixed(3)), max: b.map((v) => +v.toFixed(3)) } : null }
    const rawTrig = []
    for (const [key, list] of [['zones', j.zones], ['volumes', j.volumes], ['respawn_volumes', j.respawn_volumes]]) if (Array.isArray(list)) for (const z of list) rawTrig.push({ list: key, raw: rawOf(z, ['min', 'max']) })
    const hullList = hulls.slice(0, 1500).map((h) => ({ kind: h.kind, points: h.points.length, ...(bb(h.points) ?? {}), ...(h.planes?.length ? { planes: h.planes.length } : {}) }))
    const ed = {
        info: mapInfo(j, comp),
        spawns: spawns.slice(0, 512),
        triggers: triggers.slice(0, 1500).map((z, i) => ({ kind: z.kind, min: z.min.map((v) => +v.toFixed(3)), max: z.max.map((v) => +v.toFixed(3)), raw: rawTrig.find((_, n) => n === i)?.raw ?? {} })),
        hulls: hullList,
        points: readPoints(j, comp, k).slice(0, 3000),
        props: [...propList.values()],
        materials: [...matList.values()].sort((a, b) => b.tris - a.tris),
        hullKinds: Object.fromEntries([...new Set(hulls.map((h) => h.kind))].map((kd) => [kd, hulls.filter((h) => h.kind === kd).length])),
    }
    g.json.scenes[0].extras = { map: { layout, spawns: spawns.slice(0, 256), bounds: st.bounds, stats: { ...st, missingTextures: st.missingTextures.length, missingModels: st.missingModels.length }, editor: ed } }
    return { glb: g.build(), layout, stats: st, findings: mapFindings(st) }
}

/** Findings from conversion stats: [{code, severity, msg}]. Budget keys: max_untextured_pct, require_spawns, require_collision. */
export function mapFindings(st, B = {}) {
    const F = [], add = (code, severity, msg) => F.push({ code, severity, msg })
    if (!st?.tris) { if (st?.hulls) add('MAP_HULLS_ONLY', 'warn', 'only collision hulls were converted, no drawn surfaces'); else add('MAP_NO_GEOMETRY', 'error', 'the map has no drawn triangles'); return F }
    const pct = (st.untexturedTris / st.tris) * 100
    if (B.max_untextured_pct != null && pct > B.max_untextured_pct) add('MAP_UNTEXTURED', 'warn', `${pct.toFixed(0)}% of triangles (${st.untextured} surfaces) have no texture file: ${st.missingTextures.slice(0, 6).join(', ')}${st.missingTextures.length > 6 ? ', ...' : ''}`)
    if (st.propsMissing > (B.max_missing_models ?? 0)) add('MAP_MODEL_MISSING', 'warn', `${st.propsMissing} props have no model (drawn as boxes): ${st.missingModels.slice(0, 6).join(', ')}${st.missingModels.length > 6 ? ', ...' : ''}`)
    if (st.imageError) add('MAP_TEXTURE_PIPELINE', 'info', `texture conversion: ${st.imageError}`)
    if (B.require_spawns && !st.spawns) add('MAP_NO_SPAWNS', 'error', 'the map lists no spawn points')
    if (B.require_collision && !st.hulls) add('MAP_NO_COLLISION', 'warn', 'the map has no collision hulls')
    return F
}
