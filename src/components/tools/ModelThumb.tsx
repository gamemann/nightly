"use client"
import { useEffect, useRef, useState } from "react"

// One small picture per model. A page has up to 100 of them and a browser allows few WebGL contexts, so all share one
// offscreen renderer and draw one at a time.
const done = new Map<string, Promise<string>>()
let queue: Promise<unknown> = Promise.resolve()
let kit: Promise<Awaited<ReturnType<typeof makeKit>>> | null = null

async function makeKit() {
    const THREE = await import("three")
    const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js")
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
    renderer.setSize(160, 160)
    const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000)
    return { THREE, loader: new GLTFLoader(), renderer, camera }
}

async function draw(url: string) {
    const { THREE, loader, renderer, camera } = await (kit ??= makeKit())
    const { scene: model } = await loader.loadAsync(url)
    const scene = new THREE.Scene()
    scene.background = new THREE.Color(0x15161a)
    const sun = new THREE.DirectionalLight(0xffffff, 2)
    sun.position.set(3, 5, 4)
    scene.add(new THREE.HemisphereLight(0xffffff, 0x444455, 1.6), sun, model)
    const sphere = new THREE.Box3().setFromObject(model).getBoundingSphere(new THREE.Sphere())
    const size = Math.max(sphere.radius * 2, 0.001)
    camera.near = size / 1000
    camera.far = size * 100
    camera.position.copy(sphere.center).add(new THREE.Vector3(1, 0.6, 1).normalize().multiplyScalar(size * 1.3))
    camera.lookAt(sphere.center)
    camera.updateProjectionMatrix()
    renderer.render(scene, camera)
    const out = renderer.domElement.toDataURL("image/png")
    model.traverse((o) => {
        const m = o as import("three").Mesh
        m.geometry?.dispose()
        for (const mat of m.material ? [m.material].flat() : []) {
            for (const v of Object.values(mat)) if (v instanceof THREE.Texture) v.dispose()
            mat.dispose()
        }
    })
    return out
}

function thumb(url: string) {
    let p = done.get(url)
    if (!p) {
        p = queue.then(() => draw(url))
        queue = p.catch(() => {})
        p.catch(() => done.delete(url))
        done.set(url, p)
    }
    return p
}

/** A still picture of the GLB at `url`, drawn when it first scrolls near the screen. */
export function ModelThumb({ url, className }: { url: string; className: string }) {
    const host = useRef<HTMLSpanElement | null>(null)
    const [state, setState] = useState<{ url: string; src: string | null }>()
    useEffect(() => {
        const el = host.current
        if (!el) return
        let dead = false
        const io = new IntersectionObserver(([e]) => {
            if (!e?.isIntersecting) return
            io.disconnect()
            thumb(url).then((src) => !dead && setState({ url, src }), () => !dead && setState({ url, src: null }))
        }, { rootMargin: "200px" })
        io.observe(el)
        return () => { dead = true; io.disconnect() }
    }, [url])
    const now = state?.url === url ? state : undefined
    return (
        <span ref={host} className={`${className} grid place-items-center overflow-hidden bg-[#15161a] text-center text-[9px] leading-tight text-muted`}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {now?.src ? <img src={now.src} alt="" className="size-full object-cover" /> : now ? "no preview" : "…"}
        </span>
    )
}
