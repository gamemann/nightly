import { guard } from '~/server/pageGuard'

export default async function Conversations() {
    return await guard('transcripts.view')
}
