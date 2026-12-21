import { describe, it, expect, vi } from 'vitest'
import { createPegiiWarehouseGateway } from '../pegii-warehouse.gateway'
import { PegiiApiError, type PegiiApiClient } from '../../lib/pegii-api-client'

// Replies as movemanager sends them (snake_case, inside `data`, which the client unwraps).
const unit = {
  hu_code: 'HU-U1',
  status: 'Staged',
  piece_count: 2,
  location_code: 'LOC-A1',
  lot_code: 'LOT-L1',
  project_id: 100,
  project_code: 'PRJ-P1',
  project_name: 'Proj One',
  eticket: 940181,
  piece_type: 'PALLET',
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
    gateway: createPegiiWarehouseGateway({
      tenantId: 't1',
      baseUrl: 'https://pegii.test',
      client,
      requireCapabilities,
    }),
  }
}

const notFound = () => new PegiiApiError('PEGII_API_HTTP_ERROR', 'not found', 404)

describe('createPegiiWarehouseGateway', () => {
  describe('listLocations', () => {
    it('reads every location with no skip or take, so the site returns the full list', async () => {
      const rows = Array.from({ length: 619 }, (_, i) => ({
        id: i + 1,
        tracking_code: `LOC-${i + 1}`,
        name: `Bay ${i + 1}`,
        on_hand_units: i % 3,
      }))
      const get = vi.fn().mockResolvedValue(rows)
      const { gateway, requireCapabilities } = gatewayWith(get)

      const out = await gateway.listLocations()

      expect(get).toHaveBeenCalledTimes(1)
      expect(get).toHaveBeenCalledWith('/api/v1/pegii/warehouse/locations')
      expect(get.mock.calls[0]).toHaveLength(1) // no query object at all
      expect(out).toHaveLength(619)
      expect(out[1]).toEqual({ id: 2, code: 'LOC-2', name: 'Bay 2', onHandUnits: 1 })
      expect(requireCapabilities).not.toHaveBeenCalled()
    })

    it('says the site build is too old when it has no locations route', async () => {
      const { gateway } = gatewayWith(vi.fn().mockRejectedValue(notFound()))
      await expect(gateway.listLocations()).rejects.toMatchObject({
        code: 'PEGII_API_CAPABILITY_MISSING',
        message: expect.stringContaining('warehouse locations'),
      })
    })

    it('passes other failures through', async () => {
      const err = new PegiiApiError('PEGII_API_TUNNEL_ERROR', 'down')
      const { gateway } = gatewayWith(vi.fn().mockRejectedValue(err))
      await expect(gateway.listLocations()).rejects.toBe(err)
    })

    it('refuses a malformed reply', async () => {
      const { gateway } = gatewayWith(vi.fn().mockResolvedValue([{ id: 'x' }]))
      await expect(gateway.listLocations()).rejects.toMatchObject({
        code: 'PEGII_API_BAD_ENVELOPE',
      })
    })
  })

  describe('unlocatedCount', () => {
    it('reads the workspace summary, not the unlocated list', async () => {
      const get = vi
        .fn()
        .mockResolvedValue({
          open_receipts: 1,
          open_shipments: 0,
          received_today: null,
          unlocated_units: 9512,
        })
      const { gateway } = gatewayWith(get)
      expect(await gateway.unlocatedCount()).toBe(9512)
      expect(get).toHaveBeenCalledWith('/api/v1/pegii/warehouse/workspace/summary')
    })

    it('is null when the site does not count them yet', async () => {
      const { gateway } = gatewayWith(vi.fn().mockResolvedValue({ unlocated_units: null }))
      expect(await gateway.unlocatedCount()).toBeNull()
    })
  })

  describe('unitsAt', () => {
    it('needs the warehouse map capability and maps the units', async () => {
      const get = vi.fn().mockResolvedValue([unit])
      const { gateway, requireCapabilities } = gatewayWith(get)
      expect(await gateway.unitsAt(7)).toEqual([
        {
          huCode: 'HU-U1',
          status: 'Staged',
          pieceCount: 2,
          locationCode: 'LOC-A1',
          lotCode: 'LOT-L1',
          projectId: 100,
          projectCode: 'PRJ-P1',
          projectName: 'Proj One',
          eticket: 940181,
          pieceType: 'PALLET',
        },
      ])
      expect(get).toHaveBeenCalledWith('/api/v1/pegii/warehouse/locations/7/handling-units')
      expect(requireCapabilities.mock.calls[0]![1]).toEqual(['pegii.warehouse.map.v1'])
    })

    it('is null for a location the site no longer has', async () => {
      const { gateway } = gatewayWith(vi.fn().mockRejectedValue(notFound()))
      expect(await gateway.unitsAt(7)).toBeNull()
    })

    it('does not call the site when the capability is missing', async () => {
      const get = vi.fn()
      const missing = vi
        .fn()
        .mockRejectedValue(new PegiiApiError('PEGII_API_CAPABILITY_MISSING', 'no'))
      const { gateway } = gatewayWith(get, missing)
      await expect(gateway.unitsAt(7)).rejects.toMatchObject({
        code: 'PEGII_API_CAPABILITY_MISSING',
      })
      expect(get).not.toHaveBeenCalled()
    })

    it('accepts an older reply without eticket or piece_type as null', async () => {
      const { eticket: _e, piece_type: _p, ...old } = unit
      const { gateway } = gatewayWith(vi.fn().mockResolvedValue([old]))
      expect((await gateway.unitsAt(7))![0]).toMatchObject({ eticket: null, pieceType: null })
    })
  })

  describe('find', () => {
    it.each([
      [{ eticket: 940181 }, { eticket: 940181 }],
      [{ code: 'HU-U1' }, { code: 'HU-U1' }],
    ])('searches by %j', async (query, sent) => {
      const get = vi.fn().mockResolvedValue([unit])
      const { gateway, requireCapabilities } = gatewayWith(get)
      expect(await gateway.find(query)).toHaveLength(1)
      expect(get).toHaveBeenCalledWith('/api/v1/pegii/warehouse/handling-units/find', sent)
      expect(requireCapabilities.mock.calls[0]![1]).toEqual(['pegii.warehouse.map.v1'])
    })
  })
})
