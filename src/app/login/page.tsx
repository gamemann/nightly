import { redirect } from 'next/navigation'
import { getViewer } from '~/server/auth'
import { Moon } from '~/components/shell/Moon'

export const dynamic = 'force-dynamic'

export default async function Login({ searchParams }: { searchParams: Promise<{ error?: string; next?: string }> }) {
    const { error, next } = await searchParams
    if (await getViewer()) redirect(next?.startsWith('/') && !next.startsWith('//') ? next : '/')
    return (
        <div className="night-sky fixed inset-0 z-50 grid place-items-center">
            <form method="post" action="/api/login" className="glow-card w-[min(92vw,400px)] space-y-5 p-8">
                <div className="flex items-center gap-3 text-2xl font-semibold tracking-tight"><Moon className="size-8" /> Nightly</div>
                <input type="hidden" name="next" value={next ?? '/'} />
                <label className="block space-y-2"><span className="label">Username</span><input name="username" autoComplete="username" autoFocus required className="input w-full" /></label>
                <label className="block space-y-2"><span className="label">Password</span><input name="password" type="password" autoComplete="current-password" required className="input w-full" /></label>
                {error && <p className="text-xs text-red-400">{error === 'limited' ? 'Too many attempts. Try again in 15 minutes.' : 'Wrong username or password.'}</p>}
                <button className="btn-primary w-full py-3">Sign in</button>
            </form>
        </div>
    )
}
