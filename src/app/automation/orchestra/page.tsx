import { guard } from '~/server/pageGuard'
import Studio from './Studio'
export default async function Page() {
    return (await guard('admin.orchestra')) ?? <Studio />
}
