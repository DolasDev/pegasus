import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertCircle, ArrowLeft, CheckCircle2, Download, Loader2, PenLine } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  PortalError,
  acceptEsignConsent,
  getEsignTask,
  getSignedCopy,
  markEsignViewed,
  signEsignTask,
  type Adoption,
  type EsignField,
} from '@/api/portal'
import { SCRIPT_FONT_FACE, SignatureAdopt, SignaturePreview } from './SignatureAdopt'

// ---------------------------------------------------------------------------
// One e-sign task in the customer portal (plans/completed/esign.md E14).
//
//   1. The document itself, every page, with the customer's fields overlaid
//      where the template put them. Opening it is recorded: consent needs it.
//   2. The first time: the e-records disclosure and "I agree".
//   3. Adopt a signature (typed or drawn), tap each "Sign here", fill initials
//      and choose the options. Dates are filled in when they sign.
//   4. Sign. The server checks everything again and stores the signed copy;
//      then it can be downloaded here.
// ---------------------------------------------------------------------------

const PdfPages = lazy(() => import('./PdfPages'))

const errorText = (err: unknown) =>
  err instanceof PortalError ? err.message : 'Something went wrong. Try again.'

const isChoice = (f: EsignField) => f.kind.startsWith('choice:')
const groupName = (kind: string) => kind.slice('choice:'.length)

type Values = Record<string, string | boolean>

/** What's still missing, as the server would see it (it checks again). */
export function missingFields(fields: EsignField[], values: Values): string[] {
  const missing: string[] = []
  for (const f of fields) {
    if (!f.required || isChoice(f) || f.kind === 'date') continue
    const v = values[f.id]
    if (f.kind === 'signature' ? v !== true : !(typeof v === 'string' && v.trim())) {
      missing.push(f.label || f.id)
    }
  }
  const groups = new Map<string, EsignField[]>()
  for (const f of fields.filter(isChoice)) groups.set(f.kind, [...(groups.get(f.kind) ?? []), f])
  for (const [kind, options] of groups) {
    if (options.some((o) => o.required) && !options.some((o) => values[o.id] === true)) {
      missing.push(`a ${groupName(kind)} option`)
    }
  }
  return missing
}

/** The date the server stamps: today in UTC (lib/esign/fields.ts utcDate). Shown as is, so
 *  the preview never differs from the signed copy. */
const stampDate = () => new Date().toISOString().slice(0, 10)

function FieldBox({
  field,
  scale,
  values,
  adoption,
  disabled,
  onSet,
}: {
  field: EsignField
  scale: number
  values: Values
  adoption: Adoption | null
  disabled: boolean
  onSet: (id: string, v: string | boolean) => void
}) {
  const style = {
    left: field.x * scale,
    top: field.y * scale,
    width: field.w * scale,
    height: field.h * scale,
  }
  const box = 'absolute flex items-center justify-center rounded-sm border-2'
  const v = values[field.id]
  if (field.kind === 'signature') {
    const signed = v === true && adoption
    return (
      <button
        type="button"
        style={style}
        disabled={disabled || !adoption}
        title={adoption ? field.label : 'Adopt your signature below first'}
        onClick={() => onSet(field.id, !signed)}
        className={`${box} ${signed ? 'border-emerald-500 bg-white/80' : 'border-amber-500 bg-amber-100/70'} overflow-hidden px-1`}
      >
        {signed ? (
          <SignaturePreview
            adoption={adoption}
            className="h-full max-w-full text-[1.6em] leading-none"
          />
        ) : (
          <span className="text-[11px] font-medium text-amber-900">Sign here</span>
        )}
      </button>
    )
  }
  if (field.kind === 'initials' || field.kind === 'text') {
    return (
      <input
        aria-label={field.label || field.id}
        style={{ ...style, fontSize: Math.max(10, field.h * scale * 0.45) }}
        disabled={disabled}
        maxLength={field.kind === 'initials' ? 8 : 500}
        value={typeof v === 'string' ? v : ''}
        placeholder={field.kind === 'initials' ? 'Initials' : (field.label ?? '')}
        onChange={(e) => onSet(field.id, e.target.value)}
        className={`${box} ${v ? 'border-emerald-500' : 'border-amber-500'} bg-amber-50/80 px-1 text-center`}
      />
    )
  }
  if (field.kind === 'date') {
    return (
      <div
        style={{ ...style, fontSize: Math.max(9, field.h * scale * 0.35) }}
        className={`${box} border-dashed border-muted-foreground/40 bg-white/60 text-muted-foreground`}
        title="Filled in when you sign"
      >
        {stampDate()}
      </div>
    )
  }
  // choice:<group> option
  const chosen = v === true
  return (
    <button
      type="button"
      role="radio"
      aria-checked={chosen}
      aria-label={`${groupName(field.kind)}: ${field.id}`}
      style={style}
      disabled={disabled}
      onClick={() => onSet(field.id, true)}
      className={`${box} ${chosen ? 'border-emerald-600 bg-emerald-100' : 'border-amber-500 bg-amber-100/70'}`}
    >
      {chosen && <CheckCircle2 className="h-4/5 w-4/5 text-emerald-700" />}
    </button>
  )
}

export function EsignTask({
  token,
  session,
  taskId,
  customerName,
  onBack,
  onPortalError,
}: {
  token: string
  session: string
  taskId: string
  customerName: string
  onBack: () => void
  /** LINK_INACTIVE / SESSION_EXPIRED go back to the page. */
  onPortalError: (err: unknown) => boolean
}) {
  const qc = useQueryClient()
  const view = useQuery({
    queryKey: ['portal-esign', token, session, taskId],
    queryFn: () => getEsignTask(token, session, taskId),
    retry: false,
    // The document URL lives 5 minutes; don't refetch it under the viewer.
    staleTime: Infinity,
  })
  const [viewed, setViewed] = useState(false)
  const [agreeChecked, setAgreeChecked] = useState(false)
  const [consented, setConsented] = useState(false)
  const [values, setValues] = useState<Values>({})
  const [adoption, setAdoption] = useState<Adoption | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [issues, setIssues] = useState<{ field: string; message: string }[]>([])
  const viewedSent = useRef(false)

  const fail = useCallback(
    (err: unknown) => {
      if (onPortalError(err)) return
      setError(errorText(err))
      if (err instanceof PortalError) setIssues(err.issues)
    },
    [onPortalError],
  )

  const onLoaded = useCallback(() => {
    if (viewedSent.current) return
    viewedSent.current = true
    markEsignViewed(token, session, taskId)
      .then(() => setViewed(true))
      .catch(fail)
  }, [token, session, taskId, fail])

  useEffect(() => {
    if (view.error) onPortalError(view.error)
  }, [view.error, onPortalError])

  const fields = useMemo(() => view.data?.document.fields ?? [], [view.data])
  const missing = missingFields(fields, values)

  if (view.isPending) {
    return (
      <div className="flex justify-center py-16">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-label="Loading" />
      </div>
    )
  }
  if (view.isError) {
    return (
      <p className="text-sm text-destructive" role="alert">
        {errorText(view.error)}
      </p>
    )
  }

  const { document: doc, consent, signed, tooLate, task } = view.data
  const hasConsent = consent.accepted || consented

  async function download() {
    setError(null)
    try {
      const { url } = await getSignedCopy(token, session, taskId)
      globalThis.location.assign(url)
    } catch (err) {
      fail(err)
    }
  }

  async function agree() {
    setError(null)
    setBusy(true)
    try {
      await acceptEsignConsent(token, session, { version: consent.version, documentId: doc.id })
      setConsented(true)
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
    }
  }

  async function sign() {
    if (!adoption) return
    setError(null)
    setIssues([])
    setBusy(true)
    try {
      const sent: Values = {}
      for (const f of fields) {
        const v = values[f.id]
        if (f.kind === 'date' || v === undefined || v === false || v === '') continue
        sent[f.id] = typeof v === 'string' ? v.trim() : v
      }
      await signEsignTask(token, session, taskId, { adoption, values: sent })
      await qc.invalidateQueries({ queryKey: ['portal-esign', token, session, taskId] })
      await qc.invalidateQueries({ queryKey: ['portal-home', token, session] })
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
    }
  }

  const set = (id: string, v: string | boolean) => {
    const f = fields.find((x) => x.id === id)
    setValues((prev) => {
      const next = { ...prev, [id]: v }
      // One option per choice group.
      if (f && isChoice(f) && v === true) {
        for (const o of fields) if (o.kind === f.kind && o.id !== id) next[o.id] = false
      }
      return next
    })
  }

  const locked = Boolean(signed) || tooLate || !hasConsent

  return (
    <div className="space-y-4">
      <style>{SCRIPT_FONT_FACE}</style>
      <Button variant="ghost" size="sm" className="-ml-2" onClick={onBack}>
        <ArrowLeft className="mr-1 h-4 w-4" /> Back
      </Button>
      <div className="space-y-1">
        <h1 className="text-xl font-semibold">{task.title}</h1>
        <p className="text-sm text-muted-foreground">{doc.title}</p>
      </div>

      {signed ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <CheckCircle2 className="h-5 w-5 text-emerald-600" /> Signed
            </CardTitle>
            <CardDescription>
              Thank you. Your signed copy, with a certificate of how it was signed, is ready.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button className="w-full" onClick={() => void download()}>
              <Download className="mr-2 h-4 w-4" /> Download your signed copy
            </Button>
          </CardContent>
        </Card>
      ) : tooLate ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <AlertCircle className="h-5 w-5 text-destructive" /> This can't be signed online any
              more
            </CardTitle>
            <CardDescription>
              A bill of lading has to be signed at least 3 days before loading
              {doc.loadDate ? ` (${doc.loadDate})` : ''}. Contact your moving company.
            </CardDescription>
          </CardHeader>
        </Card>
      ) : null}

      <Suspense
        fallback={
          <div className="flex justify-center py-16">
            <Loader2
              className="h-6 w-6 animate-spin text-muted-foreground"
              aria-label="Loading document"
            />
          </div>
        }
      >
        <PdfPages
          url={doc.url}
          onLoaded={onLoaded}
          onError={() => setError("The document couldn't be shown. Reload the page to try again.")}
          overlay={(page, scale) =>
            signed
              ? null
              : fields
                  .filter((f) => f.page === page)
                  .map((f) => (
                    <FieldBox
                      key={f.id}
                      field={f}
                      scale={scale}
                      values={values}
                      adoption={adoption}
                      disabled={locked || busy}
                      onSet={set}
                    />
                  ))
          }
        />
      </Suspense>

      {!signed && !tooLate && !hasConsent && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Before you sign electronically</CardTitle>
            <CardDescription>Please read this, then agree to continue.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="max-h-64 overflow-y-auto whitespace-pre-wrap rounded-md border bg-muted/40 p-3 text-sm">
              {'text' in consent ? consent.text : ''}
            </div>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={agreeChecked}
                disabled={!viewed}
                onChange={(e) => setAgreeChecked(e.target.checked)}
              />
              <span>
                I have read this and agree to use electronic records and signatures.
                {!viewed && ' (Open the document above first.)'}
              </span>
            </label>
            <Button
              className="w-full"
              disabled={!agreeChecked || !viewed || busy}
              onClick={() => void agree()}
            >
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}I agree
            </Button>
          </CardContent>
        </Card>
      )}

      {!signed && !tooLate && hasConsent && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <PenLine className="h-5 w-5" /> Your signature
            </CardTitle>
            <CardDescription>
              Adopt your signature, then tap each “Sign here” on the document, add your initials and
              choose the options. Dates are filled in when you sign.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <SignatureAdopt defaultName={customerName} onChange={setAdoption} />
            {missing.length > 0 && (
              <p className="text-sm text-muted-foreground">Still needed: {missing.join(', ')}.</p>
            )}
            <p className="text-xs text-muted-foreground">
              By pressing Sign, you agree that the signature above is your legally binding signature
              on this document.
            </p>
            <Button
              className="w-full"
              disabled={busy || !adoption || missing.length > 0}
              onClick={() => void sign()}
            >
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Sign
            </Button>
          </CardContent>
        </Card>
      )}

      {error && (
        <div className="space-y-1 text-sm text-destructive" role="alert">
          <p>{error}</p>
          {issues.length > 0 && (
            <ul className="list-disc pl-5">
              {issues.map((i) => (
                <li key={`${i.field}:${i.message}`}>{i.message}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
