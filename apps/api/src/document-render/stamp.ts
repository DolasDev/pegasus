// ---------------------------------------------------------------------------
// Stamping a signed copy (customer portal Phase 2b; plans/in-progress/esign.md E8).
//
// Runs INSIDE the disposable render child, after the stamp sheet compiled
// (render.ts builds the sheet request, child.ts compiles it). The sheet's
// first N pages are the N stamp values, each sized exactly to its field box;
// the rest are the completion certificate. pdf-lib embeds each value page onto
// the ORIGINAL document at its box and appends the certificate pages. The
// original's own page objects are kept; only overlays are added.
//
// pdf-lib draws no text and decodes no images here: every glyph and stroke
// came out of Typst, so no custom font (fontkit) is needed and no customer
// image is ever parsed.
// ---------------------------------------------------------------------------

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { PDFDocument } from '@cantoo/pdf-lib'
import {
  failure,
  type RenderRequest,
  type StampPlacement,
  type StampRequest,
  type StampResult,
} from './contract'

/** Field boxes and pages may differ by Typst's float noise; anything more is a mismatch. */
const SIZE_TOLERANCE_PT = 0.5

export const STAMP_SHEET_DIR = 'stamp-sheet'

/** Height of the label line esign.typ prints at the top of a labelled box. */
const LABEL_STRIP_PT = 11

/** The stamp sheet's files (assets/internal/stamp-sheet), as a files-form request body. */
export function stampSheetFiles(internalRoot: string): RenderRequest['files'] {
  const dir = path.join(internalRoot, STAMP_SHEET_DIR)
  return { 'main.typ': { text: fs.readFileSync(path.join(dir, 'main.typ'), 'utf8') } }
}

/** The data the stamp sheet template reads. */
export function stampSheetData(stamp: StampRequest['stamp']): unknown {
  return {
    stamps: stamp.placements.map((p) => ({
      kind: p.value.kind,
      w: p.field.w,
      h: p.field.h,
      // The stdlib prints a 7pt label in the box's top-left (3pt padding);
      // keep the value below it so the two never overlap.
      top: p.field.label.trim() !== '' && p.field.h > LABEL_STRIP_PT * 1.8 ? LABEL_STRIP_PT : 0,
      ...('text' in p.value ? { text: p.value.text } : {}),
    })),
    adoption: stamp.adoption,
    certificate: stamp.certificate,
  }
}

export const sha256Hex = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex')

/**
 * Overlays the sheet's value pages onto `original` and appends its certificate
 * pages. `placements[i]` is drawn from sheet page i.
 */
export async function overlayStamps(
  original: Uint8Array,
  sheet: Uint8Array,
  placements: StampPlacement[],
  creationTimestamp: number,
): Promise<StampResult> {
  const doc = await PDFDocument.load(original, { updateMetadata: false })
  const sheetDoc = await PDFDocument.load(sheet, { updateMetadata: false })
  const sheetPages = sheetDoc.getPageCount()
  if (sheetPages <= placements.length) {
    return failure('RENDERER_CRASHED', 'stamp sheet has no certificate pages')
  }

  const pages = doc.getPages()
  for (const [i, { field }] of placements.entries()) {
    const page = pages[field.page - 1]
    if (!page) {
      return failure(
        'PLACEMENT_INVALID',
        `field "${field.id}" is on page ${field.page}, which the document doesn't have`,
      )
    }
    const { width, height } = page.getSize()
    if (
      Math.abs(width - field.pageWidth) > SIZE_TOLERANCE_PT ||
      Math.abs(height - field.pageHeight) > SIZE_TOLERANCE_PT
    ) {
      return failure(
        'PLACEMENT_INVALID',
        `field "${field.id}" was laid out on a ${field.pageWidth}x${field.pageHeight} page, but page ${field.page} is ${width}x${height}`,
      )
    }
    const [embedded] = await doc.embedPdf(sheetDoc, [i])
    // Field boxes are top-left origin, y down; PDF user space is bottom-left.
    page.drawPage(embedded!, {
      x: field.x,
      y: field.pageHeight - field.y - field.h,
      width: field.w,
      height: field.h,
    })
  }

  const certIndices = Array.from(
    { length: sheetPages - placements.length },
    (_, k) => placements.length + k,
  )
  for (const p of await doc.copyPages(sheetDoc, certIndices)) doc.addPage(p)

  doc.setModificationDate(new Date(creationTimestamp * 1000))
  const out = await doc.save({ useObjectStreams: false })
  return {
    ok: true,
    pdfBase64: Buffer.from(out).toString('base64'),
    sha256: sha256Hex(out),
    pageCount: doc.getPageCount(),
    certificatePages: certIndices.length,
  }
}
