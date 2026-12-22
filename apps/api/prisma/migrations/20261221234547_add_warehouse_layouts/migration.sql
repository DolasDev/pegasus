-- CreateEnum
CREATE TYPE "WarehouseLayoutStatus" AS ENUM ('PUBLISHED', 'SUPERSEDED');

-- CreateTable
CREATE TABLE "warehouse_layouts" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "layout_key" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "WarehouseLayoutStatus" NOT NULL DEFAULT 'PUBLISHED',
    "title" TEXT NOT NULL,
    "definition" JSONB NOT NULL,
    "bindings" JSONB NOT NULL,
    "report" JSONB NOT NULL,
    "published_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "warehouse_layouts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "warehouse_layouts_tenant_id_layout_key_status_idx" ON "warehouse_layouts"("tenant_id", "layout_key", "status");

-- CreateIndex
CREATE UNIQUE INDEX "warehouse_layouts_tenant_id_layout_key_version_key" ON "warehouse_layouts"("tenant_id", "layout_key", "version");

-- AddForeignKey
ALTER TABLE "warehouse_layouts" ADD CONSTRAINT "warehouse_layouts_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
