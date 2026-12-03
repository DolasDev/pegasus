import React from 'react'
import { render, fireEvent, waitFor } from '@testing-library/react-native'
import { PaperworkCard } from '../PaperworkCard'
import { PaperworkService, type PaperworkState } from '../../services/paperworkService'

jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}))
jest.mock('../../services/paperworkService', () => {
  const actual = jest.requireActual('../../services/paperworkService')
  let n = 0
  return {
    ...actual,
    newPaperworkKey: () => `key-${++n}-abcdef`,
    PaperworkService: { getState: jest.fn(), submit: jest.fn() },
  }
})
jest.mock('../../utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn() } }))

const getState = PaperworkService.getState as jest.Mock
const submit = PaperworkService.submit as jest.Mock

const submitted = (over: Record<string, unknown> = {}): PaperworkState => ({
  canSubmit: false,
  submission: {
    id: 's1',
    orderNum: 1234,
    status: 'submitted',
    method: 'portal',
    note: null,
    assigneeKind: 'fc',
    assigneeName: 'Fran Coord',
    submittedAt: '2026-12-03T15:00:00Z',
    receivedAt: null,
    receivedByName: null,
    ...over,
  },
})

beforeEach(() => {
  jest.clearAllMocks()
  getState.mockResolvedValue({ submission: null, canSubmit: true })
})

describe('PaperworkCard', () => {
  it('offers the button before anything is submitted', async () => {
    const { findByText, queryByTestId } = render(<PaperworkCard orderNum={1234} />)
    expect(await findByText('I’ve submitted the paperwork')).toBeTruthy()
    expect(queryByTestId('paperwork-status')).toBeNull()
    expect(getState).toHaveBeenCalledWith(1234)
  })

  it('submits the chosen method and note with today, then shows it waiting', async () => {
    submit.mockResolvedValue(submitted({ method: 'email', note: 'sent at 9' }))
    const { findByText, getByTestId, getByLabelText, queryByTestId } = render(
      <PaperworkCard orderNum={1234} />,
    )
    fireEvent.press(await findByText('I’ve submitted the paperwork'))
    fireEvent.press(getByTestId('paperwork-method-email'))
    fireEvent.changeText(getByLabelText('Note for the office'), 'sent at 9')
    fireEvent.press(getByLabelText('Send to the office'))

    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1))
    const [orderArg, input] = submit.mock.calls[0]
    expect(orderArg).toBe(1234)
    expect(input).toMatchObject({ method: 'email', note: 'sent at 9' })
    expect(input.today).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(input.clientKey).toMatch(/^key-\d+-abcdef$/)

    expect((await findByText(/waiting for Fran Coord/)).props.testID).toBe('paperwork-status')
    expect(queryByTestId('paperwork-submit')).toBeNull()
  })

  it('needs a method before sending', async () => {
    const { findByText, getByLabelText, getByText } = render(<PaperworkCard orderNum={1234} />)
    fireEvent.press(await findByText('I’ve submitted the paperwork'))
    fireEvent.press(getByLabelText('Send to the office'))
    expect(getByText('Choose how you sent the paperwork.')).toBeTruthy()
    expect(submit).not.toHaveBeenCalled()
  })

  it('keeps the same key when a failed send is retried', async () => {
    submit
      .mockRejectedValueOnce(new Error("Couldn't reach your office's MoveManager. Try again."))
      .mockResolvedValueOnce(submitted())
    const { findByText, getByTestId, getByLabelText } = render(<PaperworkCard orderNum={1234} />)
    fireEvent.press(await findByText('I’ve submitted the paperwork'))
    fireEvent.press(getByTestId('paperwork-method-portal'))
    fireEvent.press(getByLabelText('Send to the office'))
    expect(await findByText("Couldn't reach your office's MoveManager. Try again.")).toBeTruthy()
    fireEvent.press(getByLabelText('Send to the office'))
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(2))
    expect(submit.mock.calls[0][1].clientKey).toBe(submit.mock.calls[1][1].clientKey)
  })

  it('names the dispatcher when the task went to them without a name', async () => {
    getState.mockResolvedValue(submitted({ assigneeKind: 'dispatcher', assigneeName: null }))
    const { findByText } = render(<PaperworkCard orderNum={1234} />)
    expect(await findByText(/waiting for your dispatcher/)).toBeTruthy()
  })

  it('shows who received it, and offers to submit again', async () => {
    getState.mockResolvedValue({
      ...submitted({
        status: 'received',
        receivedByName: 'Fran Coord',
        receivedAt: '2026-12-03T16:00:00Z',
      }),
      canSubmit: true,
    })
    const { findByText, getByText } = render(<PaperworkCard orderNum={1234} />)
    expect(await findByText(/^Received by Fran Coord/)).toBeTruthy()
    expect(getByText('Submit paperwork again')).toBeTruthy()
  })

  it('says "the office" when MoveManager gave no name', async () => {
    getState.mockResolvedValue({
      ...submitted({ status: 'received', receivedByName: null, receivedAt: null }),
      canSubmit: true,
    })
    const { findByText } = render(<PaperworkCard orderNum={1234} />)
    expect(await findByText('Received by the office')).toBeTruthy()
  })

  it('offers a retry when the status cannot load', async () => {
    getState.mockRejectedValueOnce(new Error('offline'))
    const { findByText } = render(<PaperworkCard orderNum={1234} />)
    fireEvent.press(await findByText(/Could not load the paperwork status/))
    expect(await findByText('I’ve submitted the paperwork')).toBeTruthy()
  })
})
