// CLOSE GATE: a defect somebody saw in game footage is fixed when a new capture of the shipped build shows it, not when a lab frame or a
// suite does. Items whose key matches the setting captureCloseKeys need one note with both lines before they can be `done`:
//   Capture: <file, link or review key of the new footage>
//   Packs: <name@version, ...>          the released packs or build that capture ran
// wontfix, review and every other status stay free.
export const CAPTURE_KEYS = '(^|-)footage-'

/** Does one note name both the capture and the shipped versions? */
export const hasCapture = (body) => /^[\s>*-]*capture:[ \t]*\S/im.test(body) && /^[\s>*-]*(packs?|build):.*\S@v?\d/im.test(body)

/** Throws when item `key` may not be closed as done yet. `pattern`: the setting; null = the default, 'off' = no gate. */
export function mayClose(key, notes, pattern) {
    const p = pattern == null || pattern === '' ? CAPTURE_KEYS : pattern
    if (p === 'off') return
    let re
    try { re = new RegExp(p, 'i') } catch (e) { throw new Error(`setting captureCloseKeys: bad regex ${p}: ${e.message}`) }
    if (!re.test(key) || notes.some((n) => hasCapture(n.body))) return
    throw new Error(`${key} comes from game footage, so done needs a new capture of the shipped build. Add one note with both lines, then set done:\n` +
        `  Capture: <file, link or review key>\n  Packs: <name@version, ...>\n(status review is free; setting captureCloseKeys, off = no gate)`)
}
