// ---------------------------------------------------------------------------
// Event catalog — every built-in event an EVENT trigger can subscribe to, with
// what it means and the shape of its payload.
//
// Served publicly at GET /api/v1/event-catalog (handlers/event-catalog.ts) and
// read by the SDK (client.list_event_catalog, MCP pegasus://reference/events,
// `pegasus-workflows events`) and tenant-web's trigger picker, so this file is
// the one place an event is documented. Adding an event to DOMAIN_EVENT_TYPES
// or INTEGRATION_EVENT_TYPES without an entry here fails to compile.
//
// payloadSchema uses the JSON-Schema subset in payload-schema-validator.ts, the
// same one tenant custom events use. Domain-event schemas are closed
// (additionalProperties: false) and each emit site's test validates the payload
// it emits against them, so a payload change without a schema change fails a
// test. Integration (pegII) payloads are passed through from on-prem unchanged
// and their contract is owned by the pegII catalog, so those schemas are open
// and describe only the fields known here.
//
// Every trigger run receives the envelope {domainEventId, eventType, occurredAt,
// payload}; the schemas below describe `payload`.
// ---------------------------------------------------------------------------

// Type-only: handler tests replace the domain-events module with a mock, and the
// catalog must still load there. `satisfies` below enforces coverage at compile
// time; event-catalog.test.ts checks it against the runtime constants.
import type { DomainEventType, IntegrationEventType } from './domain-events'
import { validatePayload, type SchemaCheck } from './payload-schema-validator'

export type EventCatalogSource = 'domain' | 'integration'

export type EventCatalogEntry = {
  name: string
  /** domain = emitted by Pegasus itself; integration = arrives from on-prem pegII. */
  source: EventCatalogSource
  /** When it fires, and when it does not. */
  description: string
  /** JSON Schema (payload-schema-validator subset) for the envelope's `payload`. */
  payloadSchema: Record<string, unknown>
  /** A tenant setting that must be on before the event can fire. */
  requires?: string
  /** Delivery details an author needs: dedupe key, purge rules, pitfalls. */
  notes?: string[]
}

type EntryBody = Omit<EventCatalogEntry, 'name' | 'source'>

const str = (description: string) => ({ type: 'string', description })
const nullableStr = (description: string) => ({ type: ['string', 'null'], description })
const int = (description: string) => ({ type: 'integer', description })
const nullableInt = (description: string) => ({ type: ['integer', 'null'], description })

function closed(
  properties: Record<string, unknown>,
  required: string[] = Object.keys(properties),
): Record<string, unknown> {
  return { type: 'object', properties, required, additionalProperties: false }
}

const MOVE_STATUS = {
  type: 'string',
  enum: ['PENDING', 'SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'],
}

const DOMAIN_ENTRIES = {
  'quote.accepted': {
    description: 'A SENT quote was accepted in Pegasus.',
    payloadSchema: closed({
      quoteId: str('The accepted quote.'),
      moveId: str('The move the quote prices.'),
    }),
  },
  'move.status_changed': {
    description: "A move's status changed in Pegasus.",
    payloadSchema: closed({
      moveId: str('The move.'),
      previousStatus: { ...MOVE_STATUS, description: 'Status before the change.' },
      newStatus: { ...MOVE_STATUS, description: 'Status after the change.' },
    }),
  },
  'invoice.paid': {
    description:
      "A payment brought an invoice's balance from above zero to zero or below. Fires once per crossing, not on every payment.",
    payloadSchema: closed({
      invoiceId: str('The invoice.'),
      moveId: str('The move the invoice bills.'),
      totalAmount: { type: 'number', description: "The invoice's total." },
      totalCurrency: str('ISO 4217 currency code of totalAmount, e.g. "USD".'),
    }),
  },
  'customer.created': {
    description: 'A customer was created in Pegasus.',
    payloadSchema: closed({ customerId: str('The new customer.') }),
  },
  'pegasus_event.received': {
    description: 'An external publisher posted an event to POST /api/v1/events.',
    payloadSchema: closed({
      pegasusEventId: str('The stored event; read it for eventData.'),
      eventType: str("The publisher's own event type, e.g. LEAD_CREATED."),
      eventPublisher: nullableStr('The publisher, when it gave one.'),
    }),
  },
  'feedback.submitted': {
    description:
      'A respondent submitted a feedback survey (magic link). Fires once per request; a second submit is refused.',
    payloadSchema: closed({
      requestId: str('The feedback request.'),
      formKey: str('The form the request rendered.'),
      subject: {
        ...closed({
          type: str('What the feedback is about, e.g. "move".'),
          id: str('Its id (may be a legacy id).'),
        }),
        description: 'The subject given when the request was minted.',
      },
      response: {
        type: 'object',
        description: "The answers, keyed by question id, as validated against the form's schema.",
      },
    }),
  },
  'document.generated': {
    description:
      'A document was generated from a platform template and stored (POST /api/v1/generated-documents). Not fired for a requestKey replay.',
    payloadSchema: closed({
      documentId: str('The GeneratedDocument; fetch it with GET /api/v1/generated-documents/:id.'),
      kind: str('The template kind, e.g. "estimate".'),
      subjectRef: nullableStr('The subject the caller gave, usually the order reference.'),
      pdfSha256: str('Hex SHA-256 of the stored PDF.'),
      pageCount: int('Pages in the PDF.'),
    }),
  },
  'document.signed': {
    description:
      'A customer signed an e-sign task in the customer portal: the signed copy (stamped, with a completion certificate) is stored under Object Lock and the task is completed. Only the customer\'s pre-move fields are signed (see `signers`); carrier and in-person fields are not. Route it to a Workflow instance with correlation_path="payload.orderRef".',
    payloadSchema: closed({
      signingRecordId: str(
        'The SigningRecord; fetch the signed copy with GET /api/v1/signing-records/:id.',
      ),
      documentId: str('The GeneratedDocument that was signed.'),
      taskId: str('The completed portal task.'),
      orderRef: str('The order the portal link belongs to.'),
      kind: str('The document kind, e.g. "rights-receipt".'),
      originalSha256: str('Hex SHA-256 of the unsigned original.'),
      signedSha256: str('Hex SHA-256 of the signed copy.'),
      signers: {
        type: 'array',
        items: { type: 'string' },
        description:
          'Whose fields this signing completed, e.g. ["shipper"]. Not a fully executed document unless every party is listed.',
      },
    }),
  },
  'sms.received': {
    description:
      "A new inbound text arrived on the tenant's RingCentral number. Never for outbound texts or a connect-time backfill.",
    payloadSchema: closed({
      messageId: str('The captured message; get_text_message(messageId) reads it.'),
      source: {
        type: 'string',
        enum: ['THREAD_STORE', 'V1_STORE'],
        description: 'RingCentral store.',
      },
      externalId: str("RingCentral's message id."),
      threadId: nullableStr('Conversation thread, when RingCentral gave one.'),
      fromNumber: str('Sender, E.164.'),
      toNumber: str('Tenant number that received it, E.164.'),
      body: nullableStr('Message text. Becomes null 72h after the event.'),
      rcCreationTime: str('When RingCentral received it (ISO 8601).'),
      connectionId: nullableStr('The RingCentral connection that captured it.'),
    }),
    notes: [
      'Can be delivered twice: dedupe on messageId.',
      'Read body in the run it triggers; it is purged 72h after the event.',
      'Reply with send_sms(to=payload["fromNumber"], ...).',
    ],
  },
  'trip.accepted': {
    description:
      'A longhaul trip was confirmed for its driver in Pegasus (Pending/Offered to Accepted/In-Progress). Not for status changes made in the desktop app.',
    payloadSchema: closed(
      {
        tripId: int('The trip.'),
        driverId: nullableInt('The trip driver.'),
        fromStatusId: int('Trip status before.'),
        toStatusId: int('Trip status after.'),
        assigned: {
          type: 'array',
          description:
            'The driver\'s "Every job" crew members this write put on the trip\'s labor activities.',
          items: closed({
            activityId: int('Labor activity.'),
            memberIds: { type: 'array', items: { type: 'string' }, description: 'Crew members.' },
          }),
        },
        assignFailed: {
          type: 'boolean',
          description: 'Present (true) only when the crew assignment failed; assigned is then [].',
        },
      },
      ['tripId', 'driverId', 'fromStatusId', 'toStatusId', 'assigned'],
    ),
  },
  'shipment.actual_weight_entered': {
    description:
      "A driver saved a shipment's actual weight in the mobile app. Not for weights entered by dispatch or in the desktop app.",
    requires: 'Settings -> App -> Operations -> Driver weights',
    payloadSchema: closed({
      orderNum: int('The shipment (order number).'),
      weight: { ...int('Actual weight in whole pounds.'), minimum: 1 },
      previousWeight: nullableInt('The weight before this save; null when none was recorded.'),
      driverId: nullableInt('Longhaul driver id of the caller, if any.'),
      localDriverEmployeeId: nullableInt('Local crew employee id of the caller, if any.'),
    }),
    notes: [
      'Fires on every save, so previousWeight == weight is a repeat entry.',
      "Use the payload's weight: get_order reads a snapshot from the order's last desktop save, which does not have it yet.",
      'driverId and localDriverEmployeeId are separate id spaces; either may be null.',
    ],
  },
  'shipment.paperwork_submitted': {
    description:
      "A driver said in the mobile app that a shipment's paperwork was submitted to the van line, and Pegasus created a 'Paperwork Submitted' task in MoveManager for the move's financial coordinator (else its dispatcher).",
    requires: 'Settings -> App -> Operations -> Driver paperwork',
    payloadSchema: closed({
      orderNum: int('The shipment (order number).'),
      submissionId: str('The Pegasus submission id.'),
      method: {
        type: 'string',
        enum: ['portal', 'email', 'other'],
        description: 'How the driver says they sent it.',
      },
      note: nullableStr("The driver's note, if any."),
      driverId: nullableInt('Longhaul driver id of the caller, if any.'),
      assigneeKind: {
        type: 'string',
        enum: ['fc', 'dispatcher'],
        description:
          "fc = the order's financial coordinator; dispatcher = its dispatcher (no usable FC).",
      },
      assigneeCode: int('MoveManager employee code the task is assigned to.'),
      taskId: str('The MoveManager task id. Its completion arrives as pegii.task.completed.'),
    }),
    notes: [
      'Fires once per submission. A driver may submit again after a received one, or after 24 hours of waiting.',
      'The task is completed in MoveManager, not in Pegasus.',
    ],
  },
  'itinerary.act_arrived': {
    description:
      'A driver tapped "I\'ve arrived" on one act (a pack, load, delivery, ...) in the mobile app\'s My Itinerary. The arrival is kept in Pegasus and is never written to the legacy order.',
    payloadSchema: closed({
      itemKey: str(
        'The itinerary act: longhaul-activity:<id>, local-job-token:<job>:<token> or order-assigned:<order>:<act>.',
      ),
      sourceKind: {
        type: 'string',
        enum: ['longhaul-activity', 'local-job-token', 'order-assigned'],
        description:
          'Where the act comes from: a longhaul trip activity, a local dispatch job, or the order itself.',
      },
      orderNum: int('The order number.'),
      actCode: nullableStr(
        'The act code (e.g. PACK, LOAD, DEL); null for a local job with no services.',
      ),
      actName: str('The act as the driver sees it.'),
      day: str("The driver's local day, YYYY-MM-DD."),
      arrivedAt: str('When Pegasus received the tap (ISO 8601, UTC).'),
      tripId: nullableInt('The longhaul trip, if the act is on one.'),
      localJobId: nullableInt('The local dispatch job, for a local act.'),
      driverId: nullableInt('Longhaul driver id of the caller, if any.'),
      localDriverEmployeeId: nullableInt('Local crew employee id of the caller, if any.'),
    }),
    notes: [
      'Fires once per arrival: a repeat tap does not re-fire, and an undo emits nothing. A new tap after an undo fires again.',
      'Two drivers on one local job see the same act; the first to tap fires it.',
      'driverId and localDriverEmployeeId are separate id spaces; either may be null.',
    ],
  },
} satisfies Record<DomainEventType, EntryBody>

// Field names from the pegII relay design (plans/completed/pegii-eventbridge-
// integration.md); types are deliberately not declared because this repo has no
// authoritative source for them. None are required.
const PEGII_SHIPMENT_PAYLOAD = {
  type: 'object',
  description:
    'Passed through from the pegII event unchanged; the pegII event catalog owns this contract and may add fields. Fields below are those known to Pegasus; types are not guaranteed.',
  properties: {
    code: { description: 'Shipment code.' },
    projectId: { description: 'Project id.' },
    eticket: { description: 'E-ticket number.' },
    shippedTo: { description: 'Destination name.' },
    carrier: { description: 'Carrier.' },
    driver: { description: 'Driver name.' },
    status: { description: 'Shipment status.' },
  },
}

const INTEGRATION_ENTRIES = {
  'pegii.shipment.opened': {
    description: 'A shipment was opened in the on-prem pegII system (Shipment.Opened).',
    payloadSchema: PEGII_SHIPMENT_PAYLOAD,
    notes: ['Delivered at least once; dedupe on domainEventId.'],
  },
  'pegii.shipment.closed': {
    description: 'A shipment was closed in the on-prem pegII system (Shipment.Closed).',
    payloadSchema: PEGII_SHIPMENT_PAYLOAD,
    notes: ['Delivered at least once; dedupe on domainEventId.'],
  },
  'pegii.sale.saved': {
    description: 'A sale (order) was saved in the on-prem pegII system (Sale.Saved).',
    payloadSchema: {
      type: 'object',
      description:
        'Passed through from the pegII event unchanged; the pegII event catalog owns this contract.',
    },
    notes: ['Delivered at least once; dedupe on domainEventId.'],
  },
  'pegii.task.completed': {
    description:
      'A task Pegasus created through the task API was completed in MoveManager (Task.Completed): in the desktop app or through the API close. Tasks MoveManager made itself do not fire it.',
    payloadSchema: {
      type: 'object',
      description:
        'Passed through from the pegII event unchanged; the pegII event catalog owns this contract and may add fields.',
      properties: {
        taskId: { description: 'MoveManager task id (the id create_task returned).' },
        orderNum: { description: 'Order number.' },
        taskType: { description: "The task type, e.g. 'Paperwork Submitted'." },
        completedAt: { description: 'When it was completed (ISO 8601, UTC).' },
        completedByCode: {
          description: 'MoveManager employee code of whoever completed it; 0 if unknown.',
        },
        completedByName: { description: 'Their name, when known.' },
        source: { description: 'desktop | api.' },
      },
    },
    requires: "The site's MoveManager build must advertise pegii.tasks.paperwork.v1",
    notes: [
      'Delivered at least once; dedupe on domainEventId.',
      'MoveManager has no reopen, so a task completes at most once.',
    ],
  },
} satisfies Record<IntegrationEventType, EntryBody>

/** The full built-in catalog, sorted by name. */
export const EVENT_CATALOG: readonly EventCatalogEntry[] = [
  ...Object.entries(DOMAIN_ENTRIES).map(([name, body]: [string, EntryBody]) => ({
    name,
    source: 'domain' as const,
    ...body,
  })),
  ...Object.entries(INTEGRATION_ENTRIES).map(([name, body]: [string, EntryBody]) => ({
    name,
    source: 'integration' as const,
    ...body,
  })),
].sort((a, b) => a.name.localeCompare(b.name))

const BY_NAME: ReadonlyMap<string, EventCatalogEntry> = new Map(
  EVENT_CATALOG.map((e) => [e.name, e]),
)

export function getEventCatalogEntry(name: string): EventCatalogEntry | undefined {
  return BY_NAME.get(name)
}

/**
 * Check a payload against its event's catalog schema. Used by the emit sites'
 * tests to keep the catalog honest; not called on the live emit path, where a
 * schema slip must not fail a write that has already happened.
 */
export function checkEventPayload(name: string, payload: unknown): SchemaCheck {
  const entry = BY_NAME.get(name)
  if (!entry) return { ok: false, errors: [`unknown event type "${name}"`] }
  return validatePayload(entry.payloadSchema, payload)
}
