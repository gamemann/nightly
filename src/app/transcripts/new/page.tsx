import { NewChat } from '~/components/transcripts/NewChat'
import { guard } from '~/server/pageGuard'

export default async function NewTranscriptPage() {
    const no = await guard(['transcripts.run','transcripts.view'])
    if (no) return no
    return <NewChat />
}
