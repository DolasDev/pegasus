import React from 'react'
import { fireEvent, render, waitFor } from '@testing-library/react-native'
import { MemosTab } from '../memos/MemosTab'
import { MemoService, type DriverMemo, type ShipmentMemos } from '../../services/memoService'

jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}))
jest.mock('../../services/memoService', () => {
  const actual = jest.requireActual('../../services/memoService')
  let n = 0
  return {
    ...actual,
    newMemoKey: () => `key-${++n}-abcdef`,
    MemoService: { list: jest.fn(), send: jest.fn() },
  }
})
jest.mock('../../utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn() } }))

const list = MemoService.list as jest.Mock
const send = MemoService.send as jest.Mock

const memo = (over: Partial<DriverMemo> = {}): DriverMemo => ({
  id: 'm1',
  orderNum: 1234,
  driverName: 'Dana Driver',
  recipientRole: 'ops',
  personName: 'Olive Ops',
  memoType: 2,
  memoTypeLabel: 'Dispatch',
  subject: 'DRIVER MEMO - Dana Driver',
  text: 'Gate code changed',
  status: 'sent',
  errorCode: null,
  createdAt: '2026-12-09T15:00:00Z',
  sentAt: '2026-12-09T15:00:01Z',
  ...over,
})

const state = (over: Partial<ShipmentMemos> = {}): ShipmentMemos => ({
  memos: [],
  recipients: [
    { role: 'ops', label: 'Ops coordinator', name: 'Olive Ops', assigned: true },
    { role: 'cs', label: 'Customer service coordinator', name: 'Casey Service', assigned: true },
    { role: 'finance', label: 'Finance coordinator', name: null, assigned: false },
  ],
  memoTypes: [
    { code: 1, label: 'Billing' },
    { code: 2, label: 'Dispatch' },
  ],
  canSend: true,
  ...over,
})

beforeEach(() => {
  jest.clearAllMocks()
  list.mockResolvedValue(state())
})

describe('MemosTab', () => {
  it('shows an empty state and the write button', async () => {
    const { findByText, getByTestId } = render(<MemosTab orderNum={1234} />)
    expect(await findByText('No memos from drivers on this shipment yet.')).toBeTruthy()
    expect(getByTestId('memo-new')).toBeEnabled()
    expect(list).toHaveBeenCalledWith(1234)
  })

  it('lists memos with recipient, type and acknowledged state', async () => {
    list.mockResolvedValue(
      state({
        memos: [
          memo({ id: 'a', status: 'acknowledged' }),
          memo({ id: 'b', recipientRole: 'cs', personName: null, status: 'sending' }),
        ],
      }),
    )
    const { findByText, getByText } = render(<MemosTab orderNum={1234} />)
    expect(await findByText('Acknowledged')).toBeTruthy()
    expect(getByText('To Olive Ops (ops coordinator)')).toBeTruthy()
    expect(getByText('To customer service coordinator')).toBeTruthy()
    expect(getByText('Sending')).toBeTruthy()
  })

  it('reads but cannot write when MoveManager can’t take memos', async () => {
    list.mockResolvedValue(state({ canSend: false, memoTypes: [] }))
    const { findByTestId, getByTestId } = render(<MemosTab orderNum={1234} />)
    expect(await findByTestId('memo-unavailable')).toBeTruthy()
    expect(getByTestId('memo-new')).toBeDisabled()
  })

  it('sends a memo to the chosen role with the chosen type, and shows it', async () => {
    const sent = memo({ id: 'new', text: 'Running late' })
    send.mockResolvedValue(sent)
    const { findByTestId, getByTestId, findByText } = render(<MemosTab orderNum={1234} />)
    fireEvent.press(await findByTestId('memo-new'))
    fireEvent.press(getByTestId('memo-recipient-cs'))
    fireEvent.press(getByTestId('memo-type-2'))
    fireEvent.changeText(getByTestId('memo-text'), 'Running late')
    list.mockResolvedValue(state({ memos: [sent] }))
    fireEvent.press(getByTestId('memo-send'))
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith(1234, {
        clientKey: expect.stringMatching(/^key-/),
        recipient: 'cs',
        memoType: 2,
        text: 'Running late',
      }),
    )
    expect(await findByText('Running late')).toBeTruthy()
  })

  it('does not let an unassigned role be picked', async () => {
    const { findByTestId, getByTestId } = render(<MemosTab orderNum={1234} />)
    fireEvent.press(await findByTestId('memo-new'))
    expect(getByTestId('memo-recipient-finance')).toBeDisabled()
  })

  it("warns about 'rejected' and refuses to send it", async () => {
    const { findByTestId, getByTestId, findByTestId: find } = render(<MemosTab orderNum={1234} />)
    fireEvent.press(await findByTestId('memo-new'))
    fireEvent.press(getByTestId('memo-recipient-ops'))
    fireEvent.press(getByTestId('memo-type-1'))
    fireEvent.changeText(getByTestId('memo-text'), 'Shipper rejected the estimate')
    expect(await find('memo-warning')).toBeTruthy()
    fireEvent.press(getByTestId('memo-send'))
    expect(send).not.toHaveBeenCalled()
  })

  it('asks for a recipient and type before sending', async () => {
    const { findByTestId, getByTestId } = render(<MemosTab orderNum={1234} />)
    fireEvent.press(await findByTestId('memo-new'))
    fireEvent.changeText(getByTestId('memo-text'), 'hello')
    fireEvent.press(getByTestId('memo-send'))
    expect(await findByTestId('memo-error')).toHaveTextContent('Choose who the memo is for.')
    expect(send).not.toHaveBeenCalled()
  })

  it('shows the server’s message when the send fails, and retries with the same key', async () => {
    send.mockRejectedValueOnce(new Error("Couldn't reach your office's MoveManager. Try again."))
    send.mockResolvedValueOnce(memo({ id: 'retry' }))
    const { findByTestId, getByTestId } = render(<MemosTab orderNum={1234} />)
    fireEvent.press(await findByTestId('memo-new'))
    fireEvent.press(getByTestId('memo-recipient-ops'))
    fireEvent.press(getByTestId('memo-type-2'))
    fireEvent.changeText(getByTestId('memo-text'), 'hello')
    fireEvent.press(getByTestId('memo-send'))
    expect(await findByTestId('memo-error')).toHaveTextContent(/Couldn't reach/)
    fireEvent.press(getByTestId('memo-send'))
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
    expect(send.mock.calls[1][1].clientKey).toBe(send.mock.calls[0][1].clientKey)
  })
})
