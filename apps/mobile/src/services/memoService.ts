import * as Crypto from 'expo-crypto'
import type { DriverMemoRecipientRole } from '@pegasus/domain'
import { getApiClient } from '../api/client'

// ---------------------------------------------------------------------------
// Driver order memos. The driver writes a MoveManager order memo to the
// order's ops, customer service or finance coordinator; the API resolves the
// person from the order. The list holds only memos drivers sent on the order,
// with whether MoveManager shows each one acknowledged.
// ---------------------------------------------------------------------------

/**
 * sending — not confirmed in MoveManager yet (sending again finishes it);
 * sent / acknowledged / deleted — its state in MoveManager;
 * unknown — sent, but MoveManager couldn't be asked just now.
 */
export type DriverMemoStatus =
  'sending' | 'sent' | 'acknowledged' | 'deleted' | 'failed' | 'unknown'

export interface DriverMemo {
  id: string
  orderNum: number
  driverName: string | null
  recipientRole: DriverMemoRecipientRole | string
  personName: string | null
  memoType: number
  memoTypeLabel: string | null
  subject: string
  text: string
  status: DriverMemoStatus
  errorCode: string | null
  createdAt: string
  sentAt: string | null
}

export interface MemoRecipient {
  role: DriverMemoRecipientRole
  label: string
  name: string | null
  /** False when the order has nobody in this role: it can't be picked. */
  assigned: boolean
}

export interface MemoType {
  code: number
  label: string
}

export interface ShipmentMemos {
  memos: DriverMemo[]
  recipients: MemoRecipient[]
  /** The office's memo types; empty when MoveManager can't be reached. */
  memoTypes: MemoType[]
  canSend: boolean
}

export interface SendMemoInput {
  /** One per compose: a retry sends the same key, so the office never gets two memos. */
  clientKey: string
  recipient: DriverMemoRecipientRole
  memoType: number
  text: string
}

/** A key the API accepts (8–64 of `[A-Za-z0-9_-]`). Hermes has no global crypto.randomUUID. */
export function newMemoKey(): string {
  return Crypto.randomUUID()
}

const path = (orderNum: string | number) =>
  `/api/v1/onprem/longhaul/driver/shipments/${encodeURIComponent(String(orderNum))}/memos`

export const MemoService = {
  async list(orderNum: string | number): Promise<ShipmentMemos> {
    return getApiClient().fetch<ShipmentMemos>(path(orderNum))
  },

  async send(orderNum: string | number, input: SendMemoInput): Promise<DriverMemo> {
    return getApiClient().fetch<DriverMemo>(path(orderNum), {
      method: 'POST',
      body: JSON.stringify({
        clientKey: input.clientKey,
        recipient: input.recipient,
        memoType: input.memoType,
        text: input.text.trim(),
      }),
    })
  },
}
