// ---------------------------------------------------------------------------
// sitePaperworkReady: the site must advertise both pegii.tasks.v1 and
// pegii.tasks.paperwork.v1; any failure is "not ready" and is remembered for a
// minute so an unreachable site doesn't slow every /me/driver.
// ---------------------------------------------------------------------------

import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest'
import type * as PegiiCapabilitiesModule from './pegii-capabilities'

vi.mock('./pegii-capabilities', async (orig) => ({
  ...(await orig<typeof PegiiCapabilitiesModule>()),
  getPegiiVersionInfo: vi.fn(),
}))
vi.mock('./pegii-overlay-target', () => ({ resolvePegiiOverlayTarget: vi.fn() }))

import { getPegiiVersionInfo } from './pegii-capabilities'
import { resolvePegiiOverlayTarget, type PegiiOverlayDb } from './pegii-overlay-target'
import { __resetPaperworkProbeCacheForTests, sitePaperworkReady } from './driver-paperwork'

const versionMock = getPegiiVersionInfo as unknown as Mock
const targetMock = resolvePegiiOverlayTarget as unknown as Mock
const db = {} as PegiiOverlayDb

beforeEach(() => {
  vi.resetAllMocks()
  __resetPaperworkProbeCacheForTests()
  targetMock.mockResolvedValue({ ok: true, target: { base: 'http://site' } })
})

describe('sitePaperworkReady', () => {
  it('is true only when the site advertises both task capabilities', async () => {
    versionMock.mockResolvedValue({
      version: 'x',
      capabilities: ['pegii.tasks.v1', 'pegii.tasks.paperwork.v1'],
    })
    expect(await sitePaperworkReady(db, 't1')).toBe(true)
    versionMock.mockResolvedValue({ version: 'x', capabilities: ['pegii.tasks.v1'] })
    expect(await sitePaperworkReady(db, 't1')).toBe(false)
  })

  it('is false when the tenant has no site', async () => {
    targetMock.mockResolvedValue({ ok: false, code: 'PEGII_API_NO_PEER', message: 'none' })
    expect(await sitePaperworkReady(db, 't1')).toBe(false)
    expect(versionMock).not.toHaveBeenCalled()
  })

  it('remembers a failed probe for a minute, per tenant', async () => {
    let clock = 1_000_000
    const now = () => clock
    versionMock.mockRejectedValue(new Error('tunnel down'))
    expect(await sitePaperworkReady(db, 't1', undefined, now)).toBe(false)
    expect(versionMock).toHaveBeenCalledTimes(1)

    versionMock.mockResolvedValue({
      version: 'x',
      capabilities: ['pegii.tasks.v1', 'pegii.tasks.paperwork.v1'],
    })
    clock += 59_000
    expect(await sitePaperworkReady(db, 't1', undefined, now)).toBe(false)
    expect(versionMock).toHaveBeenCalledTimes(1)
    // Another tenant is not affected.
    expect(await sitePaperworkReady(db, 't2', undefined, now)).toBe(true)

    clock += 2_000
    expect(await sitePaperworkReady(db, 't1', undefined, now)).toBe(true)
  })
})
