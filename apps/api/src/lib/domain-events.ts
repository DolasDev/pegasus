// ---------------------------------------------------------------------------
// Domain-event outbox — canonical event taxonomy + transactional emit helper.
//
// emitDomainEvent() writes a DomainEvent row via the caller's Prisma client.
// Callers MUST invoke it inside the same transaction as the domain state
// change it describes — atomicity comes from the caller's transaction, not
// from this helper. Nothing consumes the table yet; the Phase 3 trigger
// dispatcher will drain undispatched rows (see prisma/schema.prisma).
//
// The five launch event names are a PUBLIC CONTRACT (Phase 3 Resolved #4):
// additions are easy, renames are breaking. Add new event types here so this
// file stays the single source of truth for the taxonomy, and document each one
// in lib/event-catalog.ts (description + payload schema; the build fails until
// you do). That catalog is what authors read, via GET /api/v1/event-catalog.
// ---------------------------------------------------------------------------

import type { Prisma } from '@prisma/client'

/** The launch domain-event types. Renames are breaking — treat as API. */
export const DOMAIN_EVENT_TYPES = [
  'quote.accepted',
  'move.status_changed',
  'invoice.paid',
  'customer.created',
  'pegasus_event.received',
  // Emitted by the public feedback respond endpoint when a valid response is
  // recorded (handlers/feedback-public.ts). Payload: { requestId, formKey,
  // subject: { type, id }, response }. A workflow EVENT trigger subscribes to it
  // (v2 dot-path filters can match on formKey / subject.type).
  'feedback.submitted',
  // Emitted when POST /api/v1/documents/generate stores a new document
  // (lib/document-generation.ts). Not emitted for a requestKey replay. Payload:
  // { documentId, kind, subjectRef, pdfSha256, pageCount }.
  'document.generated',
  // Emitted once when a customer signs an e-sign portal task
  // (lib/esign/sign.ts). Payload: { signingRecordId, documentId, taskId,
  // orderRef, kind, originalSha256, signedSha256, signers }.
  'document.signed',
  // Emitted once per NEW inbound SMS captured from a tenant's RingCentral
  // connection (repositories/messaging.repository.ts captureMessage). Only
  // incremental syncs emit — a connect-time backfill does not replay history.
  // Payload: { messageId, source, externalId, threadId, fromNumber, toNumber,
  // body, rcCreationTime, connectionId }. Carries `body` (a snapshot, unlike
  // the pointer-only events) because the message body is purged 72h after
  // on-prem forwarding and there is no message read endpoint. The buffer-purge
  // cron nulls payload.body 72h after dispatch (purgeReceivedEventBodies).
  'sms.received',
  // Emitted when a longhaul trip's status confirms its driver — Pending/Offered
  // into Accepted/In-Progress — through PATCH /onprem/longhaul/trips/:id/status
  // (handlers/longhaul-cloud/trips-write.ts → lib/labor-auto-assign.ts). Not
  // emitted for status changes made in the legacy desktop app, which Pegasus
  // never sees. Payload: { tripId, driverId, fromStatusId, toStatusId,
  // assigned: [{ activityId, memberIds }] } — `assigned` is the My Crew members
  // the same write added to the trip's labor activities. When that lookup or
  // write failed, the event still fires with `assigned: []` and `assignFailed: true`.
  'trip.accepted',
  // Emitted each time a driver saves a shipment's actual weight in the mobile
  // app — PATCH /onprem/longhaul/driver/shipments/:orderNum/weight
  // (handlers/longhaul-cloud/driver-shipment-weight.ts). NOT emitted for weights
  // entered by dispatch in tenant-web or in the legacy desktop app. Payload:
  // { orderNum, weight, previousWeight, driverId, localDriverEmployeeId }: pounds;
  // previousWeight is null when none was recorded; the two ids are the caller's
  // longhaul driver and local crew ids, either may be null. Fires on every
  // successful save, so previousWeight === weight is a repeat entry.
  'shipment.actual_weight_entered',
  // Emitted when a driver says a shipment's paperwork was submitted to the van
  // line and its MoveManager task was created — POST
  // /onprem/longhaul/driver/shipments/:orderNum/paperwork
  // (handlers/longhaul-cloud/driver-shipment-paperwork.ts). Payload: { orderNum,
  // submissionId, method, note, driverId, assigneeKind, assigneeCode, taskId }:
  // method is portal | email | other; assigneeKind is fc | dispatcher; taskId is
  // the MoveManager task id. Its completion arrives as pegii.task.completed.
  'shipment.paperwork_submitted',
  // Emitted when a driver taps "I've arrived" on an act in the mobile app's My
  // Itinerary — PUT /onprem/longhaul/me/itinerary/acts/arrived
  // (handlers/longhaul-cloud/itinerary.ts), in the same transaction as the
  // ARRIVED act fact. Only on the not-arrived → arrived transition: a repeat tap
  // does not re-fire, an undo emits nothing, a re-arrival after an undo fires
  // again. Payload: { itemKey, sourceKind, orderNum, actCode, actName, day,
  // arrivedAt, tripId, localJobId, driverId, localDriverEmployeeId }.
  'itinerary.act_arrived',
] as const

export type DomainEventType = (typeof DOMAIN_EVENT_TYPES)[number]

/**
 * Platform-provided INTEGRATION event types: legacy pegII / MoveManager events
 * that arrive over the integration EventBridge bus and are mapped to DomainEvents
 * by lambda-integration-event-map.ts. These are globally triggerable (every
 * tenant may build a WorkflowTrigger on them) but kept SEPARATE from the
 * DOMAIN_EVENT_TYPES platform taxonomy above — they are not emitted by Pegasus
 * domain writes, they're ingested from on-prem.
 *
 * Each name is the lowercased pegII catalog DetailType under the `pegii.`
 * namespace (Shipment.Opened → pegii.shipment.opened). This list MUST stay in
 * sync with the mapper's deriveEventType output as the catalog grows; the
 * `pegii.` prefix is reserved (see handlers/event-types.ts) so a tenant can't
 * register a colliding custom event. Catalog source of truth:
 * GET /api/v1/pegii/events/catalog.
 */
export const INTEGRATION_EVENT_TYPES = [
  'pegii.shipment.opened',
  'pegii.shipment.closed',
  'pegii.sale.saved',
  // A task Pegasus created (through the task API) was completed in MoveManager
  // (Task.Completed). Also marks a driver's paperwork submission received
  // (lib/driver-paperwork applyPaperworkTaskCompleted).
  'pegii.task.completed',
] as const

export type IntegrationEventType = (typeof INTEGRATION_EVENT_TYPES)[number]

/** Reserved event-name namespace owned by the integration pipeline. */
export const INTEGRATION_EVENT_TYPE_PREFIX = 'pegii.'

export type EmitDomainEventInput = {
  tenantId: string
  eventType: DomainEventType
  /** Entity ids + minimal context. Consumers refetch authoritative state. */
  payload: Record<string, unknown>
}

/**
 * Appends one row to the domain-event outbox using the given Prisma client.
 *
 * `tx` accepts either a plain client or an interactive-transaction client
 * (`Prisma.TransactionClient` is the structural subset both satisfy). Callers
 * thread the `tx` from `db.$transaction(async (tx) => ...)` so the outbox row
 * commits or rolls back together with the domain write.
 */
export async function emitDomainEvent(
  tx: Prisma.TransactionClient,
  input: EmitDomainEventInput,
): Promise<void> {
  await tx.domainEvent.create({
    data: {
      tenantId: input.tenantId,
      eventType: input.eventType,
      payload: input.payload as Prisma.InputJsonValue,
    },
  })
}

export type EmitTenantEventInput = {
  tenantId: string
  /** A tenant-defined custom event name (a TenantEventType.name). Unlike the
   * platform taxonomy above this is an arbitrary string, NOT a DomainEventType. */
  eventType: string
  payload: Record<string, unknown>
}

/**
 * Appends one row to the SAME domain-event outbox as emitDomainEvent, but for a
 * tenant-defined CUSTOM event type. Kept separate so platform emitters stay
 * compile-time typed against DomainEventType while this path accepts the open
 * string set of the tenant registry.
 *
 * The eventType is NOT validated against any allowlist here — callers (the emit
 * handler, the dispatcher's domain-condition deriver) validate against the
 * tenant's TenantEventType registry before calling. Same transaction contract
 * as emitDomainEvent: pass the `tx` from `db.$transaction(...)` so the outbox
 * row commits or rolls back with its surrounding write.
 */
export async function emitTenantEvent(
  tx: Prisma.TransactionClient,
  input: EmitTenantEventInput,
): Promise<void> {
  await tx.domainEvent.create({
    data: {
      tenantId: input.tenantId,
      eventType: input.eventType,
      payload: input.payload as Prisma.InputJsonValue,
    },
  })
}
