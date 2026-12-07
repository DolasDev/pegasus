import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Loader2 } from 'lucide-react'

// ---------------------------------------------------------------------------
// Renders every page of a PDF with pdf.js (loaded on demand, so the portal's
// first screen doesn't pay for it), each page scaled to the container width,
// with an overlay per page. `overlay(page, scale)` gets the 1-based page
// number and CSS pixels per PDF point, so callers place boxes given in points
// (top-left origin, as e-sign fields are) with `left: x * scale`.
//
// It loads pdf.js's LEGACY build: this page faces customers on whatever phone
// they have, and the modern build targets only current browsers.
//
// `onLoaded` fires once the first page has painted: the customer has the
// actual document in front of them (the e-sign consent requires it).
// ---------------------------------------------------------------------------

interface PageInfo {
  /** Page size in PDF points. */
  width: number
  height: number
}

export interface PdfPagesProps {
  url: string
  overlay?: (page: number, scale: number) => ReactNode
  onLoaded?: () => void
  onError?: (err: unknown) => void
}

export default function PdfPages({ url, overlay, onLoaded, onError }: PdfPagesProps) {
  const container = useRef<HTMLDivElement>(null)
  const canvases = useRef<(HTMLCanvasElement | null)[]>([])
  const [pages, setPages] = useState<PageInfo[] | null>(null)
  const [width, setWidth] = useState(0)
  const loadedOnce = useRef(false)
  // pdf.js document, kept for painting after layout.
  const docRef = useRef<{
    getPage(n: number): Promise<{
      getViewport(o: { scale: number }): { width: number; height: number }
      render(o: {
        canvas: HTMLCanvasElement
        canvasContext: CanvasRenderingContext2D
        viewport: unknown
      }): { promise: Promise<void> }
    }>
  } | null>(null)
  // pdf.js 6 frees a document (and its worker) through its loading task.
  const taskRef = useRef<{ destroy(): Promise<void> } | null>(null)

  // Track the container width (phones rotate).
  useEffect(() => {
    const el = container.current
    if (!el) return
    setWidth(el.clientWidth)
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Load the document and read page sizes.
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [pdfjs, worker] = await Promise.all([
          import('pdfjs-dist/legacy/build/pdf.mjs'),
          import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
        ])
        pdfjs.GlobalWorkerOptions.workerSrc = worker.default
        const task = pdfjs.getDocument({ url })
        taskRef.current = task
        const doc = await task.promise
        if (cancelled) return
        docRef.current = doc as unknown as NonNullable<typeof docRef.current>
        const infos: PageInfo[] = []
        for (let n = 1; n <= doc.numPages; n++) {
          const vp = (await doc.getPage(n)).getViewport({ scale: 1 })
          infos.push({ width: vp.width, height: vp.height })
        }
        if (!cancelled) setPages(infos)
      } catch (err) {
        if (!cancelled) onError?.(err)
      }
    })()
    return () => {
      cancelled = true
      void taskRef.current?.destroy()
      taskRef.current = null
      docRef.current = null
    }
    // reload only when the document changes
  }, [url])

  // Paint each page at the container width.
  useEffect(() => {
    const doc = docRef.current
    if (!doc || !pages || width === 0) return
    let cancelled = false
    void (async () => {
      const ratio = globalThis.devicePixelRatio || 1
      for (let n = 1; n <= pages.length; n++) {
        const canvas = canvases.current[n - 1]
        if (!canvas || cancelled) continue
        const page = await doc.getPage(n)
        const scale = (width / pages[n - 1]!.width) * ratio
        const viewport = page.getViewport({ scale })
        canvas.width = Math.floor(viewport.width)
        canvas.height = Math.floor(viewport.height)
        const ctx = canvas.getContext('2d')
        if (!ctx) continue
        await page.render({ canvas, canvasContext: ctx, viewport }).promise
        if (n === 1 && !loadedOnce.current) {
          loadedOnce.current = true
          onLoaded?.()
        }
      }
    })().catch((err: unknown) => onError?.(err))
    return () => {
      cancelled = true
    }
    // repaint on layout changes only
  }, [pages, width])

  return (
    <div ref={container} className="w-full space-y-3">
      {!pages && (
        <div className="flex justify-center py-16">
          <Loader2
            className="h-6 w-6 animate-spin text-muted-foreground"
            aria-label="Loading document"
          />
        </div>
      )}
      {pages?.map((p, i) => {
        const scale = width / p.width
        return (
          <div
            key={i}
            className="relative overflow-hidden rounded border bg-white shadow-sm"
            style={{ width, height: p.height * scale }}
          >
            <canvas
              ref={(el) => {
                canvases.current[i] = el
              }}
              className="absolute inset-0 h-full w-full"
              aria-label={`Page ${i + 1} of ${pages.length}`}
            />
            {overlay?.(i + 1, scale)}
          </div>
        )
      })}
    </div>
  )
}
