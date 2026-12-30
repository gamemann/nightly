import { ClientTabs } from '~/components/shell/ClientTabs'
import { ASSET_TABS } from '~/lib/nav'

/** The Asset Manager: assets, RSI findings, reviews/QA and content share one tab strip. */
export default function AssetManagerLayout({ children }: { children: React.ReactNode }) {
    return <><div className="mx-auto max-w-6xl px-6 pt-2 max-md:px-4"><ClientTabs tabs={ASSET_TABS} label="Asset tools" /></div>{children}</>
}
