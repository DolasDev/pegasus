// ---------------------------------------------------------------------------
// The e-sign task screen: consent gate, field overlay, adopt + sign, signed
// copy. pdf.js can't run in jsdom, so PdfPages is replaced by a stand-in that
// "paints" at once and renders the overlay for page 1 at scale 1.
// ---------------------------------------------------------------------------

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { PortalError, type EsignField, type EsignTaskView } from '@/api/portal'
import { EsignTask, missingFields } from './EsignTask'

const api = vi.hoisted(() => ({
  getEsignTask: vi.fn(),
  markEsignViewed: vi.fn(),
  acceptEsignConsent: vi.fn(),
  signEsignTask: vi.fn(),
  getSignedCopy: vi.fn(),
}))
vi.mock('@/api/portal', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/api/portal')
  return { ...actual, ...api }
})
vi.mock('./PdfPages', async () => {
  const { useEffect } = await import('react')
  return {
    default: ({
      overlay,
      onLoaded,
    }: {
      overlay?: (page: number, scale: number) => unknown
      onLoaded?: () => void
    }) => {
      useEffect(() => {
        onLoaded?.()
      }, [onLoaded])
      return <div data-testid="pdf">{overlay?.(1, 1) as React.ReactNode}</div>
    },
  }
})

const field = (id: string, kind: string, extra: Partial<EsignField> = {}): EsignField => ({
  id,
  kind,
  label: id,
  required: true,
  signer: 'shipper',
  stage: 'pre-move',
  page: 1,
  x: 10,
  y: 10,
  w: 100,
  h: 30,
  pageWidth: 612,
  pageHeight: 792,
  ...extra,
})

const RECEIPT_FIELDS = [
  field('agreement.initials', 'initials', { label: 'Initials' }),
  field('shipper.signature', 'signature', { label: 'Shipper signature' }),
  field('shipper.date', 'date', { label: 'Date' }),
]

function taskView(over: Partial<EsignTaskView> = {}): EsignTaskView {
  return {
    task: { id: 't1', title: 'Sign the receipt', status: 'open', dueAt: null },
    document: {
      id: 'd1',
      kind: 'rights-receipt',
      title: 'Receipt',
      pageCount: 1,
      pdfSha256: 'a'.repeat(64),
      url: 'https://s3.test/d1',
      fields: RECEIPT_FIELDS,
      loadDate: null,
    },
    tooLate: false,
    consent: { accepted: true, version: 'esign-disclosure-v1', acceptedAt: '2026-12-07T00:00:00Z' },
    signed: null,
    ...over,
  }
}

function renderTask(onPortalError = vi.fn(() => false)) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <EsignTask
        token="cpl_x"
        session="cps_s"
        taskId="t1"
        customerName="Jane Customer"
        onBack={() => undefined}
        onPortalError={onPortalError}
      />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset()
  api.markEsignViewed.mockResolvedValue({ viewed: true })
})

describe('EsignTask', () => {
  it('records the document as viewed, then lets the customer accept the disclosure', async () => {
    api.getEsignTask.mockResolvedValue(
      taskView({
        consent: {
          accepted: false,
          version: 'esign-disclosure-v1',
          text: 'Consent text: paper copies, no fee.',
        },
      }),
    )
    api.acceptEsignConsent.mockResolvedValue({ accepted: true })
    renderTask()
    expect(await screen.findByText(/paper copies, no fee/)).toBeInTheDocument()
    await waitFor(() => expect(api.markEsignViewed).toHaveBeenCalledWith('cpl_x', 'cps_s', 't1'))
    // No signing UI before consent.
    expect(screen.queryByRole('button', { name: 'Sign' })).toBeNull()
    const agree = screen.getByRole('button', { name: /I agree/ })
    expect(agree).toBeDisabled()
    fireEvent.click(await screen.findByRole('checkbox'))
    fireEvent.click(agree)
    await waitFor(() =>
      expect(api.acceptEsignConsent).toHaveBeenCalledWith('cpl_x', 'cps_s', {
        version: 'esign-disclosure-v1',
        documentId: 'd1',
      }),
    )
    expect(await screen.findByRole('button', { name: 'Sign' })).toBeInTheDocument()
  })

  it('signs with a typed signature: taps, initials, no client dates', async () => {
    api.getEsignTask.mockResolvedValue(taskView())
    api.signEsignTask.mockResolvedValue({ signingRecordId: 'r1' })
    renderTask()
    const sign = await screen.findByRole('button', { name: 'Sign' })
    expect(sign).toBeDisabled()
    expect(screen.getByText(/Still needed: Initials, Shipper signature/)).toBeInTheDocument()

    expect(screen.getByLabelText('Your full name')).toHaveValue('Jane Customer')
    fireEvent.click(screen.getByRole('button', { name: 'Sign here' }))
    fireEvent.change(screen.getByLabelText('Initials'), { target: { value: 'JC' } })
    expect(sign).toBeEnabled()
    fireEvent.click(sign)
    await waitFor(() =>
      expect(api.signEsignTask).toHaveBeenCalledWith('cpl_x', 'cps_s', 't1', {
        adoption: { method: 'typed', name: 'Jane Customer' },
        values: { 'agreement.initials': 'JC', 'shipper.signature': true },
      }),
    )
  })

  it('shows the server’s field problems', async () => {
    api.getEsignTask.mockResolvedValue(taskView())
    api.signEsignTask.mockRejectedValue(
      new PortalError('Some fields need attention.', 'VALUES_INVALID', 422, null, [
        { field: 'agreement.initials', message: 'Initials are required' },
      ]),
    )
    renderTask()
    fireEvent.click(await screen.findByRole('button', { name: 'Sign here' }))
    fireEvent.change(screen.getByLabelText('Initials'), { target: { value: 'JC' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign' }))
    expect(await screen.findByText('Initials are required')).toBeInTheDocument()
  })

  it('offers the signed copy once signed', async () => {
    api.getEsignTask.mockResolvedValue(
      taskView({ signed: { signingRecordId: 'r1', signedAt: 'x' } }),
    )
    api.getSignedCopy.mockResolvedValue({ url: 'https://s3.test/signed', signedSha256: 'b' })
    const assign = vi.fn()
    vi.stubGlobal('location', { ...globalThis.location, assign })
    renderTask()
    fireEvent.click(await screen.findByRole('button', { name: /Download your signed copy/ }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://s3.test/signed'))
    expect(screen.queryByRole('button', { name: 'Sign here' })).toBeNull()
    vi.unstubAllGlobals()
  })

  it('explains a bill of lading inside its 3-day window and offers no signing', async () => {
    api.getEsignTask.mockResolvedValue(
      taskView({
        tooLate: true,
        document: { ...taskView().document, kind: 'bill-of-lading', loadDate: '2026-12-09' },
      }),
    )
    renderTask()
    expect(
      await screen.findByText(/at least 3 days before loading \(2026-12-09\)/),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Sign' })).toBeNull()
  })

  it('hands an expired session back to the page', async () => {
    const err = new PortalError('ended', 'SESSION_EXPIRED', 401)
    api.getEsignTask.mockRejectedValue(err)
    const onPortalError = vi.fn(() => true)
    renderTask(onPortalError)
    await waitFor(() => expect(onPortalError).toHaveBeenCalledWith(err))
  })
})

describe('missingFields', () => {
  it('needs one option per required choice group and ignores dates and optional fields', () => {
    const fields = [
      field('valuation.fvp', 'choice:valuation'),
      field('valuation.released', 'choice:valuation'),
      field('s', 'signature'),
      field('d', 'date'),
      field('note', 'text', { required: false }),
    ]
    expect(missingFields(fields, {})).toEqual(['s', 'a valuation option'])
    expect(missingFields(fields, { s: true, 'valuation.released': true })).toEqual([])
  })
})
