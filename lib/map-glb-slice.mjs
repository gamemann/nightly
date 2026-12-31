// Cuts one material image or one prop out of a map GLB, for the side-by-side previews of Maps > Mappings.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { imageBytes, mimeOf, readModel } from './glb.mjs'

/** The image of a texture; a WebP texture names it in its extension. */
const sourceOf = (t) => t?.source ?? t?.extensions?.EXT_texture_webp?.source
const lower = (s) => String(s ?? '').toLowerCase()

/** The base colour image of the material called `name`: { bytes, mime }, { color: [r,g,b,a] } when it has none, or null. */
export function materialImage(file, name) {
    const m = readModel(file)
    const mat = (m.json.materials ?? []).find((x) => lower(x.name) === lower(name))
    if (!mat) return null
    const tex = mat.pbrMetallicRoughness?.baseColorTexture?.index
    const bytes = tex == null ? null : imageBytes(m, sourceOf(m.json.textures?.[tex]))
    if (bytes) return { bytes, mime: mimeOf(bytes) }
    return { color: mat.pbrMetallicRoughness?.baseColorFactor ?? [1, 1, 1, 1] }
}

/** True when the node is a prop of this source model (the original side) or of this stand-in (the converted side, where a prop with
 *  `placed: false` kept its original geometry or has none). */
export const propMatch = (side, name) => (n) => n.extras?.class === 'prop' && (side === 'original' || n.extras.placed !== false) &&
    lower(side === 'original' ? n.extras.raw?.model ?? n.extras.model : n.extras.model) === lower(name)

/** A GLB holding only the first matching node with a mesh (and its children), moved to the origin; null when none. */
export function sliceProp(file, match) {
    const m = readModel(file)
    const { json, bin } = m
    const nodes = json.nodes ?? []
    const hasMesh = (i) => nodes[i].mesh != null || (nodes[i].children ?? []).some(hasMesh)
    const root = nodes.findIndex((n, i) => match(n) && hasMesh(i))
    if (root < 0 || !bin || (json.extensionsRequired ?? []).some((x) => /draco|meshopt/i.test(x))) return null
    const out = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [], meshes: [], accessors: [], bufferViews: [], materials: [], textures: [], images: [], samplers: [] }
    const chunks = []
    let size = 0
    const view = (bytes, extra = {}) => {
        const pad = (4 - (size % 4)) % 4
        if (pad) { chunks.push(Buffer.alloc(pad)); size += pad }
        out.bufferViews.push({ buffer: 0, byteOffset: size, byteLength: bytes.length, ...extra })
        chunks.push(bytes)
        size += bytes.length
        return out.bufferViews.length - 1
    }
    const seen = new Map()
    const once = (key, list, make) => {
        if (!seen.has(key)) { const v = make(); list.push(v); seen.set(key, list.length - 1) }
        return seen.get(key)
    }
    const bufferView = (i) => {
        const bv = json.bufferViews[i]
        if (!seen.has(`v${i}`)) seen.set(`v${i}`, view(bin.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength), { ...(bv.byteStride ? { byteStride: bv.byteStride } : {}), ...(bv.target ? { target: bv.target } : {}) }))
        return seen.get(`v${i}`)
    }
    const accessor = (i) => once(`a${i}`, out.accessors, () => { const a = json.accessors[i]; return { ...a, ...(a.bufferView != null ? { bufferView: bufferView(a.bufferView) } : {}) } })
    const image = (i) => once(`i${i}`, out.images, () => {
        const bytes = imageBytes(m, i) ?? Buffer.alloc(0)
        return { mimeType: mimeOf(bytes), bufferView: view(bytes) }
    })
    const texture = (i) => once(`t${i}`, out.textures, () => {
        const t = json.textures[i]
        return { ...(sourceOf(t) != null ? { source: image(sourceOf(t)) } : {}), ...(t.sampler != null ? { sampler: once(`s${t.sampler}`, out.samplers, () => json.samplers[t.sampler]) } : {}) }
    })
    const ref = (r) => (r ? { ...r, index: texture(r.index) } : undefined)
    const material = (i) => once(`m${i}`, out.materials, () => {
        const { extensions, pbrMetallicRoughness: p, ...x } = json.materials[i]
        // an extension with its own textures would point at the wrong ones here
        const ext = Object.entries(extensions ?? {}).filter(([, v]) => !JSON.stringify(v).includes('"index"'))
        return {
            ...x,
            ...(ext.length ? { extensions: Object.fromEntries(ext) } : {}),
            ...(p ? { pbrMetallicRoughness: { ...p, baseColorTexture: ref(p.baseColorTexture), metallicRoughnessTexture: ref(p.metallicRoughnessTexture) } } : {}),
            normalTexture: ref(x.normalTexture), emissiveTexture: ref(x.emissiveTexture), occlusionTexture: ref(x.occlusionTexture),
        }
    })
    const mesh = (i) => once(`g${i}`, out.meshes, () => ({
        ...json.meshes[i],
        primitives: json.meshes[i].primitives.map((p) => ({
            ...p,
            attributes: Object.fromEntries(Object.entries(p.attributes).map(([k, v]) => [k, accessor(v)])),
            ...(p.indices != null ? { indices: accessor(p.indices) } : {}),
            ...(p.material != null ? { material: material(p.material) } : {}),
        })),
    }))
    const node = (i, isRoot) => {
        const { children, mesh: g, translation, rotation, matrix, extensions: _, skin: __, ...x } = nodes[i]
        const n = { ...x, ...(isRoot ? {} : { translation, rotation, matrix }) }
        const at = out.nodes.push(n) - 1
        if (g != null) n.mesh = mesh(g)
        if (children?.length) n.children = children.map((c) => node(c, false))
        return at
    }
    node(root, true)
    for (const k of ['materials', 'textures', 'images', 'samplers']) if (!out[k].length) delete out[k]
    const used = (json.extensionsUsed ?? []).filter((x) => x !== 'EXT_texture_webp')
    if (used.length) out.extensionsUsed = used
    const body = Buffer.concat(chunks)
    out.buffers = [{ byteLength: body.length }]
    return pack(out, body)
}

/** A .glb or .gltf with its buffers and image files put into one GLB, so the panel can serve it as a single file. */
export function packGlb(file) {
    const { json, bin, dir } = readModel(file)
    const load = (uri) => {
        if (uri.startsWith('data:')) return Buffer.from(uri.slice(uri.indexOf(',') + 1), 'base64')
        const f = path.resolve(dir, decodeURIComponent(uri))
        if (!f.startsWith(path.resolve(dir) + path.sep)) throw new Error(`${path.basename(file)} names a file outside its folder`)
        return readFileSync(f)
    }
    const chunks = [], starts = []
    let size = 0
    const add = (b) => {
        const pad = (4 - (size % 4)) % 4
        chunks.push(Buffer.alloc(pad), b)
        size += pad + b.length
        return size - b.length
    }
    for (const b of json.buffers ?? []) {
        const bytes = b.uri ? load(b.uri) : bin
        if (!bytes) throw new Error(`${path.basename(file)} has no geometry`)
        starts.push(add(bytes))
    }
    for (const v of json.bufferViews ?? []) { v.byteOffset = starts[v.buffer ?? 0] + (v.byteOffset ?? 0); v.buffer = 0 }
    for (const im of json.images ?? []) {
        if (!im.uri) continue
        const bytes = load(im.uri)
        json.bufferViews = [...(json.bufferViews ?? []), { buffer: 0, byteOffset: add(bytes), byteLength: bytes.length }]
        im.bufferView = json.bufferViews.length - 1
        im.mimeType = mimeOf(bytes)
        delete im.uri
    }
    const body = Buffer.concat(chunks)
    json.buffers = [{ byteLength: body.length }]
    return pack(json, body)
}

function pack(json, bin) {
    const pad = (b, fill) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4, fill)])
    const j = pad(Buffer.from(JSON.stringify(json)), 0x20), b = pad(bin, 0)
    const head = (len, type) => { const h = Buffer.alloc(8); h.writeUInt32LE(len, 0); h.writeUInt32LE(type, 4); return h }
    const top = Buffer.alloc(12)
    top.writeUInt32LE(0x46546c67, 0); top.writeUInt32LE(2, 4); top.writeUInt32LE(12 + 8 + j.length + 8 + b.length, 8)
    return Buffer.concat([top, head(j.length, 0x4e4f534a), j, head(b.length, 0x004e4942), b])
}
