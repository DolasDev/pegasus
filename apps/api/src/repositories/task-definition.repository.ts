// ---------------------------------------------------------------------------
// TaskDefinition — a tenant's recurring task, as data (task queue Phase 3c).
//
// Versions are immutable. `put` writes `version + 1` when the content differs
// from the latest version, and answers the latest unchanged when it doesn't, so
// re-publishing the same definition is a no-op. `retire` stamps `retiredAt` on
// every version: a retired key can't create new tasks, and its open tasks keep
// the version they were created from (Steve, Q4). A later `put` revives the key
// as a new, live version.
//
// Every query names `tenantId` itself, so the repository is isolated on the
// root client too.
// ---------------------------------------------------------------------------

import { Prisma, type PrismaClient, type TaskDefinition } from '@prisma/client'
import { canonicalJson, type TaskPredicate } from '@pegasus/domain'

export type TaskDefinitionRow = TaskDefinition

/** The content a version carries; `put` compares exactly these fields. */
export interface TaskDefinitionContent {
  title: string
  owningRole: string
  description: string | null
  priority: string
  dueInDays: number | null
  /** Validated with @pegasus/domain validateTaskPredicate before it gets here. */
  appliesWhen: TaskPredicate | null
  satisfiedWhen: TaskPredicate | null
}

export interface PutDefinitionResult {
  definition: TaskDefinitionRow
  /** False when the content matched the latest live version (nothing written). */
  created: boolean
}

const isUniqueViolation = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'

function sameContent(row: TaskDefinitionRow, content: TaskDefinitionContent): boolean {
  return (
    row.title === content.title &&
    row.owningRole === content.owningRole &&
    row.description === content.description &&
    row.priority === content.priority &&
    row.dueInDays === content.dueInDays &&
    // Canonical: the same predicate with its keys in another order is no change.
    canonicalJson(row.appliesWhen) === canonicalJson(content.appliesWhen) &&
    canonicalJson(row.satisfiedWhen) === canonicalJson(content.satisfiedWhen)
  )
}

/** A predicate for a nullable Json column: SQL NULL, not JSON null, when absent. */
export const jsonOrDbNull = (p: TaskPredicate | null) =>
  p === null ? Prisma.DbNull : (p as unknown as Prisma.InputJsonValue)

export function createTaskDefinitionRepository(db: PrismaClient, tenantId: string) {
  async function latest(key: string): Promise<TaskDefinitionRow | null> {
    return db.taskDefinition.findFirst({ where: { tenantId, key }, orderBy: { version: 'desc' } })
  }

  return {
    latest,

    /** The version new tasks are created from: the latest, unless the key is retired. */
    async latestLive(key: string): Promise<TaskDefinitionRow | null> {
      const row = await latest(key)
      return row && row.retiredAt === null ? row : null
    },

    async getVersion(key: string, version: number): Promise<TaskDefinitionRow | null> {
      return db.taskDefinition.findFirst({ where: { tenantId, key, version } })
    },

    /** Every version of one key, newest first. */
    async versions(key: string): Promise<TaskDefinitionRow[]> {
      return db.taskDefinition.findMany({ where: { tenantId, key }, orderBy: { version: 'desc' } })
    },

    /** The latest version of every key, by key. Retired keys only when asked. */
    async listLatest(opts: { includeRetired?: boolean } = {}): Promise<TaskDefinitionRow[]> {
      const rows = await db.taskDefinition.findMany({
        where: { tenantId },
        distinct: ['key'],
        orderBy: [{ key: 'asc' }, { version: 'desc' }],
      })
      return opts.includeRetired ? rows : rows.filter((r) => r.retiredAt === null)
    },

    /**
     * Write a new version when the content differs from the latest live one.
     * Two concurrent puts race the (tenant, key, version) unique key; the loser
     * re-reads and tries once more on top of the winner.
     */
    async put(
      key: string,
      content: TaskDefinitionContent,
      createdByUserId: string | null,
    ): Promise<PutDefinitionResult> {
      for (let attempt = 0; attempt < 2; attempt++) {
        const current = await latest(key)
        if (current && current.retiredAt === null && sameContent(current, content)) {
          return { definition: current, created: false }
        }
        try {
          const definition = await db.taskDefinition.create({
            data: {
              tenantId,
              key,
              version: (current?.version ?? 0) + 1,
              title: content.title,
              owningRole: content.owningRole,
              description: content.description,
              priority: content.priority,
              dueInDays: content.dueInDays,
              appliesWhen: jsonOrDbNull(content.appliesWhen),
              satisfiedWhen: jsonOrDbNull(content.satisfiedWhen),
              createdByUserId,
            },
          })
          return { definition, created: true }
        } catch (err) {
          if (attempt === 0 && isUniqueViolation(err)) continue
          throw err
        }
      }
      throw new Error('unreachable')
    },

    /** Retire every version of `key`. Returns how many versions it retired (0 = already retired or unknown). */
    async retire(key: string): Promise<number> {
      const { count } = await db.taskDefinition.updateMany({
        where: { tenantId, key, retiredAt: null },
        data: { retiredAt: new Date() },
      })
      return count
    },
  }
}
