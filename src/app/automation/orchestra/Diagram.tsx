import { useEffect, useRef } from 'react'
import styles from './studio.module.css'

type Node = { name: string; agent: string; after: string[]; approval: boolean; when: string }
type Agent = { name: string; runtime: string; model: string }

export function Diagram({
    steps,
    agents,
    selected,
    select,
}: {
    steps: Node[]
    agents: Agent[]
    selected: number
    select: (index: number) => void
}) {
    const canvas = useRef<HTMLCanvasElement>(null)
    const levels: number[] = []
    const columns: number[][] = []
    steps.forEach((s, i) => {
        const parents = s.after.map((d) => steps.findIndex((x, j) => j < i && x.name === d))
        const level = Math.max(0, ...parents.map((j) => (levels[j] ?? -1) + 1))
        levels.push(level)
        columns[level] ??= []
        columns[level].push(i)
    })
    useEffect(() => {
        const surface = canvas.current
        const board = surface?.parentElement
        if (!surface || !board) return
        const draw = () => {
            const ctx = surface.getContext('2d')
            if (!ctx) return
            const rect = board.getBoundingClientRect()
            const scale = window.devicePixelRatio
            surface.width = rect.width * scale
            surface.height = rect.height * scale
            ctx.scale(scale, scale)
            const vertical = getComputedStyle(board).flexDirection === 'column'
            if (vertical) {
                ctx.translate(rect.width, 0)
                ctx.rotate(Math.PI / 2)
            }
            const nodes = Array.from(board.querySelectorAll('button[data-step]'))
            const bounds = new Map(nodes.map((n) => [Number(n.getAttribute('data-step')), n.getBoundingClientRect()]))
            steps.forEach((s, i) => {
                const target = bounds.get(i)
                if (!target) return
                for (const d of s.after) {
                    const j = steps.findIndex((x, k) => k < i && x.name === d)
                    const source = bounds.get(j)
                    if (!source) continue
                    const x = vertical ? source.bottom - rect.top : source.right - rect.left
                    const y = vertical
                        ? rect.right - source.left - source.width / 2
                        : source.top + source.height / 2 - rect.top
                    const end = vertical ? target.top - rect.top : target.left - rect.left
                    const to = vertical
                        ? rect.right - target.left - target.width / 2
                        : target.top + target.height / 2 - rect.top
                    const bend = Math.min(48, (end - x) / 2)
                    ctx.strokeStyle = i === selected || j === selected ? '#a6a1ff' : '#53607c'
                    ctx.lineWidth = 1.7
                    ctx.setLineDash(s.when === 'success' ? [] : [5, 4])
                    ctx.beginPath()
                    ctx.moveTo(x, y)
                    ctx.bezierCurveTo(x + bend, y, end - bend, to, end, to)
                    ctx.stroke()
                    ctx.setLineDash([])
                    ctx.beginPath()
                    ctx.moveTo(end - 7, to - 4)
                    ctx.lineTo(end - 1, to)
                    ctx.lineTo(end - 7, to + 4)
                    ctx.stroke()
                }
            })
        }
        const selectedNode = board.querySelector<HTMLElement>('button[data-step="' + selected + '"]')
        const viewport = board.parentElement
        if (viewport && selectedNode) {
            const left = selectedNode.offsetLeft
            const right = left + selectedNode.offsetWidth
            if (left < viewport.scrollLeft || right > viewport.scrollLeft + viewport.clientWidth) {
                viewport.scrollLeft = left - (viewport.clientWidth - selectedNode.offsetWidth) / 2
            }
        }
        const observer = new ResizeObserver(draw)
        observer.observe(board)
        draw()
        return () => observer.disconnect()
    }, [steps, selected])
    return (
        <div className={styles.viewport}>
            <div className={styles.board} data-compact={columns.length >= 3}>
                <canvas ref={canvas} aria-hidden />
                {columns.map((indices, level) => (
                    <div key={level} className={styles.column}>
                        {indices.map((i) => {
                            const s = steps[i]
                            const a = agents.find((x) => x.name === s.agent)
                            return (
                                <button key={i} data-step={i} aria-pressed={i === selected} onClick={() => select(i)}>
                                    <span className={styles.nodeTitle}>
                                        <i data-runtime={a?.runtime} />
                                        {s.name || 'Untitled step'}
                                    </span>
                                    <span>
                                        {s.agent} · {a?.model || 'Choose model'}
                                    </span>
                                    {(s.approval || s.when !== 'success') && (
                                        <small>
                                            {[s.approval && 'Approval', s.when !== 'success' && s.when]
                                                .filter(Boolean)
                                                .join(' · ')}
                                        </small>
                                    )}
                                </button>
                            )
                        })}
                    </div>
                ))}
                {!steps.length && <span>Add a step to build your workflow.</span>}
            </div>
        </div>
    )
}
