import { describe, it, expect, vi } from 'vitest'
import type { OrderServicesSource } from '@pegasus/domain'
import { createPegiiOrderServicesGateway } from '../pegii-order-services.gateway'
import { PegiiApiError, type PegiiApiClient } from '../../lib/pegii-api-client'

const reply: OrderServicesSource = {
  orderNumber: 490317,
  services: [
    {
      id: 81234,
      description: 'Crating',
      detail: null,
      status: 'A',
      statusLabel: 'Authorized',
      location: 'O',
      originQuantity: 1,
      destinationQuantity: null,
      originProvider: { code: '3', label: '3rd Party Service' },
      destinationProvider: null,
      thirdPartyOrderId: 5521,
      crateId: 991,
    },
  ],
  thirdPartyOrders: [
    {
      id: 5521,
      vendorName: 'CMS',
      isQuote: false,
      isCod: false,
      originDateFrom: '2026-12-28',
      originDateTo: null,
      destinationDateFrom: null,
      destinationDateTo: null,
    },
  ],
  crates: [
    {
      id: 991,
      item: 'GLASS TOP',
      quantity: 1,
      estimated: { length: 40, width: 30, height: 5 },
      actual: null,
      room: null,
      material: 'Slat',
      built: false,
      isCod: false,
    },
  ],
}

function gatewayWith(
  get: PegiiApiClient['get'],
  requireCapabilities = vi.fn().mockResolvedValue(undefined),
) {
  const client: PegiiApiClient = {
    get,
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    getHealth: vi.fn(),
  }
  return {
    requireCapabilities,
    gateway: createPegiiOrderServicesGateway({
      tenantId: 't1',
      baseUrl: 'https://pegii.test',
      client,
      requireCapabilities,
    }),
  }
}

describe('createPegiiOrderServicesGateway', () => {
  it('reads the order’s services after checking the capability', async () => {
    const get = vi.fn().mockResolvedValue(reply)
    const { gateway, requireCapabilities } = gatewayWith(get)
    expect(await gateway.getOrderServices(490317)).toEqual(reply)
    expect(get).toHaveBeenCalledWith('/api/v1/pegii/orders/490317/services')
    expect(requireCapabilities.mock.calls[0]![1]).toEqual(['pegii.orders.services.v1'])
  })

  it('never calls a site without the capability', async () => {
    const missing = new PegiiApiError('PEGII_API_CAPABILITY_MISSING', 'old site')
    const get = vi.fn()
    const { gateway } = gatewayWith(get, vi.fn().mockRejectedValue(missing))
    await expect(gateway.getOrderServices(1)).rejects.toBe(missing)
    expect(get).not.toHaveBeenCalled()
  })

  it('answers null for an order the site doesn’t have, and rethrows anything else', async () => {
    const notFound = new PegiiApiError('PEGII_API_HTTP_ERROR', 'no', 404, 'ORDER_NOT_FOUND')
    expect(
      await gatewayWith(vi.fn().mockRejectedValue(notFound)).gateway.getOrderServices(1),
    ).toBeNull()
    const down = new PegiiApiError('PEGII_API_TUNNEL_ERROR', 'down')
    await expect(
      gatewayWith(vi.fn().mockRejectedValue(down)).gateway.getOrderServices(1),
    ).rejects.toBe(down)
  })

  it('refuses a malformed reply, and drops fields it doesn’t know', async () => {
    const bad = { ...reply, services: [{ ...reply.services[0], status: 5 }] }
    await expect(
      gatewayWith(vi.fn().mockResolvedValue(bad)).gateway.getOrderServices(1),
    ).rejects.toMatchObject({ code: 'PEGII_API_BAD_ENVELOPE' })

    const extra = { ...reply, services: [{ ...reply.services[0], cost: 250, notes: 'internal' }] }
    expect(await gatewayWith(vi.fn().mockResolvedValue(extra)).gateway.getOrderServices(1)).toEqual(
      reply,
    )
  })
})
