import { describe, it, expect } from 'vitest'
import { DomainError } from '../../shared/errors'
import {
  CHAT_ENTITY_TYPES,
  MAX_CHAT_BODY_LENGTH,
  parseChatRoomRef,
  validateChatBody,
  isValidClientMessageId,
  parseMentions,
  splitMentions,
  formatMentionToken,
  resolveChatScope,
  resolveRecipients,
  chatPushContent,
  driverChatPushContent,
  driverRoomAccess,
  isMappedDriver,
  CHAT_ATTACHMENT_TYPES,
  MAX_CHAT_ATTACHMENTS,
  MAX_CHAT_ATTACHMENT_BYTES,
  validateChatAttachment,
  validateChatMessageBody,
  chatAttachmentKind,
  chatAttachmentHasPreview,
  chatAttachmentMimeType,
  attachmentPlaceholder,
} from '../index'

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn()
  } catch (err) {
    if (err instanceof DomainError) return err.code
    throw err
  }
  return undefined
}

describe('parseChatRoomRef', () => {
  it('accepts a shipment keyed by a positive order number', () => {
    expect(parseChatRoomRef('shipment', '12345')).toEqual({
      entityType: 'shipment',
      entityId: '12345',
    })
  })

  it('supports shipment and driver rooms only', () => {
    expect(CHAT_ENTITY_TYPES).toEqual(['shipment', 'driver'])
    expect(codeOf(() => parseChatRoomRef('move', 'a1b2'))).toBe('CHAT_UNSUPPORTED_ENTITY')
    expect(codeOf(() => parseChatRoomRef('', '1'))).toBe('CHAT_UNSUPPORTED_ENTITY')
  })

  it.each(['0', '-4', '01', '1.5', 'abc', '', ' 12', '2147483648', '99999999999'])(
    'rejects order number %j',
    (raw) => {
      expect(codeOf(() => parseChatRoomRef('shipment', raw))).toBe('CHAT_INVALID_ENTITY_ID')
    },
  )

  it('accepts the largest SQL Server int', () => {
    expect(parseChatRoomRef('shipment', '2147483647').entityId).toBe('2147483647')
  })

  it('accepts a driver room keyed by the login id, lower-cased to one spelling', () => {
    expect(parseChatRoomRef('driver', '3F2504E0-4F89-41D3-9A0C-0305E82C3301')).toEqual({
      entityType: 'driver',
      entityId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
    })
  })

  it.each([
    '',
    '12345',
    'not-a-uuid',
    '3f2504e0-4f89-41d3-9a0c-0305e82c330',
    ' 3f2504e0-4f89-41d3-9a0c-0305e82c3301',
  ])('rejects driver id %j', (raw) => {
    expect(codeOf(() => parseChatRoomRef('driver', raw))).toBe('CHAT_INVALID_ENTITY_ID')
  })
})

describe('isMappedDriver', () => {
  it('needs a non-zero longhaul or local driver id', () => {
    expect(isMappedDriver({ longhaulDriverId: 12, localDriverEmployeeId: null })).toBe(true)
    expect(isMappedDriver({ longhaulDriverId: null, localDriverEmployeeId: 7 })).toBe(true)
    expect(isMappedDriver({ longhaulDriverId: 0, localDriverEmployeeId: 0 })).toBe(false)
    expect(isMappedDriver({ longhaulDriverId: null, localDriverEmployeeId: null })).toBe(false)
  })
})

describe('driverRoomAccess', () => {
  it('lets Operations users into every driver room', () => {
    expect(driverRoomAccess({ userId: 'ops', isOperations: true }, 'drv')).toBe('ops')
  })

  it('lets the driver into their own room only', () => {
    expect(driverRoomAccess({ userId: 'drv', isOperations: false }, 'drv')).toBe('self')
    expect(driverRoomAccess({ userId: 'other', isOperations: false }, 'drv')).toBeNull()
  })

  it('an Operations user who is the subject is treated as Operations', () => {
    expect(driverRoomAccess({ userId: 'drv', isOperations: true }, 'drv')).toBe('ops')
  })
})

describe('validateChatBody', () => {
  it('trims surrounding whitespace and normalizes CRLF', () => {
    expect(validateChatBody('  hello\r\nthere  ')).toBe('hello\nthere')
  })

  it.each([undefined, null, 42, '', '   ', '\n\t'])('rejects empty body %j', (raw) => {
    expect(codeOf(() => validateChatBody(raw))).toBe('CHAT_BODY_EMPTY')
  })

  it('accepts exactly the maximum length and rejects one more', () => {
    expect(validateChatBody('x'.repeat(MAX_CHAT_BODY_LENGTH))).toHaveLength(MAX_CHAT_BODY_LENGTH)
    expect(codeOf(() => validateChatBody('x'.repeat(MAX_CHAT_BODY_LENGTH + 1)))).toBe(
      'CHAT_BODY_TOO_LONG',
    )
  })
})

describe('isValidClientMessageId', () => {
  it.each(['0f8fad5b-d9cb-469f-a165-70867728950e', 'abcdEFGH', 'a'.repeat(64), 'm_1-2_3x'])(
    'accepts %j',
    (raw) => expect(isValidClientMessageId(raw)).toBe(true),
  )

  it.each([undefined, 7, '', 'short', 'a'.repeat(65), 'has space', 'semi;colon'])(
    'rejects %j',
    (raw) => expect(isValidClientMessageId(raw)).toBe(false),
  )
})

describe('splitMentions', () => {
  it('cuts a body into text and mention segments', () => {
    expect(splitMentions('hi @[Ann Lee](u-2), see @[Bo](u-1)')).toEqual([
      { kind: 'text', text: 'hi ' },
      { kind: 'mention', name: 'Ann Lee', userId: 'u-2' },
      { kind: 'text', text: ', see ' },
      { kind: 'mention', name: 'Bo', userId: 'u-1' },
    ])
  })

  it('handles a body that starts with, or is only, adjacent tokens', () => {
    expect(splitMentions('@[A](u-1)@[B](u-2)')).toEqual([
      { kind: 'mention', name: 'A', userId: 'u-1' },
      { kind: 'mention', name: 'B', userId: 'u-2' },
    ])
  })

  it('returns plain text whole, and nothing for an empty body', () => {
    expect(splitMentions('no tokens @here')).toEqual([{ kind: 'text', text: 'no tokens @here' }])
    expect(splitMentions('')).toEqual([])
  })
})

describe('formatMentionToken', () => {
  it('builds a token that parses back to the same user', () => {
    const token = formatMentionToken('Ann Lee', 'u-2')
    expect(token).toBe('@[Ann Lee](u-2)')
    expect(parseMentions(token, new Set(['u-2']))).toEqual(['u-2'])
  })

  it('strips characters the token cannot carry and caps the name', () => {
    expect(formatMentionToken('a]b\nc', 'u-1')).toBe('@[a b c](u-1)')
    expect(formatMentionToken('x'.repeat(150), 'u-1')).toBe(`@[${'x'.repeat(100)}](u-1)`)
    expect(formatMentionToken(' ] ', 'u-1')).toBe('@[user](u-1)')
  })
})

describe('parseMentions', () => {
  const known = new Set(['u-1', 'u-2'])

  it('returns mentioned user ids in order of first appearance, de-duplicated', () => {
    const body = 'hi @[Ann Lee](u-2) and @[Bo](u-1), also @[Ann Lee](u-2)'
    expect(parseMentions(body, known)).toEqual(['u-2', 'u-1'])
  })

  it('drops ids that are not mentionable in this room', () => {
    expect(parseMentions('@[Eve](u-9) @[Bo](u-1)', known)).toEqual(['u-1'])
  })

  it('ignores plain @words and malformed tokens', () => {
    expect(parseMentions('email bo@x.com @Bo @[Bo] (u-1) @[](u-1)', known)).toEqual([])
  })
})

describe('resolveChatScope (D1: by role, not employment status)', () => {
  it('a driver-only login gets driver scope', () => {
    expect(resolveChatScope(['driver'])).toBe('driver')
  })

  it('a login with no roles gets driver scope (fail closed)', () => {
    expect(resolveChatScope([])).toBe('driver')
  })

  it('any other role makes the caller an employee, even alongside driver', () => {
    expect(resolveChatScope(['sales'])).toBe('employee')
    expect(resolveChatScope(['driver', 'billing_manager'])).toBe('employee')
  })
})

describe('resolveRecipients', () => {
  const base = {
    authorId: 'a',
    followerIds: [] as string[],
    mutedIds: [] as string[],
    mentionedIds: [] as string[],
    assignedUserIds: [] as string[],
  }

  it('unions followers, mentioned and assigned users, minus the author', () => {
    expect(
      resolveRecipients({
        ...base,
        followerIds: ['f', 'a'],
        mentionedIds: ['m'],
        assignedUserIds: ['d', 'f'],
      }),
    ).toEqual(['d', 'f', 'm'])
  })

  it('muting silences followers and assigned users', () => {
    expect(
      resolveRecipients({
        ...base,
        followerIds: ['f'],
        assignedUserIds: ['d'],
        mutedIds: ['f', 'd'],
      }),
    ).toEqual([])
  })

  it('a mention gets through a mute', () => {
    expect(resolveRecipients({ ...base, mentionedIds: ['m'], mutedIds: ['m'] })).toEqual(['m'])
  })

  it('never notifies the author, even when they mention themselves', () => {
    expect(resolveRecipients({ ...base, mentionedIds: ['a'] })).toEqual([])
  })
})

describe('chatPushContent (D5: never the message text)', () => {
  it('names the order and the author', () => {
    expect(chatPushContent({ orderNum: '123', authorName: 'Ann Lee', mentioned: false })).toEqual({
      title: '#123',
      body: 'New message from Ann Lee',
    })
  })

  it('says so when the recipient was mentioned', () => {
    expect(chatPushContent({ orderNum: '9', authorName: 'Bo', mentioned: true }).body).toBe(
      'Bo mentioned you',
    )
  })

  it('falls back to a generic author name', () => {
    expect(chatPushContent({ orderNum: '9', authorName: '  ', mentioned: false }).body).toBe(
      'New message from a teammate',
    )
  })
})

describe('driverChatPushContent (never the message text)', () => {
  it('the driver sees "Dispatch"; the office sees the driver', () => {
    expect(
      driverChatPushContent({
        driverName: 'Dan',
        authorName: 'Ann',
        mentioned: false,
        recipientIsDriver: true,
      }),
    ).toEqual({ title: 'Dispatch', body: 'New message from Ann' })
    expect(
      driverChatPushContent({
        driverName: 'Dan',
        authorName: 'Dan',
        mentioned: true,
        recipientIsDriver: false,
      }),
    ).toEqual({ title: 'Driver chat · Dan', body: 'Dan mentioned you' })
  })

  it('falls back to generic names', () => {
    expect(
      driverChatPushContent({
        driverName: ' ',
        authorName: '',
        mentioned: false,
        recipientIsDriver: false,
      }),
    ).toEqual({ title: 'Driver chat · a driver', body: 'New message from a teammate' })
  })
})

describe('validateChatAttachment', () => {
  const ok = { filename: 'photo.jpg', mimeType: 'image/jpeg', sizeBytes: 1000 }

  it('accepts a listed type within the size limit and trims the name', () => {
    expect(validateChatAttachment({ ...ok, filename: '  photo.jpg ' })).toEqual(ok)
    expect(MAX_CHAT_ATTACHMENTS).toBe(10)
    expect(MAX_CHAT_ATTACHMENT_BYTES).toBe(25 * 1024 * 1024)
    expect(validateChatAttachment({ ...ok, sizeBytes: MAX_CHAT_ATTACHMENT_BYTES }).sizeBytes).toBe(
      MAX_CHAT_ATTACHMENT_BYTES,
    )
  })

  it('keeps only the last path segment and drops control characters from the name', () => {
    expect(validateChatAttachment({ ...ok, filename: 'C:\\tmp\\a\r\n.jpg' }).filename).toBe('a.jpg')
    expect(validateChatAttachment({ ...ok, filename: '../../b.jpg' }).filename).toBe('b.jpg')
  })

  it.each([
    'image/svg+xml',
    'text/html',
    'video/mp4',
    'application/zip',
    'application/octet-stream',
    'image/jpeg; charset=x',
    '',
    undefined,
  ])('rejects the type %j', (mimeType) => {
    expect(codeOf(() => validateChatAttachment({ ...ok, mimeType }))).toBe(
      'CHAT_ATTACHMENT_TYPE_NOT_ALLOWED',
    )
  })

  it.each([0, -1, 1.5, Number.NaN, '10', undefined])('rejects the size %j', (sizeBytes) => {
    expect(codeOf(() => validateChatAttachment({ ...ok, sizeBytes }))).toBe(
      'CHAT_ATTACHMENT_INVALID_SIZE',
    )
  })

  it('rejects a file over the limit and a missing or overlong name', () => {
    expect(
      codeOf(() => validateChatAttachment({ ...ok, sizeBytes: MAX_CHAT_ATTACHMENT_BYTES + 1 })),
    ).toBe('CHAT_ATTACHMENT_TOO_LARGE')
    for (const filename of ['', '  ', 'a/', undefined, 'x'.repeat(256)]) {
      expect(codeOf(() => validateChatAttachment({ ...ok, filename }))).toBe(
        'CHAT_ATTACHMENT_INVALID_NAME',
      )
    }
  })
})

describe('chat attachment types', () => {
  it('shows browser-readable pictures as images, everything else as a file', () => {
    expect(chatAttachmentKind('image/png')).toBe('image')
    // HEIC can't be decoded by the converter or most browsers: a file tile.
    expect(chatAttachmentKind('image/heic')).toBe('file')
    expect(chatAttachmentKind('application/pdf')).toBe('file')
  })

  it('expects a rendered preview for images and PDFs only', () => {
    expect(chatAttachmentHasPreview('image/jpeg')).toBe(true)
    expect(chatAttachmentHasPreview('application/pdf')).toBe(true)
    expect(chatAttachmentHasPreview('image/heif')).toBe(false)
    expect(chatAttachmentHasPreview('text/csv')).toBe(false)
  })

  it('works out the type from the extension when the browser gives none', () => {
    expect(chatAttachmentMimeType('IMG_1.HEIC', '')).toBe('image/heic')
    expect(chatAttachmentMimeType('a.JPG', 'image/jpeg')).toBe('image/jpeg')
    // Windows browsers report CSV as an Excel type when Excel is installed.
    expect(chatAttachmentMimeType('a.csv', 'application/vnd.ms-excel')).toBe('text/csv')
    expect(chatAttachmentMimeType('a.exe', '')).toBeNull()
    expect(chatAttachmentMimeType('a.svg', 'image/svg+xml')).toBeNull()
    expect(chatAttachmentMimeType('noext', '')).toBeNull()
    expect(chatAttachmentMimeType('constructor', '')).toBeNull()
  })

  it('lists exactly the agreed types', () => {
    expect(CHAT_ATTACHMENT_TYPES).toHaveLength(13)
  })
})

describe('validateChatMessageBody', () => {
  it('allows an empty body only when there are files', () => {
    expect(validateChatMessageBody('  ', 1)).toBe('')
    expect(validateChatMessageBody(undefined, 2)).toBe('')
    expect(validateChatMessageBody(' hi ', 1)).toBe('hi')
    expect(codeOf(() => validateChatMessageBody('  ', 0))).toBe('CHAT_BODY_EMPTY')
    expect(codeOf(() => validateChatMessageBody('x'.repeat(4001), 1))).toBe('CHAT_BODY_TOO_LONG')
  })
})

describe('attachmentPlaceholder', () => {
  const img = { filename: 'a.jpg', mimeType: 'image/jpeg' }
  const pdf = { filename: 'bol.pdf', mimeType: 'application/pdf' }
  it('describes what was sent', () => {
    expect(attachmentPlaceholder([img])).toBe('Photo')
    expect(attachmentPlaceholder([img, img, img])).toBe('3 photos')
    expect(attachmentPlaceholder([pdf])).toBe('bol.pdf')
    expect(attachmentPlaceholder([pdf, img])).toBe('2 files')
    expect(attachmentPlaceholder([{ filename: 'x.heic', mimeType: 'image/heic' }])).toBe('Photo')
    expect(attachmentPlaceholder([])).toBe('')
  })
})
