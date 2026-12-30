import type { Metadata } from 'next'
import { Sidebar } from '~/components/shell/Sidebar'
import { getViewer } from '~/server/auth'
import { TRPCProvider } from '~/trpc/react'
import './globals.css'

export const metadata: Metadata = { title: 'Nightly', description: 'Projects, tasks, agents and game tools' }

/** The shared workspace shell for signed-in viewers (the login page renders bare). */
export default async function RootLayout({ children }: { children: React.ReactNode }) {
    const v = await getViewer()
    return (
        <html lang="en" className="dark">
            <body className="night-sky min-h-screen">
                <TRPCProvider>
                    {v ? (
                        <div className="relative z-10 flex min-h-screen">
                            <Sidebar viewer={{ username: v.username, name: v.name, perms: v.perms, admin: v.admin }} />
                            <main className="workspace min-w-0 flex-1 pt-12 md:pt-0">{children}</main>
                        </div>
                    ) : <div className="relative z-10">{children}</div>}
                </TRPCProvider>
            </body>
        </html>
    )
}
