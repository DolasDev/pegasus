import { File } from 'expo-file-system'

// ---------------------------------------------------------------------------
// Takes the GPS position out of a photo before it is sent (Steve, 2026-12-25):
// the privacy page says the app collects no location, but a phone's camera may
// write one into the picture, and the Android picker keeps it when it
// re-encodes.
//
// A JPEG and a HEIC both hold it in an Exif block: "Exif\0\0", then a TIFF
// structure whose first directory points to a GPS directory. That directory and
// its values are overwritten with zeros, in place, so the file keeps its size
// and everything else in it, the rotation included.
// ---------------------------------------------------------------------------

type Range = { start: number; length: number }

const GPS_POINTER = 0x8825
/** Bytes per value, by TIFF type number. */
const TYPE_SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8]
const EXIF_MARK = [0x45, 0x78, 0x69, 0x66, 0, 0] // "Exif\0\0"

/** Where the GPS data of the TIFF structure at `tiff` is. */
function gpsInTiff(view: DataView, tiff: number): Range[] {
  const end = view.byteLength
  if (tiff + 8 > end) return []
  const order = view.getUint16(tiff)
  if (order !== 0x4949 && order !== 0x4d4d) return []
  const little = order === 0x4949
  const u16 = (at: number) => (at + 2 <= end ? view.getUint16(at, little) : 0)
  const u32 = (at: number) => (at + 4 <= end ? view.getUint32(at, little) : 0)
  if (u16(tiff + 2) !== 42) return []

  const found: Range[] = []
  const add = (start: number, length: number) => {
    if (start < end) found.push({ start, length: Math.min(length, end - start) })
  }
  const first = tiff + u32(tiff + 4)
  for (let i = 0; i < u16(first); i++) {
    const entry = first + 2 + i * 12
    if (entry + 12 > end) break
    if (u16(entry) !== GPS_POINTER) continue
    const gps = tiff + u32(entry + 8)
    const count = u16(gps)
    for (let j = 0; j < count; j++) {
      const value = gps + 2 + j * 12
      if (value + 12 > end) break
      const size = (TYPE_SIZE[u16(value + 2)] ?? 0) * u32(value + 4)
      // Up to 4 bytes sit in the entry itself, which is cleared below.
      if (size > 4) add(tiff + u32(value + 8), size)
    }
    add(gps, 2 + count * 12)
  }
  return found
}

/** Every stretch of GPS data in an image file. A file can hold several Exif blocks. */
export function findGps(bytes: Uint8Array): Range[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const found: Range[] = []
  for (let i = bytes.indexOf(0x45); i >= 0; i = bytes.indexOf(0x45, i + 1)) {
    if (EXIF_MARK.every((b, n) => bytes[i + n] === b)) found.push(...gpsInTiff(view, i + 6))
  }
  return found
}

/** Clears the GPS data in the file. Throws when it can't, so the photo isn't sent. */
export function stripLocation(uri: string): void {
  const file = new File(uri)
  const handle = file.open()
  try {
    for (const { start, length } of findGps(handle.readBytes(file.size))) {
      handle.offset = start
      handle.writeBytes(new Uint8Array(length))
    }
  } finally {
    handle.close()
  }
}
