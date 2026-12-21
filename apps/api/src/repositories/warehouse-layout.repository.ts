// ---------------------------------------------------------------------------
// WarehouseLayout repository (plans/in-progress/warehouse-map.md)
//
// Published, versioned warehouse maps. Append-only like FeedbackForm: each publish or rollback
// inserts a new immutable (tenantId, layoutKey, version) row and supersedes the prior PUBLISHED
// one. Tenant-scoped (TENANT_SCOPED_MODELS), so reads take an already-scoped client.
//
// Unlike FeedbackForm, a publish is serialized per (tenant, key) by a transaction-scoped advisory
// lock, for two reasons: concurrent publishes would otherwise compute the same next version and
// one would fail on the unique index, and "a key keeps the company of its first version" is a
// read-then-write that must not race.
// ---------------------------------------------------------------------------

import type { PrismaClient, Prisma } from '@prisma/client'

export type WarehouseLayoutStatus = 'PUBLISHED' | 'SUPERSEDED'

export type WarehouseLayoutRow = {
  id: string
  tenantId: string
  layoutKey: string
  companyId: string
  version: number
  status: WarehouseLayoutStatus
  title: string
  definition: Prisma.JsonValue
  bindings: Prisma.JsonValue
  report: Prisma.JsonValue
  publishedBy: string
  createdAt: Date
}

const SELECT = {
  id: true,
  tenantId: true,
  layoutKey: true,
  companyId: true,
  version: true,
  status: true,
  title: true,
  definition: true,
  bindings: true,
  report: true,
  publishedBy: true,
  createdAt: true,
} as const

export interface PublishLayoutInput {
  tenantId: string
  layoutKey: string
  companyId: string
  title: string
  definition: Prisma.InputJsonValue
  bindings: Prisma.InputJsonValue
  report: Prisma.InputJsonValue
  publishedBy: string
}

export type PublishLayoutResult =
  | { ok: true; row: WarehouseLayoutRow }
  /** The key already belongs to `companyId`. */
  | { ok: false; code: 'COMPANY_MISMATCH'; companyId: string }

export interface RollbackLayoutInput {
  tenantId: string
  layoutKey: string
  version: number
  publishedBy: string
}

export function createWarehouseLayoutRepository(db: PrismaClient) {
  async function publish(input: PublishLayoutInput): Promise<PublishLayoutResult> {
    return db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`warehouse-layout:${input.tenantId}:${input.layoutKey}`}, 0))`

      const first = await tx.warehouseLayout.findFirst({
        where: { tenantId: input.tenantId, layoutKey: input.layoutKey },
        orderBy: { version: 'asc' },
        select: { companyId: true },
      })
      if (first && first.companyId !== input.companyId) {
        return { ok: false, code: 'COMPANY_MISMATCH', companyId: first.companyId } as const
      }

      const max = await tx.warehouseLayout.aggregate({
        where: { tenantId: input.tenantId, layoutKey: input.layoutKey },
        _max: { version: true },
      })
      await tx.warehouseLayout.updateMany({
        where: { tenantId: input.tenantId, layoutKey: input.layoutKey, status: 'PUBLISHED' },
        data: { status: 'SUPERSEDED' },
      })
      const row = await tx.warehouseLayout.create({
        data: { ...input, version: (max._max.version ?? 0) + 1, status: 'PUBLISHED' },
        select: SELECT,
      })
      return { ok: true, row } as const
    })
  }

  return {
    publish,

    /**
     * Publish a copy of an older version (title, definition, bindings and report unchanged) as
     * the new live version. Null when that version doesn't exist. Needs no site call: the saved
     * bindings come along.
     */
    async rollback(input: RollbackLayoutInput): Promise<PublishLayoutResult | null> {
      const source = await db.warehouseLayout.findFirst({
        where: { layoutKey: input.layoutKey, version: input.version },
        select: SELECT,
      })
      if (!source) return null
      return publish({
        tenantId: input.tenantId,
        layoutKey: input.layoutKey,
        companyId: source.companyId,
        title: source.title,
        definition: source.definition as Prisma.InputJsonValue,
        bindings: source.bindings as Prisma.InputJsonValue,
        report: source.report as Prisma.InputJsonValue,
        publishedBy: input.publishedBy,
      })
    },

    /** The live version of a key, or null. */
    async findActive(layoutKey: string): Promise<WarehouseLayoutRow | null> {
      return db.warehouseLayout.findFirst({
        where: { layoutKey, status: 'PUBLISHED' },
        orderBy: { version: 'desc' },
        select: SELECT,
      })
    },

    /** The live version of every key the tenant has, by key. */
    async listActive(): Promise<WarehouseLayoutRow[]> {
      return db.warehouseLayout.findMany({
        where: { status: 'PUBLISHED' },
        orderBy: { layoutKey: 'asc' },
        select: SELECT,
      })
    },

    /** A key's history, newest first. */
    async listVersions(layoutKey: string): Promise<WarehouseLayoutRow[]> {
      return db.warehouseLayout.findMany({
        where: { layoutKey },
        orderBy: { version: 'desc' },
        select: SELECT,
      })
    },

    async findVersion(layoutKey: string, version: number): Promise<WarehouseLayoutRow | null> {
      return db.warehouseLayout.findFirst({ where: { layoutKey, version }, select: SELECT })
    },
  }
}

export type WarehouseLayoutRepository = ReturnType<typeof createWarehouseLayoutRepository>
