import { Outlet, useRouterState } from '@tanstack/react-router'
import { AppShell } from '@/components/AppShell'
import { ErrorBoundary } from '@/components/ErrorBoundary'

/**
 * Routes that render without the AppShell sidebar/header: the landing and
 * sign-in pages, and the public token links (feedback form, crew link, customer
 * portal), which people outside the company open with no login.
 */
function isShellFree(pathname: string): boolean {
  return (
    pathname === '/' ||
    pathname === '/login' ||
    pathname.startsWith('/login/') ||
    pathname.startsWith('/f/') ||
    pathname.startsWith('/c/') ||
    pathname.startsWith('/portal/')
  )
}

export function RootLayout() {
  // Reactive subscription so the shell/shell-free branch tracks client-side
  // navigation — `useRouter().state` is a non-reactive read of a stable router.
  const pathname = useRouterState({ select: (s) => s.location.pathname })

  if (isShellFree(pathname)) {
    return (
      <ErrorBoundary>
        <Outlet />
      </ErrorBoundary>
    )
  }

  return (
    <ErrorBoundary>
      <AppShell>
        <Outlet />
      </AppShell>
    </ErrorBoundary>
  )
}
