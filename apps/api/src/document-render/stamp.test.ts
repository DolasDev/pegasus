import { describe, it, expect, beforeAll } from 'vitest'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { renderDocument, stampDocument, type ChildCommand } from './render'
import type {
  CertificateData,
  EsignField,
  RenderSuccess,
  StampPlacement,
  StampSuccess,
} from './contract'
import { loadPlatformTemplate } from './templates'
import type * as PdfJsModule from 'pdfjs-dist/legacy/build/pdf.mjs'

// Real child process, as in render.test.ts: the stamp runs the same
// spawn/compile/overlay path the Lambda does.
const child: ChildCommand = {
  command: process.execPath,
  args: ['--import', 'tsx', path.join(__dirname, 'child-entry.ts')],
}
const TS = 1_764_806_400

const certificate: CertificateData = {
  company: 'Example Van Lines, Inc.',
  documentTitle: 'Rights and Responsibilities receipt',
  documentId: '00000000-0000-4000-8000-000000000001',
  signingRecordId: '00000000-0000-4000-8000-000000000002',
  originalSha256: '0'.repeat(64),
  signer: { name: 'Jane Q. Customer', verifiedBy: 'email', verifiedTo: 'j***@example.com' },
  consent: {
    version: 'esign-disclosure-v1',
    textSha256: 'a'.repeat(64),
    acceptedAt: '2026-12-07 10:00:00 UTC',
  },
  adoptionMethod: 'typed',
  signedAt: '2026-12-07 10:02:00 UTC',
  signers: ['shipper'],
  notCompleted: [],
  events: [
    {
      at: '2026-12-07 09:58:00',
      action: 'otp.verified',
      ip: '203.0.113.7',
      userAgent: 'Mozilla/5.0 (test)',
    },
    { at: '2026-12-07 10:02:00', action: 'document.signed', ip: '203.0.113.7', userAgent: null },
  ],
}

type PdfJs = typeof PdfJsModule
let pdfjs: PdfJs
let receipt: RenderSuccess

beforeAll(async () => {
  // pdf.js 6 draws with Path2D; it must find @napi-rs/canvas's before it loads
  // (as in lib/document-transcode.ts), or the native fill() rejects its paths.
  const canvasLib = await import('@napi-rs/canvas')
  const g = globalThis as unknown as Record<string, unknown>
  for (const name of ['Path2D', 'DOMMatrix', 'ImageData'] as const) g[name] ??= canvasLib[name]
  pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const r = await renderDocument(
    {
      platform: { kind: 'rights-receipt' },
      data: loadPlatformTemplate('rights-receipt').sample,
      creationTimestamp: TS,
    },
    { child },
  )
  if (!r.ok) throw new Error(`render failed: ${r.message}`)
  receipt = r
}, 60_000)

const byId = (id: string): EsignField => {
  const f = receipt.fields.find((x) => x.id === id)
  if (!f) throw new Error(`no field ${id}`)
  return f
}

function stampReq(
  placements: StampPlacement[],
  adoption: unknown = { method: 'typed', name: 'Jane Q. Customer' },
) {
  return {
    stamp: {
      pdfBase64: receipt.pdfBase64,
      pdfSha256: receipt.sha256,
      placements,
      adoption,
      certificate: { ...certificate, originalSha256: receipt.sha256 },
      creationTimestamp: TS,
    },
  }
}

/** Text runs on a page with their PDF-space origin (bottom-left). */
async function textRuns(pdfBase64: string, pageNo: number) {
  const task = pdfjs.getDocument({ data: new Uint8Array(Buffer.from(pdfBase64, 'base64')) })
  const doc = await task.promise
  const page = await doc.getPage(pageNo)
  const content = await page.getTextContent()
  const runs = content.items
    .filter((i): i is typeof i & { str: string; transform: number[] } => 'str' in i)
    .map((i) => ({ str: i.str, x: i.transform[4]!, y: i.transform[5]! }))
  const pages = doc.numPages
  await task.destroy()
  return { runs, pages }
}

const inBox = (run: { x: number; y: number }, f: EsignField) => {
  const bottom = f.pageHeight - f.y - f.h
  return run.x >= f.x - 1 && run.x <= f.x + f.w && run.y >= bottom - 1 && run.y <= bottom + f.h
}

/** A page rendered to RGBA at `scale` px per point (pdf.js + @napi-rs/canvas). */
async function rasterize(pdfBase64: string, pageNo: number, scale: number) {
  const canvasLib = await import('@napi-rs/canvas')
  const task = pdfjs.getDocument({ data: new Uint8Array(Buffer.from(pdfBase64, 'base64')) })
  const doc = await task.promise
  const page = await doc.getPage(pageNo)
  const vp = page.getViewport({ scale })
  const cv = canvasLib.createCanvas(Math.ceil(vp.width), Math.ceil(vp.height))
  const ctx = cv.getContext('2d')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, cv.width, cv.height)
  await page.render({ canvas: null, canvasContext: ctx as never, viewport: vp }).promise
  const img = ctx.getImageData(0, 0, cv.width, cv.height)
  await task.destroy()
  return { data: img.data, width: cv.width }
}

/** Pixels that differ between two renders inside a top-left-origin rect (points). */
function changedPixels(
  a: { data: Uint8ClampedArray; width: number },
  b: { data: Uint8ClampedArray; width: number },
  rect: { x: number; y: number; w: number; h: number },
  scale: number,
) {
  let n = 0
  for (let y = Math.floor(rect.y * scale); y < Math.ceil((rect.y + rect.h) * scale); y++) {
    for (let x = Math.floor(rect.x * scale); x < Math.ceil((rect.x + rect.w) * scale); x++) {
      const i = (y * a.width + x) * 4
      if (Math.abs(a.data[i]! - b.data[i]!) + Math.abs(a.data[i + 2]! - b.data[i + 2]!) > 60) n++
    }
  }
  return n
}

describe('stampDocument (child process)', () => {
  it('stamps typed signature, initials and date inside their boxes and appends the certificate', async () => {
    const sig = byId('shipper.signature')
    const ini = byId('agreement.initials')
    const date = byId('shipper.date')
    const r = await stampDocument(
      stampReq([
        { field: sig, value: { kind: 'signature' } },
        { field: ini, value: { kind: 'initials', text: 'JQC' } },
        { field: date, value: { kind: 'text', text: '2026-12-07' } },
      ]),
      { child },
    )
    expect(r).toMatchObject({ ok: true })
    const s = r as StampSuccess
    expect(s.certificatePages).toBeGreaterThanOrEqual(1)
    expect(s.pageCount).toBe(receipt.pageCount + s.certificatePages)
    expect(s.sha256).toBe(
      createHash('sha256').update(Buffer.from(s.pdfBase64, 'base64')).digest('hex'),
    )
    expect(s.sha256).not.toBe(receipt.sha256)

    const { runs, pages } = await textRuns(s.pdfBase64, sig.page)
    expect(pages).toBe(s.pageCount)
    const find = (needle: string) => runs.filter((r) => r.str.includes(needle))
    expect(find('Jane Q. Customer').some((r) => inBox(r, sig))).toBe(true)
    expect(find('JQC').some((r) => inBox(r, ini))).toBe(true)
    expect(find('2026-12-07').some((r) => inBox(r, date))).toBe(true)

    const cert = await textRuns(s.pdfBase64, receipt.pageCount + 1)
    const certText = cert.runs.map((r) => r.str).join(' ')
    expect(certText).toContain('Certificate of completion')
    expect(certText).toContain(receipt.sha256)
    expect(certText).toContain('otp.verified')
  }, 60_000)

  it.each(['rights-receipt', 'bill-of-lading'] as const)(
    '%s: prints every field label in the top strip the stamp leaves clear, whatever the layout',
    async (kind) => {
      // The initials boxes sit in `grid(align: horizon)`; the label must not
      // inherit that and drift down into the stamp's area (seen on staging).
      const doc =
        kind === 'rights-receipt'
          ? receipt
          : await renderDocument(
              {
                platform: { kind },
                data: loadPlatformTemplate(kind).sample,
                creationTimestamp: TS,
              },
              { child },
            )
      if (!doc.ok) throw new Error(doc.message)
      const labelled = doc.fields.filter((f) => f.label.trim() !== '')
      expect(labelled.map((f) => f.id)).toContain(
        kind === 'rights-receipt' ? 'agreement.initials' : 'valuation.initials',
      )
      for (const f of labelled) {
        const { runs } = await textRuns(doc.pdfBase64, f.page)
        const top = f.pageHeight - f.y
        const run = runs.find(
          (r) =>
            r.str.trim() === f.label.trim() &&
            r.x >= f.x &&
            r.x <= f.x + f.w &&
            r.y < top &&
            r.y > top - f.h,
        )
        expect(run, f.id).toBeDefined()
        // The baseline of a 7pt label padded 3pt sits ~8.5pt below the box top.
        expect(top - run!.y, f.id).toBeLessThan(11)
      }
    },
    60_000,
  )

  it("keeps script initials and a typed signature out of their boxes' printed labels", async () => {
    const sig = byId('shipper.signature')
    const ini = byId('agreement.initials')
    // Great Vibes capitals have tall swashes; "SD" overlapped the label on staging.
    const r = await stampDocument(
      stampReq(
        [
          { field: sig, value: { kind: 'signature' } },
          { field: ini, value: { kind: 'initials', text: 'SD' } },
        ],
        { method: 'typed', name: 'Shelby Kingsley-Dolo' },
      ),
      { child },
    )
    expect(r).toMatchObject({ ok: true })
    const scale = 3
    const before = await rasterize(receipt.pdfBase64, ini.page, scale)
    const after = await rasterize((r as StampSuccess).pdfBase64, ini.page, scale)
    for (const f of [ini, sig]) {
      // The label strip: everything above the stamp's top inset, inside the stroke.
      const strip = { x: f.x + 1, y: f.y + 1, w: f.w - 2, h: 11 }
      expect(changedPixels(before, after, strip, scale), f.id).toBe(0)
      // ...and the value did land in the box below it.
      const body = { x: f.x + 1, y: f.y + 12, w: f.w - 2, h: f.h - 13 }
      expect(changedPixels(before, after, body, scale), f.id).toBeGreaterThan(20)
    }
  }, 60_000)

  it("prints the document's shipper name on the certificate only when it differs from the signer", async () => {
    const sig = byId('shipper.signature')
    const certText = async (extra: Partial<CertificateData>) => {
      const req = stampReq([{ field: sig, value: { kind: 'signature' } }])
      req.stamp.certificate = { ...req.stamp.certificate, ...extra }
      const r = await stampDocument(req, { child })
      expect(r).toMatchObject({ ok: true })
      const cert = await textRuns((r as StampSuccess).pdfBase64, receipt.pageCount + 1)
      return cert.runs.map((x) => x.str).join(' ')
    }
    const differs = await certText({ printedName: 'Jane Q. Customer' })
    expect(differs).toContain('Name printed on the document')
    expect(differs).toContain('differs from the verified signer')
    expect(await certText({})).not.toContain('Name printed on the document')
  }, 60_000)

  it('stamps a drawn signature from strokes', async () => {
    const r = await stampDocument(
      stampReq([{ field: byId('shipper.signature'), value: { kind: 'signature' } }], {
        method: 'drawn',
        aspect: 4,
        strokes: [
          [
            [0.05, 0.6],
            [0.2, 0.2],
            [0.35, 0.8],
            [0.5, 0.3],
          ],
          [[0.7, 0.5]],
        ],
      }),
      { child },
    )
    expect(r).toMatchObject({ ok: true })
  }, 60_000)

  it('refuses an original whose bytes do not match its hash', async () => {
    const req = stampReq([{ field: byId('shipper.signature'), value: { kind: 'signature' } }])
    req.stamp.pdfSha256 = 'f'.repeat(64)
    expect(await stampDocument(req, { child })).toMatchObject({
      ok: false,
      code: 'ORIGINAL_MISMATCH',
    })
  })

  it('refuses a placement on a page the document does not have', async () => {
    const f = { ...byId('shipper.signature'), page: 9 }
    expect(
      await stampDocument(stampReq([{ field: f, value: { kind: 'signature' } }]), { child }),
    ).toMatchObject({ ok: false, code: 'PLACEMENT_INVALID' })
  }, 60_000)

  it('refuses a placement laid out for a different page size', async () => {
    const f = { ...byId('shipper.signature'), pageWidth: 595 }
    expect(
      await stampDocument(stampReq([{ field: f, value: { kind: 'signature' } }]), { child }),
    ).toMatchObject({ ok: false, code: 'PLACEMENT_INVALID' })
  }, 60_000)

  it('rejects too many drawn points before spawning anything', async () => {
    const stroke = Array.from({ length: 2001 }, (_, i) => [i / 2001, 0.5])
    expect(
      await stampDocument(
        stampReq([{ field: byId('shipper.signature'), value: { kind: 'signature' } }], {
          method: 'drawn',
          aspect: 4,
          strokes: [stroke],
        }),
        { child },
      ),
    ).toMatchObject({ ok: false, code: 'INVALID_REQUEST' })
  })
})
