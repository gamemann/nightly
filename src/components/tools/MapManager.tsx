'use client'
import Link from 'next/link'
import { useState, type ReactNode } from 'react'
import { MapsHeader } from './MapsHeader'
import { RecentUploads, UploadPanel } from './UploadPanel'

/** The Map Manager: map upload (GameSpice map json + bin, BSP, VMF, Quake .map, glb, obj) above the map list (`children`); a row opens the 3D fly-cam viewer. */
export function MapManager({ projectSlug, children }: { projectSlug?: string; children?: ReactNode }) {
    const [open, setOpen] = useState(false)
    return (
        <div>
            <MapsHeader active="/tools/maps" tabs={!projectSlug}
                sub={projectSlug ? <span className="ml-2 text-[12px] font-normal text-muted">{projectSlug}</span> : null}
                actions={<div className="flex flex-wrap gap-2"><Link className="btn" href="/tools/map-converter">Convert a map</Link><button className="btn-primary btn" onClick={() => setOpen(!open)}>{open ? 'Hide upload' : 'Upload map'}</button></div>} />
            {open && <div className="mt-3 max-w-6xl px-6 max-md:px-4"><UploadPanel projectSlug={projectSlug} fixedType="map" title="Upload a map (a GameSpice .json needs its .bin too: drop both)" /><RecentUploads type="map" /></div>}
            {children}
        </div>
    )
}
