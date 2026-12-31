"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { api } from "~/trpc/react"

export type Rating = { userId: number; userName: string; rating: number; note: string; at: string }

/** The newest rating of each user, and the mean shown beside the judge's badge. */
export function newest(ratings: Rating[]) {
    const seen = new Map<string, Rating>()
    for (const r of ratings) if (!seen.has(`${r.userId}:${r.userName}`)) seen.set(`${r.userId}:${r.userName}`, r)
    const all = [...seen.values()]
    return all.length ? Math.round(all.reduce((s, r) => s + r.rating, 0) / all.length) : null
}

export const ratingCls = (n: number) => (n >= 70 ? "bg-emerald-400/15 text-emerald-300" : n >= 40 ? "bg-amber-400/15 text-amber-300" : "bg-red-400/15 text-red-300")

export function RatingBadge({ rating }: { rating: number | null }) {
    return rating == null ? null : <span className={`rounded px-1.5 tabular-nums ${ratingCls(rating)}`} title="people's rating, 1-100">rated {rating}</span>
}

/** A 1-100 slider with an optional note; saving adds to the history below it. */
export function AssetRating({ id, ratings, viewerId }: { id: number; ratings: Rating[]; viewerId: number }) {
    const router = useRouter()
    const [value, setValue] = useState(ratings.find((r) => r.userId === viewerId)?.rating ?? 50)
    const [note, setNote] = useState("")
    const rate = api.assets.rate.useMutation({ onSuccess: () => { setNote(""); router.refresh() } })
    return (
        <div className="mt-3 rounded border border-line p-2 text-[12px]" data-testid="asset-rating">
            <div className="flex flex-wrap items-center gap-3">
                <span className="text-dim">Your rating</span>
                <input type="range" min={1} max={100} value={value} onChange={(e) => setValue(Number(e.target.value))} aria-label="rating from 1 to 100" data-testid="rating-slider" className="w-64" />
                <span className={`w-9 rounded px-1.5 text-center tabular-nums ${ratingCls(value)}`}>{value}</span>
                <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} placeholder="note (optional)" className="min-w-40 flex-1 rounded border border-line bg-transparent px-2 py-0.5" />
                <button onClick={() => rate.mutate({ id, rating: value, note })} disabled={rate.isPending} data-testid="rating-save" className="rounded border border-sky-400 px-2 py-0.5 text-sky-300">Save</button>
                {rate.error && <span className="text-red-300">{rate.error.message}</span>}
            </div>
            {!!ratings.length && (
                <ul className="mt-2 space-y-0.5 text-muted">
                    {ratings.slice(0, 8).map((r, i) => <li key={i}>{r.at.slice(0, 16).replace("T", " ")} <span className="tabular-nums">{r.rating}</span> {r.userName}{r.note && ` - ${r.note}`}</li>)}
                </ul>
            )}
        </div>
    )
}
