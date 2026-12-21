// Parts of `nightly brief`: items that sit in review. Read only.
import * as S from './store.mjs'

export const DEFAULT_REVIEW_AGE_DAYS = 7
const DAY = 86_400_000

/** Setting reviewAgeDays: an item untouched in review for this many days is aged (0 = off). */
export function reviewAgeDays(db) {
    const v = S.getSetting(db, 'reviewAgeDays'), n = Number(v)
    return v === null || v === '' || !Number.isFinite(n) || n < 0 ? DEFAULT_REVIEW_AGE_DAYS : n
}

/** Split the review items: aged ones oldest first with `days`, the others in their given order. Closes nothing. */
export function splitReview(items, limit, now = Date.now()) {
    const all = items.map((it) => ({ ...it, days: Math.floor((now - Date.parse(it.updatedAt)) / DAY) }))
    const aged = limit ? all.filter((it) => it.days >= limit).sort((a, b) => b.days - a.days) : []
    return { aged, fresh: all.filter((it) => !aged.includes(it)) }
}
