import { useEffect, useState, type FormEvent } from 'react'
import { useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { AlertCircle, CheckCircle2, ChevronRight, ClipboardList, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  PortalError,
  getHome,
  loadSession,
  requestCode,
  saveSession,
  verifyCode,
  type CodeSent,
} from '@/api/portal'
import { EsignTask } from '@/components/portal/EsignTask'

// ---------------------------------------------------------------------------
// Customer portal — `/portal/<token>`, opened by a tenant's customer (no login)
// from the link their moving company sent. Standalone (hangs off the root
// route, no auth).
//
//   1. "Send me a code" — the API sends a 6-digit code to the contact on file
//      (email by default, text when the link says so). This page never asks
//      for an address.
//   2. Enter the code — the API returns a session, kept in sessionStorage.
//   3. Home: the company, the order reference and the customer's open tasks.
//   4. An `esign` task opens the document to sign (components/portal/EsignTask;
//      plans/completed/esign.md).
//
// Built for a phone first. Plan: plans/completed/customer-portal-access.md.
// ---------------------------------------------------------------------------

const RESEND_COOLDOWN_S = 30

const errorText = (err: unknown) =>
  err instanceof PortalError ? err.message : 'Something went wrong. Try again.'

const isCode = (err: unknown, code: string) => err instanceof PortalError && err.code === code

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-muted/30 px-4 py-6">
      <div className="mx-auto w-full max-w-lg space-y-4">{children}</div>
    </div>
  )
}

function InactiveLink() {
  return (
    <Shell>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <AlertCircle className="h-5 w-5 text-destructive" />
            This link is no longer active
          </CardTitle>
          <CardDescription>
            It may have expired or been replaced. Contact your moving company for a new one.
          </CardDescription>
        </CardHeader>
      </Card>
    </Shell>
  )
}

function sentText(sent: CodeSent): string {
  return sent.channel === 'sms'
    ? `We texted a 6-digit code to the phone ending ${sent.destinationHint.slice(-4)}.`
    : `We emailed a 6-digit code to ${sent.destinationHint}.`
}

function AccessGate({
  token,
  onSession,
  onInactive,
}: {
  token: string
  onSession: (session: string) => void
  onInactive: () => void
}) {
  const [sent, setSent] = useState<CodeSent | null>(null)
  // A reload (e.g. coming back from the mail app) loses `sent`; the code
  // already sent is still good, so let them enter it without another.
  const [haveCode, setHaveCode] = useState(false)
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [cooldown, setCooldown] = useState(0)

  useEffect(() => {
    if (cooldown <= 0) return
    const t = setTimeout(() => setCooldown((s) => s - 1), 1000)
    return () => clearTimeout(t)
  }, [cooldown])

  async function sendCode() {
    setError(null)
    setBusy(true)
    try {
      setSent(await requestCode(token))
      setCode('')
      setCooldown(RESEND_COOLDOWN_S)
    } catch (err) {
      if (isCode(err, 'LINK_INACTIVE')) return onInactive()
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      const { session } = await verifyCode(token, code.trim())
      onSession(session)
    } catch (err) {
      if (isCode(err, 'LINK_INACTIVE')) return onInactive()
      if (err instanceof PortalError && err.code === 'CODE_INCORRECT' && err.attemptsLeft != null) {
        setError(
          `That code isn't right. ${err.attemptsLeft} ${err.attemptsLeft === 1 ? 'try' : 'tries'} left.`,
        )
      } else {
        setError(errorText(err))
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Shell>
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Your move</CardTitle>
          <CardDescription>
            {sent
              ? sentText(sent)
              : haveCode
                ? 'Enter the 6-digit code we sent you.'
                : "Your moving company shared this page with you. We'll send a code to the email or phone they have on file to make sure it's you."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {sent || haveCode ? (
            <form onSubmit={(e) => void submit(e)} className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="portal-code">Code</Label>
                <Input
                  id="portal-code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]*"
                  maxLength={6}
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                  className="text-center text-lg tracking-[0.4em]"
                />
              </div>
              <Button type="submit" className="w-full" disabled={busy || code.length !== 6}>
                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Continue
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="w-full"
                disabled={busy || cooldown > 0}
                onClick={() => void sendCode()}
              >
                {cooldown > 0 ? `Send a new code in ${cooldown}s` : 'Send a new code'}
              </Button>
            </form>
          ) : (
            <>
              <Button className="w-full" disabled={busy} onClick={() => void sendCode()}>
                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Send me a code
              </Button>
              <Button variant="ghost" className="w-full" onClick={() => setHaveCode(true)}>
                I already have a code
              </Button>
            </>
          )}
          {error && (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
        </CardContent>
      </Card>
    </Shell>
  )
}

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })

function Home({
  token,
  session,
  onInactive,
  onSignedOut,
}: {
  token: string
  session: string
  onInactive: () => void
  onSignedOut: () => void
}) {
  const [openTask, setOpenTask] = useState<string | null>(null)
  const home = useQuery({
    queryKey: ['portal-home', token, session],
    queryFn: () => getHome(token, session),
    retry: false,
  })

  useEffect(() => {
    if (isCode(home.error, 'LINK_INACTIVE')) onInactive()
    else if (isCode(home.error, 'SESSION_EXPIRED')) onSignedOut()
  }, [home.error, onInactive, onSignedOut])

  if (home.isPending) {
    return (
      <Shell>
        <div className="flex justify-center py-16">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-label="Loading" />
        </div>
      </Shell>
    )
  }
  if (home.isError) {
    return (
      <Shell>
        <p className="text-sm text-destructive" role="alert">
          {errorText(home.error)}
        </p>
      </Shell>
    )
  }

  const { company, order, customer } = home.data
  const tasks = home.data.tasks.filter((t) => t.status !== 'completed')
  const signedTasks = home.data.tasks.filter((t) => t.status === 'completed')
  if (openTask) {
    return (
      <Shell>
        <EsignTask
          token={token}
          session={session}
          taskId={openTask}
          customerName={customer.name}
          onBack={() => setOpenTask(null)}
          onPortalError={(err) => {
            if (isCode(err, 'LINK_INACTIVE')) onInactive()
            else if (isCode(err, 'SESSION_EXPIRED')) onSignedOut()
            else return false
            return true
          }}
        />
      </Shell>
    )
  }
  return (
    <Shell>
      <div className="space-y-1">
        <p className="text-sm text-muted-foreground">{company.name}</p>
        <h1 className="text-xl font-semibold">Hi {customer.name.split(' ')[0]}</h1>
        <p className="text-sm text-muted-foreground">Order {order.reference}</p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ClipboardList className="h-5 w-5" />
            To do
          </CardTitle>
        </CardHeader>
        <CardContent>
          {tasks.length === 0 ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <CheckCircle2 className="h-4 w-4" />
              Nothing for you to do right now. We'll let you know when there is.
            </p>
          ) : (
            <ul className="divide-y">
              {tasks.map((t) =>
                t.kind === 'esign' ? (
                  <li key={t.id}>
                    <button
                      type="button"
                      onClick={() => setOpenTask(t.id)}
                      className="flex w-full items-center justify-between gap-2 py-3 text-left text-sm"
                    >
                      <span className="font-medium">{t.title}</span>
                      <span className="flex items-center gap-1 text-muted-foreground">
                        {t.dueAt && `Due ${fmtDate(t.dueAt)}`}
                        <ChevronRight className="h-4 w-4" />
                      </span>
                    </button>
                  </li>
                ) : (
                  <li key={t.id} className="flex items-center justify-between py-2 text-sm">
                    <span>{t.title}</span>
                    {t.dueAt && (
                      <span className="text-muted-foreground">Due {fmtDate(t.dueAt)}</span>
                    )}
                  </li>
                ),
              )}
            </ul>
          )}
        </CardContent>
      </Card>
      {signedTasks.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <CheckCircle2 className="h-5 w-5 text-emerald-600" />
              Signed documents
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y">
              {signedTasks.map((t) => (
                <li key={t.id}>
                  <button
                    type="button"
                    onClick={() => setOpenTask(t.id)}
                    className="flex w-full items-center justify-between gap-2 py-3 text-left text-sm"
                  >
                    <span>{t.title}</span>
                    <span className="flex items-center gap-1 text-muted-foreground">
                      Download
                      <ChevronRight className="h-4 w-4" />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </Shell>
  )
}

export function CustomerPortalPage() {
  const { token } = useParams({ strict: false }) as { token: string }
  const [session, setSession] = useState<string | null>(() => loadSession(token))
  const [inactive, setInactive] = useState(false)

  if (inactive) return <InactiveLink />
  if (!session) {
    return (
      <AccessGate
        token={token}
        onInactive={() => setInactive(true)}
        onSession={(s) => {
          saveSession(token, s)
          setSession(s)
        }}
      />
    )
  }
  return (
    <Home
      token={token}
      session={session}
      onInactive={() => {
        saveSession(token, null)
        setInactive(true)
      }}
      onSignedOut={() => {
        saveSession(token, null)
        setSession(null)
      }}
    />
  )
}
