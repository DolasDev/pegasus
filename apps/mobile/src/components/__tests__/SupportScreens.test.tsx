import React from 'react'
import { fireEvent, render, waitFor } from '@testing-library/react-native'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { ApiError } from '@pegasus/api-http'
import NewSupportRequestScreen from '../../../app/support/new'
import SupportThreadScreen from '../../../app/support/[id]'
import SupportScreen from '../../../app/(drawer)/support'
import { SupportService } from '../../services/supportService'

jest.mock('../../services/supportService', () => ({
  SupportService: { openThread: jest.fn(), getThread: jest.fn(), postMessage: jest.fn() },
}))
jest.mock('../../utils/logger')
const mockSupport = {
  availability: 'on' as 'on' | 'off' | 'unknown',
  threads: [] as unknown[],
  loaded: true,
  error: false,
  unreadCount: 0,
  refresh: jest.fn(async () => {}),
  markRead: jest.fn(),
}
jest.mock('../../support/SupportContext', () => ({ useSupport: () => mockSupport }))

const svc = SupportService as jest.Mocked<typeof SupportService>
const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() }

const thread = {
  id: 'th_1',
  subject: 'Trip dates',
  status: 'awaiting_customer' as const,
  lastMessageAt: '2026-12-15T10:00:00.000Z',
  createdAt: '2026-12-15T09:00:00.000Z',
  unread: true,
  pageUrl: null,
}

beforeEach(() => {
  jest.clearAllMocks()
  ;(useRouter as jest.Mock).mockReturnValue(router)
  mockSupport.availability = 'on'
  mockSupport.threads = []
  mockSupport.error = false
})

describe('Help list', () => {
  it('lists requests with status and opens one; New request opens the form', () => {
    mockSupport.threads = [thread]
    const { getByText, getByLabelText } = render(<SupportScreen />)
    expect(getByText('Support replied')).toBeTruthy()
    fireEvent.press(getByLabelText('Trip dates, Support replied, new reply'))
    expect(router.push).toHaveBeenCalledWith('/support/th_1')
    fireEvent.press(getByText('New request'))
    expect(router.push).toHaveBeenCalledWith('/support/new')
  })

  it('says Help is unavailable where support is off', () => {
    mockSupport.availability = 'off'
    expect(render(<SupportScreen />).getByText(/isn’t available/)).toBeTruthy()
  })
})

describe('New request', () => {
  it('needs a subject and a message, sends device context, then opens the thread', async () => {
    svc.openThread.mockResolvedValue({ thread, message: null })
    const { getByLabelText } = render(<NewSupportRequestScreen />)
    fireEvent.press(getByLabelText('Send'))
    expect(svc.openThread).not.toHaveBeenCalled()

    fireEvent.changeText(getByLabelText('Subject'), ' Trip dates ')
    fireEvent.changeText(getByLabelText('Message'), 'Wrong day ')
    fireEvent.press(getByLabelText('Send'))
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/support/th_1'))
    const input = svc.openThread.mock.calls[0]![0]
    expect(input.subject).toBe('Trip dates')
    expect(input.body).toBe('Wrong day')
    expect(input.context.userAgent).toMatch(/^Pegasus Driver \(/)
    expect(input.context.appVersion).toBe('1.0.0')
    expect(mockSupport.refresh).toHaveBeenCalled()
  })

  it('shows the error and keeps the draft id for the retry', async () => {
    svc.openThread.mockRejectedValueOnce(new Error('offline'))
    const { getByLabelText, findByText } = render(<NewSupportRequestScreen />)
    fireEvent.changeText(getByLabelText('Subject'), 'S')
    fireEvent.changeText(getByLabelText('Message'), 'B')
    fireEvent.press(getByLabelText('Send'))
    expect(await findByText(/Couldn’t send: offline/)).toBeTruthy()
    svc.openThread.mockResolvedValueOnce({ thread, message: null })
    fireEvent.press(getByLabelText('Send'))
    await waitFor(() => expect(svc.openThread).toHaveBeenCalledTimes(2))
    expect(svc.openThread.mock.calls[0]![0].clientMessageId).toBe(
      svc.openThread.mock.calls[1]![0].clientMessageId,
    )
  })
})

describe('Thread', () => {
  it('shows the conversation and sends a reply', async () => {
    ;(useLocalSearchParams as jest.Mock).mockReturnValue({ id: 'th_1' })
    svc.getThread.mockResolvedValue({
      thread,
      messages: [
        {
          id: 'm1',
          clientMessageId: 'c1-xxxxxxxx',
          authorKind: 'customer',
          authorName: 'Dee',
          body: 'Dates wrong',
          createdAt: thread.createdAt,
        },
        {
          id: 'm2',
          clientMessageId: 'c2-xxxxxxxx',
          authorKind: 'operator',
          authorName: 'Pegasus support',
          body: 'Looking now',
          createdAt: thread.lastMessageAt,
        },
      ],
    })
    svc.postMessage.mockResolvedValue({} as never)
    const { findByText, getByText, getByLabelText } = render(<SupportThreadScreen />)
    expect(await findByText('Looking now')).toBeTruthy()
    expect(getByText(/^Pegasus support ·/)).toBeTruthy()
    expect(mockSupport.markRead).toHaveBeenCalledWith('th_1')

    fireEvent.changeText(getByLabelText('Reply'), 'Thanks')
    fireEvent.press(getByLabelText('Send reply'))
    await waitFor(() =>
      expect(svc.postMessage).toHaveBeenCalledWith(
        'th_1',
        expect.objectContaining({ body: 'Thanks' }),
      ),
    )
  })

  it('says so when the request is not yours', async () => {
    ;(useLocalSearchParams as jest.Mock).mockReturnValue({ id: 'nope' })
    svc.getThread.mockRejectedValue(new ApiError('Not found', 'SUPPORT_THREAD_NOT_FOUND', 404))
    expect(
      await render(<SupportThreadScreen />).findByText(/doesn’t exist or isn’t yours/),
    ).toBeTruthy()
  })
})
