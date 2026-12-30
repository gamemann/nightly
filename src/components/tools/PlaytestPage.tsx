'use client'
import { Page } from '~/components/ui/Page'
import { PlaytestPanel } from './PlaytestPanel'


export function PlaytestPage({ game }: { game?: string }) {
    return <Page title="Playtests" hint="Start a bot playtest and track its linked performance runs."><PlaytestPanel project={game} playtestFeed /></Page>
}
