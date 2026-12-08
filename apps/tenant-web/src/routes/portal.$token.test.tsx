// ---------------------------------------------------------------------------
// Customer portal page (`/portal/<token>`): the one-time-code gate and the home
// view. The portal API calls are mocked; the session helpers and PortalError
// are the real ones.
// ---------------------------------------------------------------------------

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { PortalError, type PortalHome } from '@/api/portal'
import { CustomerPortalPage } from './portal.$token'

const api = vi.hoisted(() => ({
  requestCode: vi.fn(),
  verifyCode: vi.fn(),
  getHome: vi.fn(),
}))

vi.mock('@/api/portal', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/api/portal')
  return { ...actual, ...api }
})

const TOKEN = `cpl_${'a'.repeat(48)}`

vi.mock('@/components/portal/EsignTask', () => ({
  EsignTask: ({ taskId, onBack }: { taskId: string; onBack: () => void }) => (
    <div>
      <p>Signing task {taskId}</p>
      <button onClick={onBack}>Back</button>
    </div>
  ),
}))

vi.mock('@tanstack/react-router', () => ({
  useParams: () => ({ token: TOKEN }),
}))

const HOME: PortalHome = {
  company: { name: 'Acme Movers' },
  order: { reference: '9100' },
  customer: { name: 'Jane Customer' },
  tasks: [],
}

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <CustomerPortalPage />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  sessionStorage.clear()
  for (const fn of Object.values(api)) fn.mockReset()
})

describe('CustomerPortalPage', () => {
  it('sends a code, verifies it and shows the home page', async () => {
    api.requestCode.mockResolvedValue({
      sent: true,
      channel: 'email',
      destinationHint: 'j•••@example.com',
      expiresAt: '2026-12-03T00:10:00Z',
    })
    api.verifyCode.mockResolvedValue({ session: 'cps_s', expiresAt: '2026-12-03T02:00:00Z' })
    api.getHome.mockResolvedValue(HOME)
    renderPage()

    fireEvent.click(screen.getByRole('button', { name: 'Send me a code' }))
    expect(await screen.findByText('We emailed a 6-digit code to j•••@example.com.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: '12a3456' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

    expect(await screen.findByText('Hi Jane')).toBeTruthy()
    expect(screen.getByText('Acme Movers')).toBeTruthy()
    expect(screen.getByText('Order 9100')).toBeTruthy()
    expect(screen.getByText(/Nothing for you to do right now/)).toBeTruthy()
    expect(api.verifyCode).toHaveBeenCalledWith(TOKEN, '123456')
    expect(api.getHome).toHaveBeenCalledWith(TOKEN, 'cps_s')
    expect(sessionStorage.getItem(`portal-session:${TOKEN}`)).toBe('cps_s')
  })

  it('says where a texted code went', async () => {
    api.requestCode.mockResolvedValue({
      sent: true,
      channel: 'sms',
      destinationHint: '•••• 0499',
      expiresAt: '2026-12-03T00:10:00Z',
    })
    renderPage()
    fireEvent.click(screen.getByRole('button', { name: 'Send me a code' }))
    expect(
      await screen.findByText('We texted a 6-digit code to the phone ending 0499.'),
    ).toBeTruthy()
  })

  it('shows the attempts left after a wrong code', async () => {
    api.verifyCode.mockRejectedValue(
      new PortalError("That code isn't right.", 'CODE_INCORRECT', 400, 2),
    )
    renderPage()
    fireEvent.click(screen.getByRole('button', { name: 'I already have a code' }))
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: '000000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect((await screen.findByRole('alert')).textContent).toBe(
      "That code isn't right. 2 tries left.",
    )
  })

  it('shows the inactive notice for a dead link', async () => {
    api.requestCode.mockRejectedValue(new PortalError('gone', 'LINK_INACTIVE', 404))
    renderPage()
    fireEvent.click(screen.getByRole('button', { name: 'Send me a code' }))
    expect(await screen.findByText('This link is no longer active')).toBeTruthy()
  })

  it('lists open tasks with due dates', async () => {
    sessionStorage.setItem(`portal-session:${TOKEN}`, 'cps_s')
    api.getHome.mockResolvedValue({
      ...HOME,
      tasks: [
        {
          id: 't1',
          kind: 'esign',
          title: 'Sign your estimate',
          dueAt: '2026-12-10T12:00:00Z',
          createdAt: '2026-12-03T00:00:00Z',
        },
      ],
    })
    renderPage()
    expect(await screen.findByText('Sign your estimate')).toBeTruthy()
    expect(screen.getByText(/^Due /)).toBeTruthy()
  })

  it('drops an expired session back to the code gate', async () => {
    sessionStorage.setItem(`portal-session:${TOKEN}`, 'cps_old')
    api.getHome.mockRejectedValue(new PortalError('ended', 'SESSION_EXPIRED', 401))
    renderPage()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send me a code' })).toBeTruthy())
    expect(sessionStorage.getItem(`portal-session:${TOKEN}`)).toBeNull()
  })

  it('opens an e-sign task from the to-do list and comes back', async () => {
    sessionStorage.setItem(`portal-session:${TOKEN}`, 'cps_s')
    api.getHome.mockResolvedValue({
      ...HOME,
      tasks: [
        { id: 't-esign', kind: 'esign', title: 'Sign your estimate', dueAt: null, createdAt: 'x' },
      ],
    })
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: /Sign your estimate/ }))
    expect(await screen.findByText('Signing task t-esign')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(await screen.findByText(/Sign your estimate/)).toBeInTheDocument()
  })

  it('keeps signed documents reachable for the download', async () => {
    sessionStorage.setItem(`portal-session:${TOKEN}`, 'cps_s')
    api.getHome.mockResolvedValue({
      ...HOME,
      tasks: [
        {
          id: 't-done',
          kind: 'esign',
          status: 'completed',
          title: 'Sign your receipt',
          dueAt: null,
          createdAt: 'x',
        },
      ],
    })
    renderPage()
    expect(await screen.findByText('Signed documents')).toBeInTheDocument()
    expect(screen.getByText(/Nothing for you to do right now/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Sign your receipt/ }))
    expect(await screen.findByText('Signing task t-done')).toBeInTheDocument()
  })
})
