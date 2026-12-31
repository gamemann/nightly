// Owner / user ratings of assets, 1-100. Kept by (pack, weaponId), not row id, so a rescan or a new audit never loses one.
/** SQL: the mean of each user's newest rating of the asset row `t` (NULL when nobody rated it). */
export const ratingSql = (t) => `(SELECT ROUND(AVG(rating)) FROM AssetRating WHERE id IN (SELECT MAX(id) FROM AssetRating a WHERE a.pack = ${t}.pack AND a.weaponId = ${t}.weaponId GROUP BY a.userId))`

export function validRating(v) {
    const n = Number(v)
    if (!Number.isInteger(n) || n < 1 || n > 100) throw new Error(`a rating is a whole number from 1 to 100, not ${v}`)
    return n
}

export function addRating(db, { pack, weaponId, rating, note = '', userId = 0, userName = '' }) {
    const n = validRating(rating)
    db.prepare('INSERT INTO AssetRating (pack, weaponId, userId, userName, rating, note, at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(pack, weaponId, userId, userName, n, String(note).slice(0, 2000), new Date().toISOString())
    return n
}

export const ratingsOf = (db, pack, weaponId) => db.prepare('SELECT userId, userName, rating, note, at FROM AssetRating WHERE pack = ? AND weaponId = ? ORDER BY id DESC').all(pack, weaponId)

/** Every rated asset, lowest first. */
export const rated = (db) => db.prepare(`SELECT DISTINCT r.pack, r.weaponId, ${ratingSql('r')} AS rating FROM AssetRating r ORDER BY rating, r.pack, r.weaponId`).all()
