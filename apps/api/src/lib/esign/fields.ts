// ---------------------------------------------------------------------------
// Which fields a customer signs in the portal, and validating what they send
// (plans/in-progress/esign.md E4-E7, E12).
//
// The client never decides what counts as signed: every submitted value is
// checked here against the field metadata STORED with the document. Only the
// customer's pre-move fields can be set, every required field and choice
// group must be answered (so no "sign all" can skip the BOL's valuation
// election, 375.505(b)(12)), and dates are always the server's.
// ---------------------------------------------------------------------------

import { z } from 'zod'
import {
  STAMP_LIMITS,
  fieldStage,
  type EsignField,
  type StampPlacement,
} from '../../document-render/contract'

/** The fields the customer completes remotely: theirs, before the move. */
export function portalFields(fields: EsignField[]): EsignField[] {
  return fields.filter((f) => f.signer === 'shipper' && fieldStage(f) === 'pre-move')
}

/** Every other field, labelled: what this signing leaves for someone else. */
export function fieldsNotCompleted(fields: EsignField[]): string[] {
  const portal = new Set(portalFields(fields).map((f) => f.id))
  return fields
    .filter((f) => !portal.has(f.id) && !f.kind.startsWith('choice:'))
    .map((f) => {
      const who = f.signer === 'carrier' ? 'carrier' : 'shipper'
      const when = fieldStage(f) === 'pre-move' ? '' : `, ${fieldStage(f)}`
      return `${f.label || f.id} (${who}${when})`
    })
}

export const isChoice = (f: EsignField): boolean => f.kind.startsWith('choice:')

/** Choice fields by group (`choice:valuation` → its options). */
export function choiceGroups(fields: EsignField[]): Map<string, EsignField[]> {
  const groups = new Map<string, EsignField[]>()
  for (const f of fields.filter(isChoice)) {
    groups.set(f.kind, [...(groups.get(f.kind) ?? []), f])
  }
  return groups
}

/** What the portal sends: field id → value. Signatures and choices are `true`. */
export const SubmittedValues = z
  .record(
    z.string().min(1).max(120),
    z.union([z.boolean(), z.string().max(STAMP_LIMITS.maxTextLength)]),
  )
  .refine((v) => Object.keys(v).length <= 200, 'too many values')
export type SubmittedValues = z.infer<typeof SubmittedValues>

export interface ValueIssue {
  field: string
  message: string
}

export type BuildResult =
  | {
      ok: true
      placements: StampPlacement[]
      /** What was stamped, by field id (server dates included): the record. */
      stamped: Record<string, string | boolean>
    }
  | { ok: false; issues: ValueIssue[] }

/**
 * Turns the customer's submitted values into stamp placements, or the reasons
 * it can't. `signedDate` (YYYY-MM-DD) fills every date field.
 */
export function buildPlacements(
  allFields: EsignField[],
  submitted: SubmittedValues,
  signedDate: string,
): BuildResult {
  const fields = portalFields(allFields)
  const byId = new Map(fields.map((f) => [f.id, f]))
  const issues: ValueIssue[] = []
  const placements: StampPlacement[] = []
  const stamped: Record<string, string | boolean> = {}

  for (const id of Object.keys(submitted)) {
    const f = byId.get(id)
    if (!f) issues.push({ field: id, message: 'not a field you can fill on this document' })
    else if (f.kind === 'date') issues.push({ field: id, message: 'dates are set when you sign' })
  }

  for (const f of fields) {
    const v = submitted[f.id]
    switch (f.kind) {
      case 'signature':
        if (v === true) {
          placements.push({ field: f, value: { kind: 'signature' } })
          stamped[f.id] = true
        } else if (v !== undefined && v !== false) {
          issues.push({ field: f.id, message: 'a signature field takes true' })
        } else if (f.required) {
          issues.push({ field: f.id, message: `${f.label || 'Signature'} is required` })
        }
        break
      case 'initials': {
        const t = typeof v === 'string' ? v.trim() : ''
        if (v !== undefined && typeof v !== 'string') {
          issues.push({ field: f.id, message: 'initials are text' })
        } else if (t.length > 8) {
          issues.push({ field: f.id, message: 'initials are at most 8 characters' })
        } else if (t) {
          placements.push({ field: f, value: { kind: 'initials', text: t } })
          stamped[f.id] = t
        } else if (f.required) {
          issues.push({ field: f.id, message: `${f.label || 'Initials'} are required` })
        }
        break
      }
      case 'text': {
        const t = typeof v === 'string' ? v.trim() : ''
        if (v !== undefined && typeof v !== 'string') {
          issues.push({ field: f.id, message: 'this field is text' })
        } else if (t) {
          placements.push({ field: f, value: { kind: 'text', text: t } })
          stamped[f.id] = t
        } else if (f.required) {
          issues.push({ field: f.id, message: `${f.label || 'This field'} is required` })
        }
        break
      }
      case 'date':
        placements.push({ field: f, value: { kind: 'text', text: signedDate } })
        stamped[f.id] = signedDate
        break
      default:
        // choice:<group>, handled per group below
        if (v !== undefined && typeof v !== 'boolean') {
          issues.push({ field: f.id, message: 'a choice option takes true or false' })
        }
    }
  }

  for (const [group, options] of choiceGroups(fields)) {
    const chosen = options.filter((o) => submitted[o.id] === true)
    const required = options.some((o) => o.required)
    if (chosen.length > 1) {
      issues.push({ field: group, message: 'choose only one option' })
    } else if (chosen.length === 0 && required) {
      issues.push({ field: group, message: `choose one option (${group.slice('choice:'.length)})` })
    } else if (chosen[0]) {
      placements.push({ field: chosen[0], value: { kind: 'tick' } })
      stamped[chosen[0].id] = true
    }
  }

  if (issues.length > 0) return { ok: false, issues }
  if (placements.length === 0) {
    return { ok: false, issues: [{ field: '(root)', message: 'nothing to sign' }] }
  }
  return { ok: true, placements, stamped }
}

// ── The 3-day rule (49 CFR 375.505(h)) ────────────────────────────────────────

/** The bill of lading must be signed at least this many days before loading. */
export const BOL_MIN_DAYS_BEFORE_LOAD = 3
const DAY_MS = 24 * 60 * 60_000

/** YYYY-MM-DD of `d` in UTC. */
export const utcDate = (d: Date): string => d.toISOString().slice(0, 10)

/**
 * Whole days from today to the load date, both as UTC calendar dates. For a US
 * customer the UTC date is the same as or later than their local date, so this
 * can only undercount: an error always leans toward refusing.
 */
export function daysBeforeLoad(loadDate: Date, now: Date): number {
  const today = Date.parse(`${utcDate(now)}T00:00:00.000Z`)
  const load = Date.parse(`${utcDate(loadDate)}T00:00:00.000Z`)
  return Math.round((load - today) / DAY_MS)
}

export function tooLateToSign(loadDate: Date | null, now: Date): boolean {
  return loadDate !== null && daysBeforeLoad(loadDate, now) < BOL_MIN_DAYS_BEFORE_LOAD
}

/** A BOL's portal fields must include the valuation election (375.505(b)(12)). */
export function hasValuationGroup(fields: EsignField[]): boolean {
  return portalFields(fields).some((f) => f.kind === 'choice:valuation')
}
