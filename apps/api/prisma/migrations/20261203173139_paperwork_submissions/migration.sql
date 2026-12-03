-- CreateEnum
CREATE TYPE "PaperworkSubmissionStatus" AS ENUM ('pending', 'submitted', 'received');

-- CreateTable
CREATE TABLE "paperwork_submissions" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "order_num" INTEGER NOT NULL,
    "tenant_user_id" TEXT NOT NULL,
    "longhaul_driver_id" INTEGER,
    "client_key" VARCHAR(64) NOT NULL,
    "method" VARCHAR(16) NOT NULL,
    "note" VARCHAR(500),
    "status" "PaperworkSubmissionStatus" NOT NULL DEFAULT 'pending',
    "legacy_task_id" VARCHAR(64),
    "assignee_code" INTEGER,
    "assignee_kind" VARCHAR(16),
    "assignee_name" VARCHAR(100),
    "submitted_at" TIMESTAMPTZ(6),
    "received_at" TIMESTAMPTZ(6),
    "received_by_code" INTEGER,
    "received_by_name" VARCHAR(100),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "paperwork_submissions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "paperwork_submissions_tenant_id_order_num_created_at_idx" ON "paperwork_submissions"("tenant_id", "order_num", "created_at");

-- CreateIndex
CREATE INDEX "paperwork_submissions_tenant_id_legacy_task_id_idx" ON "paperwork_submissions"("tenant_id", "legacy_task_id");

-- CreateIndex
CREATE UNIQUE INDEX "paperwork_submissions_tenant_id_client_key_key" ON "paperwork_submissions"("tenant_id", "client_key");

-- AddForeignKey
ALTER TABLE "paperwork_submissions" ADD CONSTRAINT "paperwork_submissions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
