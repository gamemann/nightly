import type { ReactNode } from "react"
import { LinkTabs } from "~/components/shell/ui"

/** The head of the Maps pages. Title, tabs and page content share one left edge (px-6). */
export function MapsHeader({ active, sub, actions, tabs = true }: { active: string; sub?: ReactNode; actions?: ReactNode; tabs?: boolean }) {
    return (
        <header>
            <div className="flex flex-wrap items-center justify-between gap-3 px-6 pt-5 max-md:px-4">
                <h1 className="font-semibold tracking-tight">Maps{sub}</h1>
                {actions}
            </div>
            {tabs && <LinkTabs tabs={[["/tools/maps", "Maps"], ["/tools/maps/mappings", "Mappings"]]} active={active} />}
        </header>
    )
}
