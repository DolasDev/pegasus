import React from 'react'
import type * as ReactModule from 'react'
import { Alert } from 'react-native'
import { act, fireEvent, render, waitFor } from '@testing-library/react-native'
import TodoScreen from '../../../app/(drawer)/todo'
import type { DriverTask, DriverTasksMeta } from '../../../src/types/tasks'

const mockSetDone = jest.fn()
const mockSetEta = jest.fn()
const mockGetMyItinerary = jest.fn()
jest.mock('../../../src/services/itineraryService', () => ({
  ItineraryService: {
    setDone: (...args: unknown[]) => mockSetDone(...args),
    setEta: (...args: unknown[]) => mockSetEta(...args),
    getMyItinerary: (...args: unknown[]) => mockGetMyItinerary(...args),
  },
}))
const mockSnooze = jest.fn()
const mockBlock = jest.fn()
const mockUnblock = jest.fn()
jest.mock('../../../src/services/taskService', () => ({
  TaskService: {
    snooze: (...args: unknown[]) => mockSnooze(...args),
    block: (...args: unknown[]) => mockBlock(...args),
    unblock: (...args: unknown[]) => mockUnblock(...args),
  },
  snoozeUntilTomorrow: () => new Date('2026-11-17T11:00:00Z'),
}))

const mockPush = jest.fn()
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
  // Run the focus effect once, like a first visit.
  useFocusEffect: (cb: () => void) => {
    const React = jest.requireActual<typeof ReactModule>('react')
    React.useEffect(cb, [])
  },
}))

// The upload modal is exercised on its own; here only its props matter.
const mockModal = jest.fn()
jest.mock('../../../src/components/AddDocumentModal', () => ({
  AddDocumentModal: (props: Record<string, unknown>) => {
    mockModal(props)
    return null
  },
}))

const mockEtaModal = jest.fn()
jest.mock('../../../src/components/ItineraryEtaModal', () => ({
  ItineraryEtaModal: (props: Record<string, unknown>) => {
    mockEtaModal(props)
    return null
  },
}))

const mockWeightModal = jest.fn()
jest.mock('../../../src/components/WeightEntryModal', () => ({
  WeightEntryModal: (props: Record<string, unknown>) => {
    mockWeightModal(props)
    return null
  },
}))

const mockPaperworkModal = jest.fn()
jest.mock('../../../src/components/PaperworkSubmitModal', () => ({
  PaperworkSubmitModal: (props: Record<string, unknown>) => {
    mockPaperworkModal(props)
    return null
  },
}))

let mockDocumentsEnabled = true
jest.mock('../../../src/context/TripsContext', () => ({
  useTrips: () => ({ driverDocumentsEnabled: mockDocumentsEnabled }),
}))

const mockRefresh = jest.fn()
let mockState: {
  tasks: DriverTask[]
  meta: DriverTasksMeta | null
  enabled: boolean
  loading: boolean
  error: string | null
}
jest.mock('../../../src/context/TasksContext', () => ({
  useTasks: () => ({ ...mockState, dueCount: 0, refresh: mockRefresh }),
}))

const META: DriverTasksMeta = {
  today: '2026-11-16',
  from: '2026-11-02',
  to: '2026-11-16',
  enabledRules: ['submit-arrival-times', 'submit-bol'],
  failedSources: [],
  unavailable: [],
  hidden: 0,
}

const DONE_TASK: DriverTask = {
  key: 'task:submit-arrival-times:100:local-job-token:9:PACK',
  rule: 'submit-arrival-times',
  orderNum: 100,
  shipperName: 'SMITH',
  title: 'Mark Pack done',
  due: '2026-11-15',
  bucket: 'overdue',
  target: { kind: 'mark-done', itemKey: 'local-job-token:9:PACK', day: '2026-11-15' },
}
const BOL_TASK: DriverTask = {
  key: 'task:submit-bol:200:order',
  rule: 'submit-bol',
  orderNum: 200,
  shipperName: 'JONES',
  title: 'Upload the Bill of Lading',
  due: '2026-11-16',
  bucket: 'today',
  target: { kind: 'upload-document', orderNum: 200, documentType: 'bol' },
}

beforeEach(() => {
  jest.clearAllMocks()
  mockRefresh.mockResolvedValue(undefined)
  mockDocumentsEnabled = true
  mockState = {
    tasks: [DONE_TASK, BOL_TASK],
    meta: META,
    enabled: true,
    loading: false,
    error: null,
  }
})

describe('TodoScreen', () => {
  it('sections tasks by bucket and order, and refreshes on focus', () => {
    const { getByText } = render(<TodoScreen />)
    expect(getByText('Overdue')).toBeTruthy()
    expect(getByText('Today')).toBeTruthy()
    expect(getByText('SMITH · #100')).toBeTruthy()
    expect(getByText('Upload the Bill of Lading')).toBeTruthy()
    expect(mockRefresh).toHaveBeenCalledTimes(1)
  })

  it("marks an act done with the item's key and listed day, then refreshes", async () => {
    mockSetDone.mockResolvedValue({})
    const { getByLabelText } = render(<TodoScreen />)
    fireEvent.press(getByLabelText('Mark Pack done, order 100'))
    await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(2))
    expect(mockSetDone).toHaveBeenCalledWith(
      { key: 'local-job-token:9:PACK', day: '2026-11-15' },
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    )
  })

  it('opens the upload modal with the document type preset', () => {
    const { getByLabelText } = render(<TodoScreen />)
    fireEvent.press(getByLabelText('Upload the Bill of Lading, order 200'))
    expect(mockModal).toHaveBeenLastCalledWith(
      expect.objectContaining({ visible: true, orderNum: 200, initialType: 'bol' }),
    )
  })

  it('shows the disabled message instead of the upload modal when documents are off', () => {
    mockDocumentsEnabled = false
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {})
    const { getByLabelText } = render(<TodoScreen />)
    fireEvent.press(getByLabelText('Upload the Bill of Lading, order 200'))
    expect(alert).toHaveBeenCalledWith(
      'Documents',
      'Paperwork has been disabled by your organization.',
    )
    expect(mockModal).not.toHaveBeenCalledWith(expect.objectContaining({ visible: true }))
    alert.mockRestore()
  })

  it('snoozes until tomorrow', async () => {
    mockSnooze.mockResolvedValue(undefined)
    const { getByLabelText } = render(<TodoScreen />)
    fireEvent.press(getByLabelText('Later: Upload the Bill of Lading, order 200'))
    await waitFor(() =>
      expect(mockSnooze).toHaveBeenCalledWith(
        'task:submit-bol:200:order',
        new Date('2026-11-17T11:00:00Z'),
      ),
    )
  })

  it('opens the order from its card', () => {
    const { getByLabelText } = render(<TodoScreen />)
    fireEvent.press(getByLabelText('Open order 100'))
    expect(mockPush).toHaveBeenCalledWith('/shipment/100')
  })

  it('warns when the list is partial', () => {
    mockState.meta = { ...META, unavailable: ['documents'] }
    const { getByText } = render(<TodoScreen />)
    expect(getByText(/may be missing tasks/)).toBeTruthy()
  })

  it('says when the tenant has not turned it on', () => {
    mockState = { ...mockState, tasks: [], enabled: false, meta: { ...META, enabledRules: [] } }
    expect(render(<TodoScreen />).getByText('To Do is off')).toBeTruthy()
  })

  it('says all caught up, counting snoozed tasks', () => {
    mockState = { ...mockState, tasks: [], meta: { ...META, hidden: 2 } }
    expect(render(<TodoScreen />).getByText('Nothing to do now (2 snoozed).')).toBeTruthy()
  })

  it('blocks a task with a reason and tells operations', async () => {
    mockBlock.mockResolvedValue({ notified: 2 })
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined)
    const { getByLabelText } = render(<TodoScreen />)
    fireEvent.press(getByLabelText('Can’t do it: Upload the Bill of Lading, order 200'))
    fireEvent.changeText(getByLabelText('Reason'), '  Printer broken  ')
    fireEvent.press(getByLabelText('Send to operations'))
    await waitFor(() =>
      expect(mockBlock).toHaveBeenCalledWith(
        'task:submit-bol:200:order',
        'Printer broken',
        expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      ),
    )
    await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(2))
    expect(alert).not.toHaveBeenCalled()
  })

  it('warns when nobody was notified', async () => {
    mockBlock.mockResolvedValue({ notified: 0 })
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined)
    const { getByLabelText } = render(<TodoScreen />)
    fireEvent.press(getByLabelText('Can’t do it: Mark Pack done, order 100'))
    fireEvent.changeText(getByLabelText('Reason'), 'Gate locked')
    fireEvent.press(getByLabelText('Send to operations'))
    await waitFor(() =>
      expect(alert).toHaveBeenCalledWith('Nobody was notified', expect.any(String)),
    )
  })

  it('shows a blocked task with its reason, and unblocks it', async () => {
    mockUnblock.mockResolvedValue(undefined)
    mockState.tasks = [
      { ...BOL_TASK, blocked: { reason: 'Printer broken', at: '2026-11-18T10:00:00Z' } },
    ]
    const { getByText, getByLabelText } = render(<TodoScreen />)
    expect(getByText('Blocked: Printer broken')).toBeTruthy()
    fireEvent.press(getByLabelText('Unblock: Upload the Bill of Lading, order 200'))
    await waitFor(() => expect(mockUnblock).toHaveBeenCalledWith('task:submit-bol:200:order'))
  })

  describe('enter-eta', () => {
    const etaTask = (tripId: number | null): DriverTask => ({
      key: `task:submit-eta:300:${tripId ? 'longhaul-activity:9' : 'local-job-token:5:PACK'}`,
      rule: 'submit-eta',
      orderNum: 300,
      shipperName: 'BROWN',
      title: 'Enter your arrival time for Pack',
      due: '2026-11-16',
      bucket: 'today',
      target: {
        kind: 'enter-eta',
        itemKey: tripId ? 'longhaul-activity:9' : 'local-job-token:5:PACK',
        day: '2026-11-18',
        tripId,
      },
    })
    const lastEtaProps = () =>
      mockEtaModal.mock.calls[mockEtaModal.mock.calls.length - 1]?.[0] as Record<string, unknown>

    it('opens a trip activity’s trip screen', () => {
      mockState.tasks = [etaTask(77)]
      const { getByText, getByLabelText } = render(<TodoScreen />)
      expect(getByText('Enter time')).toBeTruthy()
      fireEvent.press(getByLabelText('Enter your arrival time for Pack, order 300'))
      expect(mockPush).toHaveBeenCalledWith('/trip/77?tab=deliveries')
      expect(mockSetDone).not.toHaveBeenCalled()
    })

    it('opens the itinerary ETA editor, window on, and saves then refreshes', async () => {
      const item = { key: 'local-job-token:5:PACK', day: '2026-11-18', actName: 'Pack' }
      mockGetMyItinerary.mockResolvedValue({ items: [{ key: 'other' }, item] })
      mockSetEta.mockResolvedValue(item)
      mockState.tasks = [etaTask(null)]
      const { getByLabelText } = render(<TodoScreen />)
      fireEvent.press(getByLabelText('Enter your arrival time for Pack, order 300'))
      await waitFor(() => expect(lastEtaProps()).toMatchObject({ item, windowByDefault: true }))
      expect(mockGetMyItinerary).toHaveBeenCalledWith('2026-11-18', '2026-11-18')

      const eta = { day: '2026-11-18', window: { start: '08:00', end: '10:00' } }
      const onSave = lastEtaProps()['onSave'] as (e: unknown) => void
      await act(async () => onSave(eta))
      await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(2))
      expect(mockSetEta).toHaveBeenCalledWith(item, eta)
      expect(mockSetDone).not.toHaveBeenCalled()
    })

    it('says so when the act is no longer on that day', async () => {
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined)
      mockGetMyItinerary.mockResolvedValue({ items: [] })
      mockState.tasks = [etaTask(null)]
      const { getByLabelText } = render(<TodoScreen />)
      fireEvent.press(getByLabelText('Enter your arrival time for Pack, order 300'))
      await waitFor(() =>
        expect(alert).toHaveBeenCalledWith('Couldn’t find that act', expect.any(String)),
      )
    })
  })

  it('opens an offered trip, which has no order and cannot be blocked', () => {
    mockState.tasks = [
      {
        key: 'task:respond-to-trip:77:trip',
        rule: 'respond-to-trip',
        orderNum: null,
        shipperName: null,
        title: 'Accept or decline trip 77',
        due: '2026-11-16',
        bucket: 'today',
        target: { kind: 'respond-trip', tripId: 77 },
      },
    ]
    const { getByText, getByLabelText, queryByText } = render(<TodoScreen />)
    expect(getByText('Offered trip · #77')).toBeTruthy()
    expect(queryByText('Can’t do it')).toBeNull()
    fireEvent.press(getByLabelText('Accept or decline trip 77, trip 77'))
    fireEvent.press(getByLabelText('Open trip 77'))
    expect(mockPush.mock.calls).toEqual([['/trip/77'], ['/trip/77']])
  })

  it.each([
    ['enter-weight', 'submit-weight', 'Enter weight', mockWeightModal, 'onSaved', 8420],
    ['submit-paperwork', 'submit-paperwork', 'Submit', mockPaperworkModal, 'onSubmitted', {}],
  ] as const)('%s opens its form on the To Do, then refreshes', async (...args) => {
    const [kind, rule, label, modal, done, value] = args
    mockState.tasks = [
      {
        ...BOL_TASK,
        key: `task:${rule}:200:order`,
        rule,
        title: 'Do it',
        target: { kind, orderNum: 200 },
      },
    ]
    const last = () => modal.mock.calls[modal.mock.calls.length - 1]?.[0] as Record<string, unknown>
    const { getByText, getByLabelText } = render(<TodoScreen />)
    expect(last()).toMatchObject({ visible: false })
    expect(getByText(label)).toBeTruthy()
    fireEvent.press(getByLabelText('Do it, order 200'))
    expect(last()).toMatchObject({ visible: true, orderNum: 200 })
    await act(async () => (last()[done] as (v: unknown) => void)(value))
    expect(last()).toMatchObject({ visible: false })
    expect(mockRefresh).toHaveBeenCalledTimes(2)
    expect(mockSetDone).not.toHaveBeenCalled()
  })

  it('never marks an act done for a target it does not know', () => {
    mockState.tasks = [
      {
        ...DONE_TASK,
        target: { kind: 'something-new', itemKey: 'x', day: '2026-11-15' },
      } as unknown as DriverTask,
    ]
    const { getByText, getByLabelText } = render(<TodoScreen />)
    expect(getByText('Open')).toBeTruthy()
    fireEvent.press(getByLabelText('Mark Pack done, order 100'))
    expect(mockSetDone).not.toHaveBeenCalled()
  })
})
