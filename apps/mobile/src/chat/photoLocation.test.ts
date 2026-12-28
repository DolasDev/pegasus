import * as FileSystem from 'expo-file-system/legacy'
import { findGps, stripLocation } from './photoLocation'

const disk = (FileSystem as unknown as { __files: Map<string, string> }).__files

/** An Exif block with an orientation, and a latitude of 12 / 34 / 56 at the end. */
function exif(little: boolean): Buffer {
  const b = Buffer.alloc(6 + 8 + 30 + 30 + 24)
  const u16 = (v: number, at: number) => (little ? b.writeUInt16LE(v, at) : b.writeUInt16BE(v, at))
  const u32 = (v: number, at: number) => (little ? b.writeUInt32LE(v, at) : b.writeUInt32BE(v, at))
  const T = 6
  b.write('Exif\0\0', 0, 'latin1')
  b.write(little ? 'II' : 'MM', T, 'latin1')
  u16(42, T + 2)
  u32(8, T + 4)
  const entry = (at: number, tag: number, type: number, count: number) => {
    u16(tag, at)
    u16(type, at + 2)
    u32(count, at + 4)
  }
  u16(2, T + 8) // first directory: orientation 6, pointer to GPS at 38
  entry(T + 10, 0x0112, 3, 1)
  u16(6, T + 18)
  entry(T + 22, 0x8825, 4, 1)
  u32(38, T + 30)
  u16(2, T + 38) // GPS directory: "N", three rationals at 68
  entry(T + 40, 1, 2, 2)
  b.write('N\0', T + 48, 'latin1')
  entry(T + 52, 2, 5, 3)
  u32(68, T + 60)
  ;[12, 1, 34, 1, 56, 1].forEach((v, i) => u32(v, T + 68 + i * 4))
  return b
}

describe.each([true, false])('stripLocation (little-endian: %s)', (little) => {
  it('clears the position and nothing else, keeping the size', () => {
    const head = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 104])
    const block = exif(little)
    const tail = Buffer.from('EExif picture bytes')
    disk.set('file:///p.jpg', Buffer.concat([head, block, tail]).toString('base64'))
    stripLocation('file:///p.jpg')

    const after = Buffer.from(disk.get('file:///p.jpg') as string, 'base64')
    const gps = head.length + 6 + 38
    const gpsEnd = head.length + block.length
    expect(after.subarray(0, gps)).toEqual(Buffer.concat([head, block]).subarray(0, gps))
    expect(after.subarray(gps, gps + 26).every((x) => x === 0)).toBe(true)
    expect(after.subarray(gpsEnd - 24, gpsEnd).every((x) => x === 0)).toBe(true)
    expect(after.subarray(gpsEnd)).toEqual(tail)
    expect(findGps(new Uint8Array(after)).every((r) => r.length === 2)).toBe(true)
  })
})

it('finds nothing in a file without Exif, and survives a cut-off one', () => {
  expect(findGps(new Uint8Array(Buffer.from('no such block: Exif')))).toEqual([])
  const whole = exif(true)
  for (let n = 0; n < whole.length; n++) {
    for (const r of findGps(new Uint8Array(whole.subarray(0, n)))) {
      expect(r.start + r.length).toBeLessThanOrEqual(n)
    }
  }
})
