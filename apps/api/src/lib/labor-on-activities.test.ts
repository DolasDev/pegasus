/**
 * Labor names per longhaul activity, against real Postgres through the
 * tenant-scoped client. Legacy activity ids repeat across tenants, so the
 * isolation case is the one a mocked client could not catch.
 *
 * Crews are platform-wide: every number here is in the 404-555-07xx block and
 * is wiped by that prefix. Skipped automatically when DATABASE_URL is unset.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import { db } from '../db'
import { createTenantDb } from './prisma'
import { laborByActivity } from './labor-on-activities'

const hasDb = Boolean(process.env['DATABASE_URL'])
const PREFIX = '+1404555070'
const PHONE_1 = `${PREFIX}1`
const PHONE_2 = `${PREFIX}2`

describe.skipIf(!hasDb)('laborByActivity (integration)', () => {
  let tenantA: string
  let tenantB: string
  let userA: string
  let userB: string

  const read = (tenantId: string, ids: number[]) =>
    laborByActivity(
      createTenantDb(db as unknown as PrismaClient, tenantId) as unknown as PrismaClient,
      tenantId,
      ids,
    )

  async function wipe() {
    await db.crew.deleteMany({ where: { phone: { startsWith: PREFIX } } })
    // Cascades to My Crew members and their activity rows.
    await db.tenantUser.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } })
  }

  const crew = (phone: string, name: string) =>
    db.crew.create({ data: { phone, name, createdByUserId: userA, updatedByUserId: userA } })

  const packer = (crewPhone: string, firstName: string, lastName: string, removedAt?: Date) =>
    db.packer.create({
      data: {
        crewPhone,
        firstName,
        lastName,
        phone: '+14045559999',
        email: `${firstName}@packer.test`,
        createdByUserId: userA,
        updatedByUserId: userA,
        removedAt: removedAt ?? null,
      },
    })

  const assign = (activityId: number, crewPhone: string, packerIds: string[] = []) =>
    db.activityLaborCrew.create({
      data: {
        tenantId: tenantA,
        activityId,
        orderNum: 100,
        crewPhone,
        assignedByUserId: userA,
        packers: { create: packerIds.map((packerId) => ({ packerId, tenantId: tenantA })) },
      },
    })

  async function member(tenantId: string, userId: string, firstName: string, activityId: number) {
    const m = await db.driverCrewMember.create({
      data: { tenantId, tenantUserId: userId, firstName, lastName: 'Tran', phone: '+14045559998' },
    })
    await db.activityLaborMember.create({
      data: { tenantId, activityId, orderNum: 100, memberId: m.id },
    })
    return m
  }

  beforeAll(async () => {
    const upsert = (slug: string) =>
      db.tenant.upsert({ where: { slug }, create: { name: slug, slug }, update: {} })
    tenantA = (await upsert('test-labor-on-activities-a')).id
    tenantB = (await upsert('test-labor-on-activities-b')).id
  })

  beforeEach(async () => {
    await wipe()
    const mk = async (tenantId: string) =>
      (
        await db.tenantUser.create({
          data: { tenantId, email: 'd@labor-on-activities.test', roleNames: ['driver'] },
        })
      ).id
    userA = await mk(tenantA)
    userB = await mk(tenantB)
  })

  afterAll(async () => {
    await wipe().catch(() => undefined)
    await db.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } }).catch(() => undefined)
    await db.$disconnect()
  })

  it('lists crews with their selected packers, and My Crew members, by name only', async () => {
    await crew(PHONE_1, 'Ortiz Crew')
    const sam = await packer(PHONE_1, 'Sam', 'Ortiz')
    await packer(PHONE_1, 'Not', 'Selected')
    await assign(1, PHONE_1, [sam.id])
    await member(tenantA, userA, 'Jo', 1)

    // The exact shape: no phone, email or id reaches the board.
    expect([...(await read(tenantA, [1, 2]))]).toEqual([
      [1, { crews: [{ name: 'Ortiz Crew', packers: ['Sam Ortiz'] }], people: ['Jo Tran'] }],
    ])
  })

  it('shows the company nickname over the crew name, and a crew with no packers', async () => {
    await crew(PHONE_1, 'Ortiz Crew')
    await crew(PHONE_2, 'Blank Nickname Crew')
    await db.companyCrewLink.createMany({
      data: [
        { tenantId: tenantA, crewPhone: PHONE_1, nickname: 'The A Team' },
        { tenantId: tenantA, crewPhone: PHONE_2, nickname: null },
        // Another company's nickname for the same crew is theirs alone.
        { tenantId: tenantB, crewPhone: PHONE_2, nickname: 'Tenant B name' },
      ],
    })
    await assign(1, PHONE_1)
    await assign(1, PHONE_2)
    expect((await read(tenantA, [1])).get(1)?.crews).toEqual([
      { name: 'The A Team', packers: [] },
      { name: 'Blank Nickname Crew', packers: [] },
    ])
  })

  it('keeps people since removed: it is the record of who worked the job', async () => {
    await crew(PHONE_1, 'Ortiz Crew')
    const gone = await packer(PHONE_1, 'Gone', 'Packer', new Date())
    await assign(1, PHONE_1, [gone.id])
    const m = await member(tenantA, userA, 'Left', 1)
    await db.driverCrewMember.update({ where: { id: m.id }, data: { removedAt: new Date() } })

    expect((await read(tenantA, [1])).get(1)).toEqual({
      crews: [{ name: 'Ortiz Crew', packers: ['Gone Packer'] }],
      people: ['Left Tran'],
    })
  })

  it("never reads another tenant's labor for the same activity id", async () => {
    await member(tenantB, userB, 'Theirs', 1)
    expect((await read(tenantA, [1])).size).toBe(0)
    expect((await read(tenantB, [1])).get(1)?.people).toEqual(['Theirs Tran'])
  })

  it('reads nothing for no ids', async () => {
    expect((await read(tenantA, [])).size).toBe(0)
  })
})
