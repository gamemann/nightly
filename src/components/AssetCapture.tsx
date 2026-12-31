"use client"
import { useState } from "react"

export type Captures = { game: string; capturedAt: string; build?: string; stale: boolean; clips: { name: string; frames: number; fps: number; peakDb: number | null }[]; skipped: Record<string, string> }

/** The view model as the game draws it: one video per clip, recorded from the player's camera with that weapon's sounds. */
export function AssetCapture({ captures, urls }: { captures: Captures; urls: string[] }) {
    const [i, setI] = useState(0)
    const clip = captures.clips[i] ?? captures.clips[0]
    const skipped = Object.entries(captures.skipped)
    return (
        <div data-testid="capture">
            <div className="mb-2 flex flex-wrap items-center gap-1 text-[12px]">
                {captures.clips.map((c, n) => <button key={c.name} onClick={() => setI(n)} data-testid={`clip-${c.name}`} className={`rounded border px-2 py-0.5 ${n === i ? "border-sky-300 text-sky-300" : "border-line text-muted"}`}>{c.name.replaceAll("_", " ")}</button>)}
            </div>
            <video key={urls[i]} src={urls[i]} controls autoPlay loop playsInline className="w-full rounded-lg border border-line bg-black" />
            <div className="mt-1 text-[11px] text-muted">
                captured in {captures.game} <span data-testid="capture-build">{captures.build || "(unknown build)"}</span>, {captures.capturedAt.slice(0, 16).replace("T", " ")}
                {clip && `, ${(clip.frames / clip.fps).toFixed(1)} s${clip.peakDb == null || clip.peakDb <= -80 ? ", silent" : ""}`}
                {captures.stale && <span className="text-amber-300"> (the weapon changed since this capture)</span>}
            </div>
            {!!skipped.length && <div className="mt-1 text-[11px] text-muted">not captured: {skipped.map(([k, why]) => `${k} (${why})`).join(", ")}</div>}
        </div>
    )
}
