// ---------------------------------------------------------------------------
// RootLayout tests: which paths render inside the staff shell.
//
// The token links (/f, /c, /portal) are opened by customers and crew leaders
// with no login, so they must never show the staff sidebar.
// ---------------------------------------------------------------------------

import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'

let currentPathname = '/'
vi.mock('@tanstack/react-router', () => ({
  Outlet: () => <div data-testid="page" />,
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => unknown }) =>
    select({ location: { pathname: currentPathname } }),
}))
vi.mock('@/components/AppShell', () => ({
  AppShell: ({ children }: { children: ReactNode }) => <div data-testid="shell">{children}</div>,
}))

import { RootLayout } from '@/routes/__root'

describe('RootLayout', () => {
  it.each(['/', '/login', '/login/callback', '/f/tok-1', '/c/tok-1', '/portal/tok-1'])(
    'renders %s without the staff shell',
    (path) => {
      currentPathname = path
      render(<RootLayout />)
      expect(screen.getByTestId('page')).toBeInTheDocument()
      expect(screen.queryByTestId('shell')).not.toBeInTheDocument()
    },
  )

  // /customers guards against a prefix match that drops the trailing slash.
  it.each(['/dashboard', '/customers', '/customers/c-1', '/messages'])(
    'keeps the staff shell on %s',
    (path) => {
      currentPathname = path
      render(<RootLayout />)
      expect(screen.getByTestId('shell')).toContainElement(screen.getByTestId('page'))
    },
  )
})
