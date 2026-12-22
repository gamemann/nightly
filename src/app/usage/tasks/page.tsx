import { TaskTime } from '~/components/usage/TaskTime'
import { guard } from '~/server/pageGuard'

export default async function TaskTimePage() {
    const no = await guard('usage.view')
    if (no) return no
    return <TaskTime />
}
