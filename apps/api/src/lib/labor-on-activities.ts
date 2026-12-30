// ---------------------------------------------------------------------------
// Who is assigned as labor on longhaul activities, by NAME only, for the
// Services board's labor icon.
//
// Names only on purpose: a My Crew member's contact details are private to the
// driver whose crew they are (handlers/labor.ts), so the selects never load
// them. People since removed from a crew stay listed, as on the Labor tab: the
// assignment is the record of who worked the job.
// ---------------------------------------------------------------------------

import type { PrismaClient } from '@prisma/client'

export interface BoardLabor {
  crews: Array<{ name: string; packers: string[] }>
  /** My Crew members on a longhaul activity, or a local job's helpers. */
  people: string[]
}

const fullName = (p: { firstName: string; lastName: string }) =>
  `${p.firstName} ${p.lastName}`.trim()

const PERSON = { select: { firstName: true, lastName: true } } as const

/**
 * Labor per activity id; an activity with none has no entry. `db` must be the
 * tenant-scoped client: legacy activity ids repeat across tenants.
 */
export async function laborByActivity(
  db: PrismaClient,
  tenantId: string,
  activityIds: readonly number[],
): Promise<Map<number, BoardLabor>> {
  const out = new Map<number, BoardLabor>()
  if (activityIds.length === 0) return out
  const where = { activityId: { in: [...activityIds] } }
  const [crews, members] = await Promise.all([
    db.activityLaborCrew.findMany({
      where,
      select: {
        activityId: true,
        crewPhone: true,
        crew: { select: { name: true } },
        packers: { select: { packer: PERSON } },
      },
      orderBy: { createdAt: 'asc' },
    }),
    db.activityLaborMember.findMany({
      where,
      select: { activityId: true, member: PERSON },
      orderBy: { createdAt: 'asc' },
    }),
  ])
  const phones = [...new Set(crews.map((c) => c.crewPhone))]
  const company = phones.length
    ? await db.companyCrewLink.findMany({
        where: { tenantId, crewPhone: { in: phones } },
        select: { crewPhone: true, nickname: true },
      })
    : []
  const nicknames = new Map(company.map((l) => [l.crewPhone, l.nickname]))

  const entry = (id: number): BoardLabor => {
    const existing = out.get(id)
    if (existing) return existing
    const created: BoardLabor = { crews: [], people: [] }
    out.set(id, created)
    return created
  }
  for (const c of crews) {
    entry(c.activityId).crews.push({
      name: nicknames.get(c.crewPhone) || c.crew.name,
      packers: c.packers.map((p) => fullName(p.packer)).sort((a, b) => a.localeCompare(b)),
    })
  }
  for (const m of members) entry(m.activityId).people.push(fullName(m.member))
  return out
}
