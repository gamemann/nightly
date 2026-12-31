import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { readModel } from './glb.mjs'
import { materialImage, propMatch, sliceProp } from './map-glb-slice.mjs'

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), Buffer.alloc(24, 1)])

test('cuts one prop and one material image out of a map GLB', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'slice-'))
    try {
        const pos = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer)
        const json = {
            asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 1] }],
            buffers: [{ byteLength: pos.length + png.length }],
            bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pos.length }, { buffer: 0, byteOffset: pos.length, byteLength: png.length }],
            accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
            images: [{ bufferView: 1, mimeType: 'image/png' }], textures: [{ source: 0 }],
            materials: [{ name: 'Wood/Crate', pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }, { name: 'flat', pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1] } }],
            meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
            nodes: [
                { name: 'other' },
                { name: 'p', translation: [5, 0, 0], children: [2], extras: { class: 'prop', model: 'lib/orig/a', raw: { model: 'models/a.mdl' } } },
                { mesh: 0 },
            ],
        }
        const j = Buffer.from(JSON.stringify(json).padEnd(Math.ceil(JSON.stringify(json).length / 4) * 4))
        const body = Buffer.concat([pos, png])
        const head = (a, b) => { const h = Buffer.alloc(8); h.writeUInt32LE(a, 0); h.writeUInt32LE(b, 4); return h }
        const file = path.join(dir, 'm.glb')
        writeFileSync(file, Buffer.concat([head(0x46546c67, 2), Buffer.alloc(4), head(j.length, 0x4e4f534a), j, head(body.length, 0x004e4942), body]))

        assert.deepEqual(materialImage(file, 'wood/crate').bytes, png)
        assert.deepEqual(materialImage(file, 'flat'), { color: [1, 0, 0, 1] })
        assert.equal(materialImage(file, 'none'), null)
        assert.equal(sliceProp(file, propMatch('original', 'models/b.mdl')), null)
        const cut = path.join(dir, 'cut.glb')
        writeFileSync(cut, sliceProp(file, propMatch('original', 'models/A.mdl')))
        const m = readModel(cut)
        assert.equal(m.json.nodes.length, 2)
        assert.equal(m.json.nodes[0].translation, undefined)
        assert.equal(m.json.meshes.length, 1)
        assert.deepEqual(materialImage(cut, 'Wood/Crate').bytes, png)
    } finally { rmSync(dir, { recursive: true, force: true }) }
})
