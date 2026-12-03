import * as Crypto from 'expo-crypto'
import { getApiClient } from '../api/client'

// ---------------------------------------------------------------------------
// Driver "paperwork submitted". The driver says a shipment's paperwork went to
// the van line; the API creates a MoveManager task for the move's financial
// coordinator (else its dispatcher), and completing it there marks the
// submission received (a `paperwork.received` push and Activity row).
// ---------------------------------------------------------------------------

export type PaperworkMethod = 'portal' | 'email' | 'other'

export const PAPERWORK_METHOD_LABELS: Record<PaperworkMethod, string> = {
  portal: 'Van line portal',
  email: 'Email',
  other: 'Another way',
}

export interface PaperworkSubmission {
  id: string
  orderNum: number
  status: 'submitted' | 'received'
  method: PaperworkMethod | string
  note: string | null
  /** fc = the financial coordinator; dispatcher = no usable FC on the order. */
  assigneeKind: 'fc' | 'dispatcher' | string | null
  assigneeName: string | null
  submittedAt: string | null
  receivedAt: string | null
  receivedByName: string | null
}

export interface PaperworkState {
  /** The latest submission, or null when there is none yet. */
  submission: PaperworkSubmission | null
  /** False while the latest one is being created, or has waited under 24 hours. */
  canSubmit: boolean
}

export interface PaperworkSubmitInput {
  /** One per tap: a retry of the same tap sends the same key, so it never makes a second task. */
  clientKey: string
  method: PaperworkMethod
  note?: string
  /** The device's local day, `YYYY-MM-DD`: the task is due that day. */
  today: string
}

/** A key the API accepts (8–64 of `[A-Za-z0-9_-]`). Hermes has no global crypto.randomUUID. */
export function newPaperworkKey(): string {
  return Crypto.randomUUID()
}

const path = (orderNum: string | number) =>
  `/api/v1/onprem/longhaul/driver/shipments/${encodeURIComponent(String(orderNum))}/paperwork`

export const PaperworkService = {
  async getState(orderNum: string | number): Promise<PaperworkState> {
    return getApiClient().fetch<PaperworkState>(path(orderNum))
  },

  async submit(orderNum: string | number, input: PaperworkSubmitInput): Promise<PaperworkState> {
    const note = input.note?.trim()
    return getApiClient().fetch<PaperworkState>(path(orderNum), {
      method: 'POST',
      body: JSON.stringify({
        clientKey: input.clientKey,
        method: input.method,
        today: input.today,
        ...(note ? { note } : {}),
      }),
    })
  },
}
