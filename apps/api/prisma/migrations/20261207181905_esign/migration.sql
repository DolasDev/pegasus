-- AlterTable
ALTER TABLE "generated_documents" ADD COLUMN     "load_date" DATE;

-- CreateTable
CREATE TABLE "esign_consents" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "link_id" TEXT NOT NULL,
    "disclosure_version" TEXT NOT NULL,
    "text_sha256" TEXT NOT NULL,
    "contact_name" TEXT NOT NULL,
    "contact_email" TEXT NOT NULL,
    "contact_phone" TEXT,
    "viewed_document_id" TEXT NOT NULL,
    "ip" TEXT,
    "user_agent" TEXT,
    "accepted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "esign_consents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "signing_records" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "task_id" TEXT NOT NULL,
    "generated_document_id" TEXT NOT NULL,
    "consent_id" TEXT NOT NULL,
    "link_id" TEXT NOT NULL,
    "order_ref" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'signing',
    "signer_name" TEXT NOT NULL,
    "verified_channel" TEXT NOT NULL,
    "verified_to" TEXT NOT NULL,
    "adoption_method" TEXT NOT NULL,
    "adopted_name" TEXT,
    "strokes_sha256" TEXT,
    "values" JSONB NOT NULL,
    "signers" TEXT[],
    "audit_trail" JSONB NOT NULL,
    "original_sha256" TEXT NOT NULL,
    "signed_sha256" TEXT,
    "s3_key" TEXT,
    "s3_version_id" TEXT,
    "page_count" INTEGER,
    "size_bytes" INTEGER,
    "retain_until" TIMESTAMPTZ(6),
    "claimed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "signed_at" TIMESTAMPTZ(6),

    CONSTRAINT "signing_records_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "esign_consents_tenant_id_link_id_idx" ON "esign_consents"("tenant_id", "link_id");

-- CreateIndex
CREATE UNIQUE INDEX "signing_records_task_id_key" ON "signing_records"("task_id");

-- CreateIndex
CREATE INDEX "signing_records_tenant_id_order_ref_idx" ON "signing_records"("tenant_id", "order_ref");

-- CreateIndex
CREATE INDEX "signing_records_generated_document_id_idx" ON "signing_records"("generated_document_id");

-- AddForeignKey
ALTER TABLE "esign_consents" ADD CONSTRAINT "esign_consents_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "signing_records" ADD CONSTRAINT "signing_records_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "signing_records" ADD CONSTRAINT "signing_records_generated_document_id_fkey" FOREIGN KEY ("generated_document_id") REFERENCES "generated_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "signing_records" ADD CONSTRAINT "signing_records_consent_id_fkey" FOREIGN KEY ("consent_id") REFERENCES "esign_consents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
