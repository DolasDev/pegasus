import { Platform } from 'react-native'
import * as DocumentPicker from 'expo-document-picker'
import * as FileSystem from 'expo-file-system/legacy'
import * as ImagePicker from 'expo-image-picker'
import { stripLocation } from './photoLocation'
import { canTakePhoto, pickDocuments, pickPhotos, sniffImageType, takePhoto } from './pickFiles'

jest.mock('./photoLocation', () => ({ stripLocation: jest.fn() }))
const strip = stripLocation as jest.Mock
const disk = (FileSystem as unknown as { __files: Map<string, string> }).__files
const b64 = (bytes: number[], pad = 20) =>
  Buffer.from([...bytes, ...new Array<number>(pad).fill(0)]).toString('base64')
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0))
const JPEG = b64([0xff, 0xd8, 0xff, 0xe0])
const PNG = b64([0x89, ...ascii('PNG')])
const HEIC = b64([0, 0, 0, 24, ...ascii('ftypheic')])

const library = ImagePicker.launchImageLibraryAsync as jest.Mock
const camera = ImagePicker.launchCameraAsync as jest.Mock
const documents = DocumentPicker.getDocumentAsync as jest.Mock

beforeEach(() => disk.clear())

describe('sniffImageType', () => {
  it('knows the types chat allows, and nothing else', () => {
    expect(sniffImageType(JPEG)).toBe('image/jpeg')
    expect(sniffImageType(PNG)).toBe('image/png')
    expect(sniffImageType(HEIC)).toBe('image/heic')
    expect(sniffImageType(b64(ascii('GIF89a')))).toBe('image/gif')
    expect(sniffImageType(b64([...ascii('RIFF'), 1, 2, 3, 4, ...ascii('WEBP')]))).toBe('image/webp')
    expect(sniffImageType(b64(ascii('BM')))).toBeNull()
    expect(sniffImageType('')).toBeNull()
  })
})

describe('pickPhotos', () => {
  it('trusts the bytes on disk, not the original the Android picker still describes', async () => {
    disk.set('file:///cache/x.jpeg', JPEG)
    library.mockResolvedValueOnce({
      canceled: false,
      assets: [
        {
          uri: 'file:///cache/x.jpeg',
          fileName: 'IMG_1.heic',
          mimeType: 'image/heic',
          fileSize: 9_999_999,
        },
      ],
    })
    const { files, problems } = await pickPhotos(10)
    expect(problems).toEqual([])
    expect(files).toEqual([
      expect.objectContaining({ filename: 'IMG_1.jpg', mimeType: 'image/jpeg', sizeBytes: 24 }),
    ])
  })

  it('asks for a JPEG: compatible on iOS, re-encoded on Android', async () => {
    await pickPhotos(4)
    const options = library.mock.calls[0][0] as ImagePicker.ImagePickerOptions
    expect(options).toMatchObject({
      preferredAssetRepresentationMode: 'compatible',
      selectionLimit: 4,
    })
    expect(options.quality).toBeLessThan(1)
  })

  it('sends a photo that is still HEIC as HEIC', async () => {
    disk.set('file:///cache/x.heic', HEIC)
    library.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///cache/x.heic', fileName: 'IMG_2.HEIC' }],
    })
    expect((await pickPhotos(10)).files[0]).toMatchObject({
      filename: 'IMG_2.heic',
      mimeType: 'image/heic',
    })
  })

  it('keeps the good ones, says why not for the rest, and stops at the limit', async () => {
    disk.set('file:///a', JPEG)
    disk.set('file:///b', b64(ascii('BM')))
    disk.set('file:///c', JPEG)
    library.mockResolvedValueOnce({
      canceled: false,
      assets: [
        { uri: 'file:///a', fileName: 'a.jpg' },
        { uri: 'file:///b', fileName: 'b.bmp' },
        { uri: 'file:///c', fileName: 'c.jpg' },
      ],
    })
    const { files, problems } = await pickPhotos(2)
    expect(files.map((f) => f.filename)).toEqual(['a.jpg'])
    expect(problems).toEqual([
      'Up to 10 files per message',
      expect.stringMatching(/^b\.bmp: Only photos, PDF/),
    ])
  })
})

describe('location', () => {
  const pickFile = (name: string, mimeType: string) => {
    disk.set(`file:///cache/${name}`, JPEG)
    documents.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: `file:///cache/${name}`, name, mimeType }],
    })
    return pickDocuments(10)
  }

  it('is taken out of every image, even one picked as a file', async () => {
    disk.set('file:///a', JPEG)
    library.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///a', fileName: 'a' }],
    })
    await pickPhotos(1)
    camera.mockResolvedValueOnce({ canceled: false, assets: [{ uri: 'file:///a' }] })
    await takePhoto(1)
    expect(strip).toHaveBeenCalledTimes(2)
    await pickFile('b.heic', 'image/heic')
    expect(strip).toHaveBeenLastCalledWith('file:///cache/b.heic')
    await pickFile('c.pdf', 'application/pdf')
    expect(strip).toHaveBeenCalledTimes(3)
  })

  it('stops the photo when it cannot be taken out', async () => {
    strip.mockImplementationOnce(() => {
      throw new Error('read-only')
    })
    const { files, problems } = await pickFile('d.jpg', 'image/jpeg')
    expect(files).toEqual([])
    expect(problems).toEqual(['d.jpg: Couldn’t read this file'])
  })
})

describe('takePhoto', () => {
  it('names the photo by its time', async () => {
    disk.set('file:///cam.jpg', PNG)
    camera.mockResolvedValueOnce({ canceled: false, assets: [{ uri: 'file:///cam.jpg' }] })
    const { files } = await takePhoto(1)
    expect(files[0]?.filename).toMatch(/^photo-\d{8}-\d{4}\.png$/)
  })
})

describe('pickDocuments', () => {
  it('takes the type from the name and the size from the file', async () => {
    disk.set('file:///cache/r.csv', b64(ascii('a,b')))
    documents.mockResolvedValueOnce({
      canceled: false,
      assets: [
        { uri: 'file:///cache/r.csv', name: 'r.csv', mimeType: 'text/comma-separated-values' },
        { uri: 'file:///cache/gone.pdf', name: 'gone.pdf', mimeType: 'application/pdf' },
      ],
    })
    const { files, problems } = await pickDocuments(10)
    expect(files).toEqual([expect.objectContaining({ mimeType: 'text/csv', sizeBytes: 23 })])
    expect(problems).toEqual(['gone.pdf: The file is empty or its size is missing'])
  })
})

describe('canTakePhoto', () => {
  const { OS, Version } = Platform
  const set = (os: string, version: number | string) => {
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => os })
    Object.defineProperty(Platform, 'Version', { configurable: true, get: () => version })
  }
  afterAll(() => set(OS, Version))

  it('is off before Android 10, where the camera needs a permission we block', () => {
    set('android', 28)
    expect(canTakePhoto()).toBe(false)
    set('android', 29)
    expect(canTakePhoto()).toBe(true)
    set('ios', '18.0')
    expect(canTakePhoto()).toBe(true)
    set('web', 0)
    expect(canTakePhoto()).toBe(false)
  })
})
