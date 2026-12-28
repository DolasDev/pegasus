import React from 'react'
import { Alert, AppState, Image, Linking, Platform } from 'react-native'
import { act, fireEvent, render, waitFor } from '@testing-library/react-native'
import * as ImagePicker from 'expo-image-picker'
import * as FileSystem from 'expo-file-system/legacy'
import { ApiError } from '@pegasus/api-http'
import { ChatService, type ChatAttachment } from '../../services/chatService'
import { PREVIEW_POLL_MS } from '../../chat/attachmentUrls'
import { MessageAttachments } from '../chat/Attachments'
import { Composer } from '../chat/Composer'

// Files in the driver app's chat: adding them in the composer, and showing
// received ones. The outbox has its own tests.

jest.mock('../../services/chatService', () => ({
  ...jest.requireActual('../../services/chatService'),
  ChatService: { getAttachmentUrl: jest.fn() },
}))
const getUrl = ChatService.getAttachmentUrl as jest.Mock
const disk = (FileSystem as unknown as { __files: Map<string, string> }).__files
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]).toString('base64')

let n = 0
const photo = (extra: Partial<ChatAttachment> = {}): ChatAttachment => ({
  id: `at-${++n}`, // a new id each time: URLs are cached per file
  filename: 'dock.jpg',
  mimeType: 'image/jpeg',
  sizeBytes: 1_572_864,
  kind: 'image',
  ...extra,
})

/** The picture showing `uri`; throws when there is none. */
function imageAt(s: ReturnType<typeof render>, uri: string) {
  const found = s
    .UNSAFE_getAllByType(Image)
    .find((i) => (i.props.source as { uri?: string }).uri === uri)
  if (!found) throw new Error(`No picture at ${uri}`)
  return found
}

beforeEach(() => {
  Object.defineProperty(AppState, 'currentState', { get: () => 'active', configurable: true })
  getUrl.mockReset()
  disk.clear()
})

describe('MessageAttachments', () => {
  it('shows a thumbnail that opens larger', async () => {
    getUrl.mockImplementation(async (_id: string, v: string) => ({ url: `https://s3.test/${v}` }))
    const s = render(<MessageAttachments files={[photo()]} />)
    await waitFor(() => imageAt(s, 'https://s3.test/thumb'))
    fireEvent.press(s.getByLabelText('View dock.jpg'))
    expect((await s.findByLabelText('dock.jpg, larger')).props.source).toEqual({
      uri: 'https://s3.test/web',
    })
    fireEvent.press(s.getByText('Close'))
    expect(s.queryByLabelText('dock.jpg, larger')).toBeNull()
  })

  it('asks again while the preview is being made', async () => {
    jest.useFakeTimers()
    try {
      getUrl
        .mockResolvedValueOnce({ url: null, variantStatus: 'pending' })
        .mockResolvedValueOnce({ url: 'https://s3.test/ready' })
      const s = render(<MessageAttachments files={[photo()]} />)
      expect(s.getByText('Preparing preview…')).toBeTruthy()
      await act(async () => {
        await jest.advanceTimersByTimeAsync(PREVIEW_POLL_MS)
      })
      expect(s.queryByText('Preparing preview…')).toBeNull()
      expect(getUrl).toHaveBeenCalledTimes(2)
    } finally {
      jest.useRealTimers()
    }
  })

  it('becomes a file tile when there is no preview', async () => {
    getUrl.mockResolvedValue({ url: null, variantStatus: 'unavailable' })
    const s = render(<MessageAttachments files={[photo()]} />)
    expect(await s.findByLabelText('Open dock.jpg')).toBeTruthy()
    expect(s.getByText('1.5 MB')).toBeTruthy()
  })

  it('gets one new URL when the picture does not load, then gives up', async () => {
    getUrl
      .mockResolvedValueOnce({ url: 'https://s3.test/old' })
      .mockResolvedValueOnce({ url: 'https://s3.test/new' })
    const s = render(<MessageAttachments files={[photo()]} />)
    const image = (uri: string) => imageAt(s, uri)
    await waitFor(() => image('https://s3.test/old'))
    fireEvent(image('https://s3.test/old'), 'error')
    await waitFor(() => image('https://s3.test/new'))
    fireEvent(image('https://s3.test/new'), 'error')
    expect(await s.findByLabelText('Open dock.jpg')).toBeTruthy()
    expect(getUrl).toHaveBeenCalledTimes(2)
  })

  it('opens a document through a fresh URL, says when it cannot, and still deletes on long press', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true)
    const onLongPress = jest.fn()
    const pdf = photo({ filename: 'bol.pdf', mimeType: 'application/pdf', kind: 'file' })
    const s = render(<MessageAttachments files={[pdf]} onLongPress={onLongPress} />)
    expect(getUrl).not.toHaveBeenCalled()
    getUrl.mockResolvedValueOnce({ url: 'https://s3.test/bol' })
    fireEvent.press(s.getByLabelText('Open bol.pdf'))
    await waitFor(() => expect(openURL).toHaveBeenCalledWith('https://s3.test/bol'))
    expect(getUrl).toHaveBeenCalledWith(pdf.id, 'original')

    await waitFor(() => expect(s.getByLabelText('Open bol.pdf')).toBeEnabled())
    getUrl.mockRejectedValueOnce(new ApiError('gone', 'NOT_FOUND', 404))
    fireEvent.press(s.getByLabelText('Open bol.pdf'))
    expect(await s.findByText('Couldn’t open')).toBeTruthy()
    fireEvent(s.getByLabelText('Open bol.pdf'), 'longPress')
    expect(onLongPress).toHaveBeenCalled()
  })
})

describe('Composer', () => {
  const camera = ImagePicker.launchCameraAsync as jest.Mock
  const getCamera = ImagePicker.getCameraPermissionsAsync as jest.Mock
  const library = ImagePicker.launchImageLibraryAsync as jest.Mock
  const onSend = jest.fn()

  beforeEach(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'ios' })
    onSend.mockReset().mockResolvedValue(undefined)
    disk.set('file:///cache/p.jpg', JPEG)
  })

  const pickOne = async (s: ReturnType<typeof render>) => {
    library.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///cache/p.jpg', fileName: 'p.jpg' }],
    })
    fireEvent.press(s.getByLabelText('Add a photo or file'))
    fireEvent.press(s.getByText('Photo library'))
    await s.findByText('p.jpg')
    await waitFor(() => expect(s.getByLabelText('Send')).toBeEnabled())
  }

  it('sends a photo with no text, and is empty again afterwards', async () => {
    const s = render(<Composer onSend={onSend} />)
    expect(s.getByLabelText('Send')).toBeDisabled()
    await pickOne(s)
    fireEvent.press(s.getByLabelText('Send'))
    // Compare a number, not elements: each failed try would print the whole tree (9 s).
    await waitFor(() => expect(s.queryAllByText('p.jpg').length).toBe(0))
    expect(onSend).toHaveBeenCalledWith('', [expect.objectContaining({ filename: 'p.jpg' })])
  })

  it('removes a picked file', async () => {
    const s = render(<Composer onSend={onSend} />)
    await pickOne(s)
    fireEvent.press(s.getByLabelText('Remove p.jpg'))
    expect(s.queryByText('p.jpg')).toBeNull()
  })

  it('keeps the message when its files could not be stored', async () => {
    onSend.mockRejectedValueOnce(new Error('disk full'))
    const s = render(<Composer onSend={onSend} />)
    await pickOne(s)
    fireEvent.changeText(s.getByLabelText('Message'), 'see photo')
    fireEvent.press(s.getByLabelText('Send'))
    expect(await s.findByText(/free space/)).toBeTruthy()
    expect(s.getByText('p.jpg')).toBeTruthy()
    expect(s.getByLabelText('Message').props.value).toBe('see photo')
  })

  it('asks for the camera only when Take photo is tapped', async () => {
    const askable = { status: 'undetermined', granted: false, canAskAgain: true }
    const s = render(<Composer onSend={onSend} />)
    fireEvent.press(s.getByLabelText('Add a photo or file'))
    expect(getCamera).not.toHaveBeenCalled()
    getCamera.mockResolvedValueOnce(askable).mockResolvedValueOnce(askable)
    camera.mockResolvedValueOnce({ canceled: false, assets: [{ uri: 'file:///cache/p.jpg' }] })
    fireEvent.press(s.getByText('Take photo'))
    expect(await s.findByText(/^photo-\d{8}-\d{4}\.jpg$/)).toBeTruthy()
    expect(ImagePicker.requestCameraPermissionsAsync).toHaveBeenCalledTimes(1)
  })

  it('points to Settings when the camera is off, and does not open it', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined)
    getCamera.mockResolvedValueOnce({ status: 'denied', granted: false, canAskAgain: false })
    const s = render(<Composer onSend={onSend} />)
    fireEvent.press(s.getByLabelText('Add a photo or file'))
    fireEvent.press(s.getByText('Take photo'))
    await waitFor(() => expect(alert).toHaveBeenCalled())
    expect(alert.mock.calls[0]?.[1]).toMatch(/Camera/)
    expect(camera).not.toHaveBeenCalled()
  })
})
