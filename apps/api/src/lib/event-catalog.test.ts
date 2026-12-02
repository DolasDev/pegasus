import { describe, expect, it } from 'vitest'
import { DOMAIN_EVENT_TYPES, INTEGRATION_EVENT_TYPES } from './domain-events'
import { EVENT_CATALOG, checkEventPayload, getEventCatalogEntry } from './event-catalog'
import { validatePayloadSchema } from './payload-schema-validator'

describe('EVENT_CATALOG', () => {
  it('has exactly one entry per built-in event type', () => {
    const names = EVENT_CATALOG.map((e) => e.name)
    expect(new Set(names).size).toBe(names.length)
    expect([...names].sort()).toEqual([...DOMAIN_EVENT_TYPES, ...INTEGRATION_EVENT_TYPES].sort())
  })

  it('is sorted by name', () => {
    const names = EVENT_CATALOG.map((e) => e.name)
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)))
  })

  it('tags each entry with its source', () => {
    for (const name of DOMAIN_EVENT_TYPES) expect(getEventCatalogEntry(name)?.source).toBe('domain')
    for (const name of INTEGRATION_EVENT_TYPES) {
      expect(getEventCatalogEntry(name)?.source).toBe('integration')
    }
  })

  it.each(EVENT_CATALOG.map((e) => [e.name, e] as const))(
    '%s has a description and a schema the payload validator supports',
    (_name, entry) => {
      expect(entry.description.length).toBeGreaterThan(10)
      expect(validatePayloadSchema(entry.payloadSchema)).toEqual({ ok: true })
    },
  )

  it('closes every domain-event schema so an undocumented field fails', () => {
    for (const name of DOMAIN_EVENT_TYPES) {
      expect(getEventCatalogEntry(name)?.payloadSchema['additionalProperties']).toBe(false)
    }
  })
})

describe('checkEventPayload', () => {
  const weight = {
    orderNum: 1234,
    weight: 8200,
    previousWeight: null,
    driverId: 7,
    localDriverEmployeeId: null,
  }

  it('accepts a payload that matches the schema', () => {
    expect(checkEventPayload('shipment.actual_weight_entered', weight)).toEqual({ ok: true })
  })

  it('rejects an undocumented field', () => {
    const r = checkEventPayload('shipment.actual_weight_entered', { ...weight, extra: 1 })
    expect(r.ok).toBe(false)
  })

  it('rejects a missing required field', () => {
    const { previousWeight: _omit, ...rest } = weight
    expect(checkEventPayload('shipment.actual_weight_entered', rest).ok).toBe(false)
  })

  it('rejects an unknown event type', () => {
    expect(checkEventPayload('no.such_event', {})).toEqual({
      ok: false,
      errors: ['unknown event type "no.such_event"'],
    })
  })

  it('keeps pegII payloads open (the pegII catalog owns them)', () => {
    expect(
      checkEventPayload('pegii.shipment.opened', { code: 'SHIP-1', somethingNew: true }),
    ).toEqual({ ok: true })
  })
})
