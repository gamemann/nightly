// Cuts one material image or one prop out of a map GLB, for the side-by-side previews of Maps > Mappings.
import { imageBytes, mimeOf, readModel } from './glb.mjs'

const lower = (s) => String(s ?? '').toLowerCase()

/** The base colour image of the material called `name`: { bytes, mime }, { color: [r,g,b,a] } when it has none, or null. */
export function materialImage(file, name) {
    const m = readModel(file)
    const mat = (m.json.materials ?? []).find((x) => lower(x.name) === lower(name))
    if (!mat) return null
    const tex = mat.pbrMetallicRoughness?.baseColorTexture?.index
    const bytes = tex == null ? null : imageBytes(m, m.json.textures?.[tex]?.source)
    if (bytes) return { bytes, mime: mimeOf(bytes) }
    return { color: mat.pbrMetallicRoughness?.baseColorFactor ?? [1, 1, 1, 1] }
}

/** True when the node is a prop of this source model (the original side) or of this stand-in (the converted side). */
export const propMatch = (side, name) => (n) => n.extras?.class === 'prop' &&
    lower(side === 'original' ? n.extras.raw?.model ?? n.extras.model : n.extras.model) === lower(name)

/** A GLB holding only the first matching node with a mesh (and its children), moved to the origin; null when none. */
export function sliceProp(file, match) {
    const m = readModel(file)
    const { json, bin } = m
    const nodes = json.nodes ?? []
    const hasMesh = (i) => nodes[i].mesh != null || (nodes[i].children ?? []).some(hasMesh)
    const root = nodes.findIndex((n, i) => match(n) && hasMesh(i))
    if (root < 0 || !bin) return null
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
        return { ...(t.source != null ? { source: image(t.source) } : {}), ...(t.sampler != null ? { sampler: once(`s${t.sampler}`, out.samplers, () => json.samplers[t.sampler]) } : {}) }
    })
    const ref = (r) => (r ? { ...r, index: texture(r.index) } : undefined)
    const material = (i) => once(`m${i}`, out.materials, () => {
        const { extensions: _, pbrMetallicRoughness: p, ...x } = json.materials[i]
        return {
            ...x,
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
    const body = Buffer.concat(chunks)
    out.buffers = [{ byteLength: body.length }]
    return pack(out, body)
}

function pack(json, bin) {
    const pad = (b, fill) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4, fill)])
    const j = pad(Buffer.from(JSON.stringify(json)), 0x20), b = pad(bin, 0)
    const head = (len, type) => { const h = Buffer.alloc(8); h.writeUInt32LE(len, 0); h.writeUInt32LE(type, 4); return h }
    const top = Buffer.alloc(12)
    top.writeUInt32LE(0x46546c67, 0); top.writeUInt32LE(2, 4); top.writeUInt32LE(12 + 8 + j.length + 8 + b.length, 8)
    return Buffer.concat([top, head(j.length, 0x4e4f534a), j, head(b.length, 0x004e4942), b])
}
