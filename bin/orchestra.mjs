import { open } from '../lib/store.mjs'
import { dispatch } from '../lib/orchestra.mjs'
import { readFileSync } from 'node:fs'
try {
    const q = JSON.parse(readFileSync(0, 'utf8'))
    const ops =
        process.argv[2] === 'worker'
            ? ['claim', 'beat', 'finish']
            : ['list', 'output', 'save', 'plan', 'delegate', 'start', 'approve', 'cancel']
    if (!ops.includes(q.op)) throw Error('Invalid operation')
    console.log(JSON.stringify(dispatch(open(), q)))
} catch (e) {
    console.error(e.message)
    process.exitCode = 1
}
