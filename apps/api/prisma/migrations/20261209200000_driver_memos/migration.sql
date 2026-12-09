-- CreateEnum
CREATE TYPE "DriverMemoStatus" AS ENUM ('pending', 'sent', 'failed');

-- CreateTable
CREATE TABLE "driver_memos" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "order_num" INTEGER NOT NULL,
    "tenant_user_id" TEXT NOT NULL,
    "longhaul_driver_id" INTEGER,
    "driver_name" VARCHAR(100),
    "client_key" VARCHAR(64) NOT NULL,
    "recipient_role" VARCHAR(16) NOT NULL,
    "person_code" INTEGER NOT NULL,
    "person_name" VARCHAR(100),
    "memo_type" INTEGER NOT NULL,
    "memo_type_label" VARCHAR(100),
    "subject" VARCHAR(150) NOT NULL,
    "text" VARCHAR(1000) NOT NULL,
    "status" "DriverMemoStatus" NOT NULL DEFAULT 'pending',
    "legacy_memo_id" INTEGER,
    "error_code" VARCHAR(64),
    "sent_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "driver_memos_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "driver_memos_tenant_id_order_num_created_at_idx" ON "driver_memos"("tenant_id", "order_num", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "driver_memos_tenant_id_client_key_key" ON "driver_memos"("tenant_id", "client_key");

-- AddForeignKey
ALTER TABLE "driver_memos" ADD CONSTRAINT "driver_memos_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
