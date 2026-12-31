'use client'
import { ModelViewer } from '~/components/ModelViewer'

/** One prop on its own, orbit only. */
export function MapPropPreview({ url }: { url: string }) {
    return <div className="h-[50vh]"><ModelViewer url={url} pins={[]} selected={null} onPlace={() => {}} onSelect={() => {}} hint="drag to orbit · wheel to zoom · right-drag to pan" /></div>
}
