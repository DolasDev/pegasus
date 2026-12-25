import AsyncStorage from '@react-native-async-storage/async-storage'
import * as FileSystem from 'expo-file-system/legacy'
import { ApiError } from '@pegasus/api-http'
import { ChatService } from '../services/chatService'
import {
  addToOutbox,
  addWithFiles,
  deliver,
  entryRoom,
  flushOutbox,
  isRefusal,
  listOutbox,
  removeFromOutbox,
  roomFields,
  sweepOutboxFiles,
  type OutboxEntry,
} from './outbox'

jest.mock('../services/chatService', () => ({
  ...jest.requireActual('../services/chatService'),
  ChatService: { postMessage: jest.fn(), uploadAttachment: jest.fn() },
}))

const post = ChatService.postMessage as jest.Mock
const upload = ChatService.uploadAttachment as jest.Mock
const disk = (FileSystem as unknown as { __files: Map<string, string> }).__files

// A real in-memory store behind the AsyncStorage mock.
let store: Map<string, string>
beforeEach(() => {
  store = new Map()
  ;(AsyncStorage.getItem as jest.Mock).mockImplementation((k: string) =>
    Promise.resolve(store.get(k) ?? null),
  )
  ;(AsyncStorage.setItem as jest.Mock).mockImplementation((k: string, v: string) => {
    store.set(k, v)
    return Promise.resolve()
  })
  ;(AsyncStorage.removeItem as jest.Mock).mockImplementation((k: string) => {
    store.delete(k)
    return Promise.resolve()
  })
  post.mockReset()
  upload.mockReset()
  disk.clear()
})

const entry = (cid: string, orderNum = 4242): OutboxEntry => ({
  orderNum,
  clientMessageId: cid,
  body: `body ${cid}`,
  createdAt: '2026-10-20T10:00:00.000Z',
})

const row = (cid: string) => ({ id: `m-${cid}`, clientMessageId: cid })

describe('outbox storage', () => {
  it('keeps one queue per user, so another login never sends my messages', async () => {
    await addToOutbox('u-1', entry('a'))
    await addToOutbox('u-2', entry('b'))
    expect((await listOutbox('u-1')).map((e) => e.clientMessageId)).toEqual(['a'])
    expect((await listOutbox('u-2')).map((e) => e.clientMessageId)).toEqual(['b'])
  })

  it('adds an entry once and filters by room', async () => {
    await Promise.all([
      addToOutbox('u-1', entry('a', 1)),
      addToOutbox('u-1', entry('a', 1)),
      addToOutbox('u-1', entry('b', 2)),
    ])
    expect(await listOutbox('u-1')).toHaveLength(2)
    expect(
      (await listOutbox('u-1', { entityType: 'shipment', entityId: '2' })).map(
        (e) => e.clientMessageId,
      ),
    ).toEqual(['b'])
  })

  it('drops the key when the last entry goes', async () => {
    await addToOutbox('u-1', entry('a'))
    await removeFromOutbox('u-1', 'a')
    expect(store.size).toBe(0)
  })

  it('treats a corrupt record as empty', async () => {
    store.set('pegasus_chat_outbox.u-1', '{nope')
    expect(await listOutbox('u-1')).toEqual([])
  })
})

describe('deliver', () => {
  it('removes the entry once the server has it', async () => {
    await addToOutbox('u-1', entry('a'))
    post.mockResolvedValue(row('a'))
    await deliver('u-1', entry('a'))
    // `entry` is the shape older builds queued (orderNum only)
    expect(post).toHaveBeenCalledWith(
      { entityType: 'shipment', entityId: '4242' },
      { clientMessageId: 'a', body: 'body a' },
    )
    expect(await listOutbox('u-1')).toEqual([])
  })

  it('sends a Dispatch-room entry to its room, and keeps rooms apart', async () => {
    const room = { entityType: 'driver' as const, entityId: 'u-1' }
    const d: OutboxEntry = { ...roomFields(room), clientMessageId: 'd', body: 'hi', createdAt: 'x' }
    expect(d.orderNum).toBeUndefined()
    await addToOutbox('u-1', d)
    await addToOutbox('u-1', entry('s'))
    expect((await listOutbox('u-1', room)).map((e) => e.clientMessageId)).toEqual(['d'])
    expect(entryRoom(entry('s'))).toEqual({ entityType: 'shipment', entityId: '4242' })
    post.mockResolvedValue(row('d'))
    await deliver('u-1', d)
    expect(post).toHaveBeenLastCalledWith(room, { clientMessageId: 'd', body: 'hi' })
  })

  it('stores the legacy orderNum on a shipment entry, so a downgrade can still send it', () => {
    expect(roomFields({ entityType: 'shipment', entityId: '7' })).toEqual({
      room: { entityType: 'shipment', entityId: '7' },
      orderNum: 7,
    })
  })

  it('marks a 4xx refused and keeps a network failure queued', async () => {
    await addToOutbox('u-1', entry('a'))
    await addToOutbox('u-1', entry('b'))
    post.mockRejectedValueOnce(new ApiError('Forbidden', 'FORBIDDEN', 403))
    await expect(deliver('u-1', entry('a'))).rejects.toThrow('Forbidden')
    post.mockRejectedValueOnce(new TypeError('Network request failed'))
    await expect(deliver('u-1', entry('b'))).rejects.toThrow('Network')
    const all = await listOutbox('u-1')
    expect(all.find((e) => e.clientMessageId === 'a')?.refused).toBe(true)
    expect(all.find((e) => e.clientMessageId === 'b')?.refused).toBeUndefined()
  })
})

describe('isRefusal', () => {
  it('is true only for a 4xx from the API', () => {
    expect(isRefusal(new ApiError('x', 'X', 400))).toBe(true)
    expect(isRefusal(new ApiError('x', 'X', 503))).toBe(false)
    expect(isRefusal(new TypeError('Network request failed'))).toBe(false)
  })
})

describe('flushOutbox', () => {
  it('sends queued entries in order, skips refused ones, and stops at the first transient failure', async () => {
    await addToOutbox('u-1', { ...entry('r'), refused: true })
    await addToOutbox('u-1', entry('a'))
    await addToOutbox('u-1', entry('b'))
    await addToOutbox('u-1', entry('c'))
    post
      .mockResolvedValueOnce(row('a'))
      .mockRejectedValueOnce(new TypeError('Network request failed'))

    expect(await flushOutbox('u-1')).toBe(1)
    expect(post).toHaveBeenCalledTimes(2)
    expect((await listOutbox('u-1')).map((e) => e.clientMessageId)).toEqual(['r', 'b', 'c'])
  })

  it('carries on past a refusal', async () => {
    await addToOutbox('u-1', entry('a'))
    await addToOutbox('u-1', entry('b'))
    post
      .mockRejectedValueOnce(new ApiError('Forbidden', 'FORBIDDEN', 403))
      .mockResolvedValueOnce(row('b'))
    expect(await flushOutbox('u-1')).toBe(1)
    expect(await listOutbox('u-1')).toEqual([{ ...entry('a'), refused: true }])
  })
})

describe('messages with files', () => {
  const picked = (key: string) => {
    disk.set(`file:///cache/${key}.jpg`, Buffer.from('12345').toString('base64'))
    return {
      key,
      uri: `file:///cache/${key}.jpg`,
      filename: `${key}.jpg`,
      mimeType: 'image/jpeg',
      sizeBytes: 5,
    }
  }
  const kept = () => [...disk.keys()].filter((k) => k.startsWith('file:///docs/'))
  const queue = (cid: string, ...keys: string[]) =>
    addWithFiles('u-1', entry(cid), keys.map(picked))
  const noSignal = () => new TypeError('Network request failed')

  it('keeps its own copies, by a path that survives an app update', async () => {
    const e = await queue('m', 'a', 'b')
    disk.delete('file:///cache/a.jpg')
    expect(e.files?.map((f) => f.path)).toEqual(['u-1/m/0.jpg', 'u-1/m/1.jpg'])
    expect(kept()).toEqual([
      'file:///docs/chat-outbox/u-1/m/0.jpg',
      'file:///docs/chat-outbox/u-1/m/1.jpg',
    ])
    expect(await listOutbox('u-1')).toEqual([e])
  })

  it('leaves nothing behind when a copy fails', async () => {
    const lost = { ...picked('b'), uri: 'file:///cache/lost.jpg' }
    await expect(addWithFiles('u-1', entry('m'), [picked('a'), lost])).rejects.toThrow()
    expect(kept()).toEqual([])
    expect(await listOutbox('u-1')).toEqual([])
  })

  it('uploads, posts the ids in order, then deletes the copies', async () => {
    const e = await queue('m', 'a', 'b')
    upload.mockResolvedValueOnce('up-1').mockResolvedValueOnce('up-2')
    post.mockResolvedValue(row('m'))
    await deliver('u-1', e)
    expect(upload.mock.calls[0]?.[2]).toBe('file:///docs/chat-outbox/u-1/m/0.jpg')
    expect(post.mock.calls[0]?.[1]).toEqual({
      clientMessageId: 'm',
      body: 'body m',
      attachmentUploadIds: ['up-1', 'up-2'],
    })
    expect(kept()).toEqual([])
    expect(await listOutbox('u-1')).toEqual([])
  })

  it('carries on after a lost signal without uploading a finished file again', async () => {
    const e = await queue('m', 'a', 'b')
    upload.mockResolvedValueOnce('up-1').mockRejectedValueOnce(noSignal())
    await expect(deliver('u-1', e)).rejects.toThrow('Network')
    expect(post).not.toHaveBeenCalled()

    upload.mockResolvedValueOnce('up-2')
    post.mockResolvedValue(row('m'))
    // The caller still holds the entry as it was before any upload.
    await deliver('u-1', e)
    expect(upload).toHaveBeenCalledTimes(3)
    expect(post.mock.calls[0]?.[1].attachmentUploadIds).toEqual(['up-1', 'up-2'])
  })

  it('sends once when the thread and the foreground flush both try', async () => {
    const e = await queue('m', 'a')
    upload.mockResolvedValue('up-1')
    post.mockResolvedValue(row('m'))
    await Promise.all([deliver('u-1', e), flushOutbox('u-1')])
    expect(upload).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('uploads again on Retry when the API no longer accepts the uploads', async () => {
    const e = await queue('m', 'a')
    upload.mockResolvedValueOnce('old').mockResolvedValueOnce('new')
    post.mockRejectedValueOnce(new ApiError('gone', 'CHAT_UPLOAD_NOT_FOUND', 404))
    await expect(deliver('u-1', e)).rejects.toThrow('gone')
    expect((await listOutbox('u-1'))[0]).toMatchObject({ refused: true })
    expect(kept()).toHaveLength(1)

    post.mockResolvedValueOnce(row('m'))
    await deliver('u-1', e)
    expect(post.mock.calls[1]?.[1].attachmentUploadIds).toEqual(['new'])
  })

  it('stops trying on its own when a file is gone', async () => {
    const e = await queue('m', 'a')
    disk.clear()
    await expect(deliver('u-1', e)).rejects.toThrow('a.jpg')
    expect(upload).not.toHaveBeenCalled()
    expect((await listOutbox('u-1'))[0]?.refused).toBe(true)
  })

  it('does not hold back the texts behind an upload that fails', async () => {
    await queue('m', 'a')
    await addToOutbox('u-1', entry('t'))
    upload.mockRejectedValue(noSignal())
    post.mockResolvedValue(row('t'))
    expect(await flushOutbox('u-1')).toBe(1)
    expect((await listOutbox('u-1')).map((e) => e.clientMessageId)).toEqual(['m'])
  })

  it('deletes the copies on discard', async () => {
    await queue('m', 'a')
    await removeFromOutbox('u-1', 'm')
    expect(kept()).toEqual([])
  })

  it("sweeps this user's leftovers only, and nothing when the queue can't be read", async () => {
    await queue('m', 'a')
    disk.set('file:///docs/chat-outbox/u-1/crashed/0.jpg', 'AAAA')
    disk.set('file:///docs/chat-outbox/u-2/x/0.jpg', 'AAAA')
    ;(AsyncStorage.getItem as jest.Mock).mockRejectedValueOnce(new Error('busy'))
    await sweepOutboxFiles('u-1')
    expect(kept()).toHaveLength(3)
    await sweepOutboxFiles('u-1')
    expect(kept()).toEqual([
      'file:///docs/chat-outbox/u-1/m/0.jpg',
      'file:///docs/chat-outbox/u-2/x/0.jpg',
    ])
  })
})
