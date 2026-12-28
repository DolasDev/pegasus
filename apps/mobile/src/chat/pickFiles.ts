import { Platform } from 'react-native'
import * as Crypto from 'expo-crypto'
import * as DocumentPicker from 'expo-document-picker'
import * as FileSystem from 'expo-file-system/legacy'
import * as ImagePicker from 'expo-image-picker'
import { DomainError, MAX_CHAT_ATTACHMENTS } from '@pegasus/domain'
import { checkFile, type PickedFile } from './files'
import { stripLocation } from './photoLocation'

// ---------------------------------------------------------------------------
// The three ways to add a file to a chat message. Neither the photo library nor
// the file picker needs a permission (both are the system's own picker); the
// camera does, and the caller asks for it first (services/permissions).
//
// Photos should go out as JPEG, because our converter and most browsers can't
// read an iPhone's HEIC. What the picker does (expo-image-picker 55 source):
//   • iOS hands a library HEIC over untouched, whatever the quality, unless the
//     `Compatible` representation is asked for;
//   • Android re-encodes when quality < 1, but still reports the ORIGINAL's
//     name, type and size, and puts JPEG bytes in a file ending .webp or .gif.
// So a photo's type is read from its first bytes. One that is still HEIC is
// sent as HEIC, which arrives as a file to download.
// ---------------------------------------------------------------------------

export type PickResult = {
  files: PickedFile[]
  /** Why something wasn't added, ready to show. */
  problems: string[]
}

/** Below 1, or Android sends the original (possibly HEIC) under a JPEG name. */
const PHOTO_QUALITY = 0.8

/**
 * Before Android 10 the camera also needs WRITE_EXTERNAL_STORAGE, which this
 * app blocks, so taking a photo can't work there.
 */
export function canTakePhoto(): boolean {
  if (Platform.OS === 'android') return Number(Platform.Version) >= 29
  return Platform.OS === 'ios'
}

const EXTENSION: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/heic': 'heic',
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** Not `atob`: nothing shows the phone's engine has it, and Jest would hide that. */
function fromBase64(base64: string): number[] {
  const bytes: number[] = []
  let bits = 0
  let held = 0
  for (const char of base64) {
    const value = BASE64.indexOf(char)
    if (value < 0) continue // padding or a line break
    bits = ((bits << 6) | value) & 0xffff
    held += 6
    if (held >= 8) {
      held -= 8
      bytes.push((bits >> held) & 0xff)
    }
  }
  return bytes
}

/** The image type a file's leading bytes declare, or null. Takes base64. */
export function sniffImageType(base64: string): string | null {
  const b = fromBase64(base64)
  const text = (from: number, to: number) => String.fromCharCode(...b.slice(from, to))
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b[0] === 0x89 && text(1, 4) === 'PNG') return 'image/png'
  if (text(0, 4) === 'GIF8') return 'image/gif'
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'image/webp'
  if (text(4, 8) === 'ftyp' && /^(hei|hev|mif1|msf1)/.test(text(8, 12))) return 'image/heic'
  return null
}

async function photoType(uri: string): Promise<string | null> {
  const head = await FileSystem.readAsStringAsync(uri, {
    encoding: FileSystem.EncodingType.Base64,
    position: 0,
    length: 12,
  })
  return sniffImageType(head)
}

const two = (n: number) => String(n).padStart(2, '0')

/** "photo-20261225-0905.jpg": the camera's own name is a random id. */
function cameraName(now: Date): string {
  const day = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}`
  return `photo-${day}-${two(now.getHours())}${two(now.getMinutes())}`
}

type Candidate = { uri: string; name: string; mimeType: string }

/** Checks each file; the ones that can't be sent become problems. */
async function check(
  candidates: readonly Candidate[],
  room: number,
  resolve: (c: Candidate) => Promise<Candidate>,
): Promise<PickResult> {
  const result: PickResult = { files: [], problems: [] }
  if (candidates.length > room) {
    result.problems.push(`Up to ${MAX_CHAT_ATTACHMENTS} files per message`)
  }
  for (const c of candidates.slice(0, room)) {
    try {
      const { uri, name, mimeType } = await resolve(c)
      const file = await checkFile({ key: Crypto.randomUUID(), uri, filename: name, mimeType })
      // The picker's copy in our cache, never the driver's own photo.
      if (file.mimeType.startsWith('image/')) stripLocation(file.uri)
      result.files.push(file)
    } catch (error) {
      const why = error instanceof DomainError ? error.message : 'Couldn’t read this file'
      result.problems.push(`${c.name}: ${why}`)
    }
  }
  return result
}

/** Renames a photo after what it really is. */
async function asPhoto(c: Candidate): Promise<Candidate> {
  const type = await photoType(c.uri)
  if (!type) return { ...c, name: 'photo', mimeType: '' }
  const stem = c.name.replace(/\.[^.]*$/, '') || 'photo'
  return { uri: c.uri, name: `${stem}.${EXTENSION[type]}`, mimeType: type }
}

/** Opens the camera. The caller has already got the camera permission. */
export async function takePhoto(room: number): Promise<PickResult> {
  const res = await ImagePicker.launchCameraAsync({
    mediaTypes: ['images'],
    quality: PHOTO_QUALITY,
  })
  if (res.canceled) return { files: [], problems: [] }
  const name = cameraName(new Date())
  return check(
    res.assets.map((a) => ({ uri: a.uri, name, mimeType: '' })),
    room,
    asPhoto,
  )
}

export async function pickPhotos(room: number): Promise<PickResult> {
  const res = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    quality: PHOTO_QUALITY,
    allowsMultipleSelection: true,
    selectionLimit: room,
    preferredAssetRepresentationMode:
      ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
  })
  if (res.canceled) return { files: [], problems: [] }
  return check(
    res.assets.map((a, i) => ({ uri: a.uri, name: a.fileName ?? `photo-${i + 1}`, mimeType: '' })),
    room,
    asPhoto,
  )
}

/**
 * Any file. The picker isn't told which types are allowed, because Android greys
 * out a CSV its provider labels differently; the check afterwards says why not.
 */
export async function pickDocuments(room: number): Promise<PickResult> {
  const res = await DocumentPicker.getDocumentAsync({
    type: '*/*',
    multiple: true,
    copyToCacheDirectory: true,
  })
  if (res.canceled) return { files: [], problems: [] }
  return check(
    res.assets.map((a) => ({ uri: a.uri, name: a.name, mimeType: a.mimeType ?? '' })),
    room,
    (c) => Promise.resolve(c),
  )
}
