// EventTypeSelect reads the live event catalog (GET /api/v1/event-catalog)
// instead of a hand-kept copy of the API's event lists.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState } from 'react'

const { listEventCatalog } = vi.hoisted(() => ({ listEventCatalog: vi.fn() }))
vi.mock('@/api/event-catalog', () => ({ listEventCatalog }))

import { EventTypeSelect } from '@/components/EventTypeSelect'
import type { EventCatalogSource } from '@/api/event-catalog'

const CATALOG = [
  {
    name: 'pegii.shipment.opened',
    source: 'integration',
    description: 'A shipment was opened in pegII.',
    payloadSchema: { type: 'object' },
  },
  {
    name: 'quote.accepted',
    source: 'domain',
    description: 'A SENT quote was accepted in Pegasus.',
    payloadSchema: { type: 'object' },
  },
  {
    name: 'shipment.actual_weight_entered',
    source: 'domain',
    description: "A driver saved a shipment's actual weight in the mobile app.",
    requires: 'Settings -> App -> Operations -> Driver weights',
    payloadSchema: { type: 'object' },
  },
]

function Harness({
  sources,
  customNames,
  initial = '',
}: {
  sources: EventCatalogSource[]
  customNames?: string[]
  initial?: string
}) {
  const [value, setValue] = useState(initial)
  return (
    <>
      <EventTypeSelect
        id="evt"
        value={value}
        onChange={setValue}
        sources={sources}
        {...(customNames ? { customNames } : {})}
      />
      <output data-testid="value">{value}</output>
    </>
  )
}

function renderWith(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>)
}

describe('EventTypeSelect', () => {
  // Braces matter: a function returned from beforeEach runs as teardown.
  beforeEach(() => {
    listEventCatalog.mockReset()
  })

  it('groups catalog events by source and adds custom ones', async () => {
    listEventCatalog.mockResolvedValue(CATALOG)
    renderWith(<Harness sources={['domain', 'integration']} customNames={['billing.due']} />)
    const select = await screen.findByRole('combobox')
    await waitFor(() => expect(select).not.toBeDisabled())
    const groups = within(select).getAllByRole('group')
    expect(groups.map((g) => g.getAttribute('label'))).toEqual([
      'Built-in',
      'Integration (pegII)',
      'Custom',
    ])
    expect(
      within(groups[0]!)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['quote.accepted', 'shipment.actual_weight_entered'])
  })

  it('picks the first offered event once the catalog loads and describes it', async () => {
    listEventCatalog.mockResolvedValue(CATALOG)
    renderWith(<Harness sources={['domain', 'integration']} />)
    await waitFor(() => expect(screen.getByTestId('value').textContent).toBe('quote.accepted'))
    expect(screen.getByText('A SENT quote was accepted in Pegasus.')).toBeInTheDocument()
  })

  it('shows the tenant setting an event needs', async () => {
    listEventCatalog.mockResolvedValue(CATALOG)
    renderWith(<Harness sources={['domain']} initial="shipment.actual_weight_entered" />)
    expect(
      await screen.findByText(/Needs Settings -> App -> Operations -> Driver weights\./),
    ).toBeInTheDocument()
  })

  it('offers only the requested sources', async () => {
    listEventCatalog.mockResolvedValue(CATALOG)
    renderWith(<Harness sources={['domain']} />)
    const select = await screen.findByRole('combobox')
    await waitFor(() => expect(select).not.toBeDisabled())
    expect(within(select).queryByText('pegii.shipment.opened')).toBeNull()
  })

  it('is disabled while loading', () => {
    listEventCatalog.mockReturnValue(new Promise(() => {}))
    renderWith(<Harness sources={['domain']} />)
    expect(screen.getByRole('combobox')).toBeDisabled()
    expect(screen.getByText('Loading event types…')).toBeInTheDocument()
  })

  it('waits for the catalog before defaulting, even when custom events are already known', async () => {
    let resolve: (v: typeof CATALOG) => void = () => {}
    listEventCatalog.mockReturnValue(new Promise((r) => (resolve = r)))
    renderWith(<Harness sources={['domain']} customNames={['billing.due']} />)
    expect(screen.getByTestId('value').textContent).toBe('')
    resolve(CATALOG)
    await waitFor(() => expect(screen.getByTestId('value').textContent).toBe('quote.accepted'))
  })

  it('says so when the catalog fails, and still offers custom events', async () => {
    listEventCatalog.mockImplementation(async () => {
      throw new Error('down')
    })
    renderWith(<Harness sources={['domain']} customNames={['billing.due']} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Couldn't load the built-in event types",
    )
    await waitFor(() => expect(screen.getByTestId('value').textContent).toBe('billing.due'))
  })
})
