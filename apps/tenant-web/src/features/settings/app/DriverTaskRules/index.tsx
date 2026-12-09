// ---------------------------------------------------------------------------
// App Settings → Operations → Driver To Do
//
// Which built-in driver task rules are on (task queue plan, Phase 1). A task
// is computed from the driver's itinerary and the order's documents and goes
// away by itself once the data arrives. Every rule is off until enabled here.
//
// `submit-eta` asks for an arrival time N days ahead (driverEtaReminderDays),
// and only does anything while Driver ETAs is on — drivers can't post an ETA
// otherwise, so the API ignores the rule then.
// ---------------------------------------------------------------------------

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  DEFAULT_ETA_LEAD_DAYS,
  DRIVER_TASK_RULES,
  DRIVER_TASK_RULE_LABELS,
  ETA_LEAD_DAYS_MAX,
  ETA_LEAD_DAYS_MIN,
  type DriverTaskRuleId,
} from '@pegasus/domain'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { appSettingsQueryOptions, useUpdateAppSettings } from '@/api/queries/app-settings'

/** The rules in their canonical order, so a draft compares equal to storage. */
const ordered = (rules: Iterable<DriverTaskRuleId>): DriverTaskRuleId[] => {
  const set = new Set(rules)
  return DRIVER_TASK_RULES.filter((r) => set.has(r))
}

const validLeadDays = (n: number) =>
  Number.isInteger(n) && n >= ETA_LEAD_DAYS_MIN && n <= ETA_LEAD_DAYS_MAX

export function DriverTaskRulesCard() {
  const { data } = useQuery(appSettingsQueryOptions)
  const mutation = useUpdateAppSettings()
  const current = ordered(data?.operations.driverTaskRules ?? [])
  const currentDays = data?.operations.driverEtaReminderDays ?? DEFAULT_ETA_LEAD_DAYS
  const etaOn = data?.operations.driverEtaSubmission === true
  const [draft, setDraft] = useState<DriverTaskRuleId[] | null>(null)
  // The input's raw text, so a half-typed value isn't snapped back.
  const [daysDraft, setDaysDraft] = useState<string | null>(null)
  const value = draft ?? current
  const daysText = daysDraft ?? String(currentDays)
  const days = Number(daysText)
  const daysValid = validLeadDays(days)
  const rulesDirty = draft !== null && draft.join() !== current.join()
  const daysDirty = daysDraft !== null && days !== currentDays
  const isDirty = rulesDirty || daysDirty
  const etaChecked = value.includes('submit-eta')

  function toggle(rule: DriverTaskRuleId, on: boolean) {
    setDraft(ordered(on ? [...value, rule] : value.filter((r) => r !== rule)))
  }

  function reset() {
    setDraft(null)
    setDaysDraft(null)
  }

  function handleSave() {
    mutation.mutate(
      {
        operations: {
          driverTaskRules: value,
          ...(daysDirty ? { driverEtaReminderDays: days } : {}),
        },
      },
      { onSuccess: reset },
    )
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Driver To Do</CardTitle>
        <CardDescription>
          Tasks drivers see in the mobile app&apos;s To Do list. Each one is worked out from the
          driver&apos;s itinerary and the order&apos;s documents, and clears itself once the act is
          marked done, the document is uploaded or the arrival time is entered.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {DRIVER_TASK_RULES.map((rule) => {
          // Can't turn the ETA ask on while drivers can't post one; can always turn it off.
          const locked = rule === 'submit-eta' && !etaOn && !value.includes(rule)
          return (
            <div key={rule} className="space-y-1">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  data-testid={`driver-task-rule-${rule}`}
                  checked={value.includes(rule)}
                  disabled={locked}
                  onChange={(e) => toggle(rule, e.target.checked)}
                />
                {DRIVER_TASK_RULE_LABELS[rule]}
              </label>
              {rule === 'submit-eta' && !etaOn && (
                <p
                  className="ml-6 text-xs text-muted-foreground"
                  data-testid="driver-eta-rule-hint"
                >
                  Turn on Driver ETAs first: drivers can&apos;t enter an arrival time without it
                  {etaChecked ? ', so this rule asks for nothing until then' : ''}.
                </p>
              )}
              {rule === 'submit-eta' && etaChecked && (
                <label className="ml-6 flex items-center gap-2 text-sm">
                  Remind
                  <input
                    type="number"
                    inputMode="numeric"
                    min={ETA_LEAD_DAYS_MIN}
                    max={ETA_LEAD_DAYS_MAX}
                    step={1}
                    className="w-16 rounded border px-2 py-1"
                    data-testid="driver-eta-reminder-days"
                    value={daysText}
                    onChange={(e) => setDaysDraft(e.target.value)}
                    aria-invalid={!daysValid}
                  />
                  days before the act. Due that day, overdue until a time window is entered.
                </label>
              )}
              {rule === 'submit-eta' && etaChecked && !daysValid && (
                <p className="ml-6 text-xs text-destructive">
                  Enter a whole number from {ETA_LEAD_DAYS_MIN} to {ETA_LEAD_DAYS_MAX}.
                </p>
              )}
            </div>
          )
        })}
      </CardContent>
      <CardFooter className="gap-2">
        <Button
          type="button"
          onClick={handleSave}
          disabled={!isDirty || !daysValid || mutation.isPending}
          data-testid="driver-task-rules-save"
        >
          {mutation.isPending ? 'Saving…' : 'Save'}
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={reset}
          disabled={!isDirty || mutation.isPending}
        >
          Reset
        </Button>
        {mutation.isError && (
          <span className="text-xs text-destructive">
            Save failed: {mutation.error instanceof Error ? mutation.error.message : 'unknown'}
          </span>
        )}
      </CardFooter>
    </Card>
  )
}
