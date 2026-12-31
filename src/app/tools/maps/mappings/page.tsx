import Link from "next/link"
import { MapPropPreview } from "~/components/tools/MapPropPreview"
import { MapsHeader } from "~/components/tools/MapsHeader"
import { ModelThumb } from "~/components/tools/ModelThumb"
import { allowed } from "~/lib/nav"
import { getViewer } from "~/server/auth"
import { group, groups, packs, PAGE, pageNo, panelRows, panelRowsFor, usedBy, type Filter, type Group, type Key } from "~/server/mapMappings"
import { guard } from "~/server/pageGuard"
import { EDIT_KIND_OF, EDIT_KINDS, LICENCES, SCOPES, USE_KINDS } from "../../../../../lib/map-mappings.mjs"

export const dynamic = "force-dynamic"

const BASE = "/tools/maps/mappings"
const CELL = "px-3 py-2 align-middle"
type Params = Record<string, string | string[] | undefined>
const one = (p: Params, k: string) => { const v = p[k]; return (Array.isArray(v) ? v[0] : v) ?? "" }
const query = (o: Record<string, string | number>) => { const q = new URLSearchParams(Object.entries(o).filter(([, v]) => v !== "").map(([k, v]) => [k, String(v)])).toString(); return q ? `${BASE}?${q}` : BASE }
const gameOf = (pack: string) => pack.replace(/-maps$/, "")
const previewUrl = (type: string, side: string, k: Key) => `/api/tools/map-mappings/preview?${new URLSearchParams({ type, side, ...k })}`
const soundUrl = (side: string, name: string) => `/api/tools/map-mappings/sound?${new URLSearchParams({ side, name })}`
const isImage = (kind: string) => kind === "texture" || kind === "material"
const tintOf = (data?: string) => { try { return String((JSON.parse(data ?? "{}") as { tint?: string }).tint ?? "") } catch { return "" } }
type PanelRow = Awaited<ReturnType<typeof panelRows>>[number]

/** Maps > Mappings: what every converted map replaced with what, side by side, and the rows the next conversion uses. */
export default async function MappingsPage({ searchParams }: { searchParams: Promise<Params> }) {
    const no = await guard("tools.view")
    if (no) return no
    const viewer = await getViewer()
    const canEdit = !!viewer && allowed(viewer.perms, "tools.edit")
    const p = await searchParams
    const filter: Filter = { kind: one(p, "kind"), game: one(p, "game"), map: one(p, "map"), state: one(p, "state"), q: one(p, "q") }
    const original = one(p, "original")
    return (
        <div>
            <MapsHeader active={BASE} />
            <div className="panel-content space-y-4 px-6 pb-8 max-md:px-4">
                {original
                    ? <Detail k={{ kind: one(p, "kind"), original, replacement: one(p, "replacement") }} canEdit={canEdit} />
                    : <List filter={filter} page={pageNo(one(p, "page"))} canEdit={canEdit} />}
            </div>
        </div>
    )
}

async function List({ filter, page, canEdit }: { filter: Filter; page: number; canEdit: boolean }) {
    const [{ rows, total }, games, panel] = await Promise.all([groups(filter, page), packs(), panelRows({ kind: filter.kind, q: filter.q })])
    const at = (n: number) => query({ ...filter as Record<string, string>, page: n })
    return (
        <>
            <form className="flex flex-wrap gap-2" action={BASE}>
                <select className="select" name="kind" defaultValue={filter.kind} aria-label="Kind"><option value="">All kinds</option>{USE_KINDS.map((k) => <option key={k}>{k}</option>)}</select>
                <select className="select" name="game" defaultValue={filter.game} aria-label="Game"><option value="">All games</option>{games.map((g) => <option key={g} value={g}>{gameOf(g)}</option>)}</select>
                <input className="input" name="map" defaultValue={filter.map} placeholder="Map name" />
                <select className="select" name="state" defaultValue={filter.state} aria-label="State"><option value="">Mapped and unmapped</option><option value="mapped">Mapped</option><option value="unmapped">Unmapped</option></select>
                <input className="input" name="q" defaultValue={filter.q} placeholder="Search original or replacement" />
                <button className="btn">Filter</button>
            </form>
            <p className="text-[12px] text-muted">{total} mappings</p>
            <div className="panel-table overflow-x-auto">
                <table className="w-full text-[13px]">
                    <thead><tr className="border-b border-line">{["Kind", "Original", "Replacement", "Rule", "Licence", "Maps", "Uses"].map((h) => <th key={h} className={`${CELL} text-left font-normal text-muted`}>{h}</th>)}</tr></thead>
                    <tbody>
                        {rows.map((r) => <Line key={`${r.kind}|${r.original}|${r.replacement}`} r={r} />)}
                        {!rows.length && <tr><td colSpan={7} className={`${CELL} text-muted`}>Nothing matches. Fill the tab with `nightly map-mappings ingest`.</td></tr>}
                    </tbody>
                </table>
            </div>
            <div className="flex gap-2">
                {page > 1 && <Link className="btn" href={at(page - 1)}>Previous</Link>}
                {page * PAGE < total && <Link className="btn" href={at(page + 1)}>Next</Link>}
            </div>
            <PanelRows rows={panel} canEdit={canEdit} back={at(page)} />
            {canEdit && <details><summary className="cursor-pointer text-[13px]">Add a mapping</summary><Edit back={BASE} init={{ scope: "game", kind: "texture" }} /></details>}
        </>
    )
}

function Line({ r }: { r: Group }) {
    const k = { kind: r.kind, original: r.original, replacement: r.replacement }
    const href = query(k)
    const thumb = (side: "original" | "converted") => isImage(r.kind)
        // eslint-disable-next-line @next/next/no-img-element
        ? <img src={previewUrl("texture", side, k)} alt="" loading="lazy" width={56} height={56} className="size-14 shrink-0 rounded object-cover" />
        : r.kind === "model" ? <ModelThumb url={previewUrl("model", side, k)} className="size-14 shrink-0 rounded" /> : null
    const named = (side: "original" | "converted", name: string) => (
        <div className="flex items-center gap-2.5">{thumb(side)}<Link className="min-w-0 break-all underline" href={href}>{name}</Link></div>
    )
    return (
        <tr className="border-b border-line/50 hover:bg-hover">
            <td className={`${CELL} text-dim`}>{r.kind}</td>
            <td className={`${CELL} min-w-64`}>{named("original", r.original)}</td>
            <td className={`${CELL} min-w-64`}>{r.unmapped ? <span className="text-muted">unmapped{r.replacement ? ` (${r.replacement})` : ""}</span> : named("converted", r.replacement)}</td>
            <td className={`${CELL} text-dim`}>{r.rule}</td>
            <td className={`${CELL} whitespace-nowrap text-dim`}>{r.licence}</td>
            <td className={`${CELL} tabular-nums`}>{r.maps}</td>
            <td className={`${CELL} tabular-nums`}>{r.uses}</td>
        </tr>
    )
}

async function Detail({ k, canEdit }: { k: Key; canEdit: boolean }) {
    const [used, panel, g] = await Promise.all([usedBy(k), panelRowsFor(k.kind, k.original), group(k)])
    const editKind = EDIT_KIND_OF[k.kind]
    const own = panel.find((r) => r.original === k.original)
    const back = query(k)
    return (
        <>
            <p><Link className="underline" href={BASE}>All mappings</Link></p>
            <h2 className="break-all text-[14px] font-semibold">{k.kind}: {k.original}</h2>
            <div className="grid gap-4 md:grid-cols-2">
                <Side title="Original" name={k.original} k={k} side="original" />
                <Side title="Converted" name={k.replacement || "nothing (unmapped)"} k={k} side="converted" />
            </div>
            {g && <p className="text-[13px] text-dim">Rule: {g.rule || "none"}. Source: {g.source || "none"}{g.author ? ` by ${g.author}` : ""}. Licence: {g.licence || "none"}. {/^https?:\/\//.test(g.url) && <a className="underline" href={g.url} rel="noreferrer noopener" target="_blank">Source page</a>}</p>}
            <section>
                <h3 className="text-[13px] font-semibold">Used by {used.length}{used.length === 500 ? "+" : ""} maps</h3>
                <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
                    {used.map((u) => <li key={`${u.pack}/${u.mapId}`}>{u.id ? <Link className="underline" href={`/tools/maps/${u.id}`}>{u.mapId}</Link> : u.mapId} <span className="text-muted">{gameOf(u.pack)}, {u.count}</span></li>)}
                </ul>
            </section>
            <PanelRows rows={panel} canEdit={canEdit} back={back} />
            {canEdit && editKind && (
                <section>
                    <h3 className="text-[13px] font-semibold">Change this mapping (the next conversion uses it)</h3>
                    <Edit back={back} init={{
                        scope: own?.scope ?? "game", game: own?.game || (used[0] ? gameOf(used[0].pack) : ""), map: own?.map ?? "", kind: editKind, original: k.original,
                        matching: own?.matching ?? "exact", replacement: own?.replacement ?? (editKind === "class" ? g?.treatment ?? "" : k.replacement), licence: own?.licence ?? g?.licence ?? "", source: own?.source ?? g?.source ?? "",
                        url: own?.url ?? g?.url ?? "", author: own?.author ?? g?.author ?? "", note: own?.note ?? "", tint: tintOf(own?.data),
                    }} />
                </section>
            )}
        </>
    )
}

function Side({ title, name, k, side }: { title: string; name: string; k: Key; side: "original" | "converted" }) {
    const none = side === "converted" && !k.replacement
    return (
        <figure className="space-y-2">
            <figcaption className="break-all text-[13px]"><b>{title}</b> {name}</figcaption>
            {isImage(k.kind) && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={previewUrl("texture", side, k)} alt={`No ${title.toLowerCase()} image available`} className="max-h-[50vh] w-full rounded object-contain" style={{ imageRendering: "pixelated" }} />
            )}
            {k.kind === "model" && !none && <MapPropPreview url={previewUrl("model", side, k)} />}
            {k.kind === "sound" && !none && <audio controls preload="none" src={soundUrl(side === "original" ? "original" : "replacement", side === "original" ? k.original : k.replacement)} />}
        </figure>
    )
}

function PanelRows({ rows, canEdit, back }: { rows: PanelRow[]; canEdit: boolean; back: string }) {
    if (!rows.length) return null
    return (
        <section>
            <h3 className="text-[13px] font-semibold">Added in the panel</h3>
            <ul className="space-y-1 text-[13px]">
                {rows.map((r) => (
                    <li key={r.id} className="flex flex-wrap items-center gap-2">
                        <span className="break-all">{r.kind} {r.original} to {r.replacement || "(free)"}</span>
                        <span className="text-muted">{!r.enabled && "off, "}{r.matching === "pattern" && "pattern, "}{r.scope} {r.game} {r.map}{r.licence && `, ${r.licence}`} {r.updatedBy && `by ${r.updatedBy}`}</span>
                        {canEdit && <form method="post" action="/api/tools/map-mappings"><input type="hidden" name="action" value="delete" /><input type="hidden" name="id" value={r.id} /><input type="hidden" name="back" value={back} /><button className="btn">Delete</button></form>}
                    </li>
                ))}
            </ul>
        </section>
    )
}

function Edit({ init, back }: { init: Partial<Record<string, string>>; back: string }) {
    const text = (name: string, label: string) => <label className="text-[12px] text-dim">{label}<input className="input mt-0.5 w-full" name={name} defaultValue={init[name] ?? ""} /></label>
    const pick = (name: string, label: string, options: readonly string[]) => <label className="text-[12px] text-dim">{label}<select className="select mt-0.5 w-full" name={name} defaultValue={init[name] ?? ""}>{options.map((o) => <option key={o} value={o}>{o || "none"}</option>)}</select></label>
    return (
        <form method="post" action="/api/tools/map-mappings" className="mt-2 grid gap-2 md:grid-cols-3">
            <input type="hidden" name="back" value={back} />
            {pick("scope", "Scope", SCOPES)}
            {text("game", "Game (not for global)")}
            {text("map", "Map (map scope only)")}
            {pick("kind", "Kind", EDIT_KINDS)}
            {text("original", "Original")}
            {pick("matching", "Matching", ["exact", "pattern"])}
            {text("replacement", "Replacement (for a class: its treatment)")}
            {pick("licence", "Licence", ["", ...LICENCES])}
            {text("tint", "Tint, textures only (#rrggbb)")}
            {text("source", "Source")}
            {text("url", "Source URL")}
            {text("author", "Author")}
            {text("note", "Note")}
            <div className="md:col-span-3"><button className="btn-primary btn">Save</button></div>
        </form>
    )
}
