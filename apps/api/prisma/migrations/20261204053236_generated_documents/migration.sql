-- CreateTable
CREATE TABLE "generated_documents" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "subject_ref" TEXT,
    "request_key" TEXT,
    "template_source" TEXT NOT NULL,
    "template_sha256" TEXT NOT NULL,
    "typst_version" TEXT NOT NULL,
    "renderer_package_version" TEXT NOT NULL,
    "data_sha256" TEXT NOT NULL,
    "pdf_sha256" TEXT NOT NULL,
    "page_count" INTEGER NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "fields" JSONB NOT NULL,
    "s3_key" TEXT NOT NULL,
    "s3_version_id" TEXT NOT NULL,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "generated_documents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "generated_documents_tenant_id_subject_ref_idx" ON "generated_documents"("tenant_id", "subject_ref");

-- CreateIndex
CREATE INDEX "generated_documents_tenant_id_kind_created_at_idx" ON "generated_documents"("tenant_id", "kind", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "generated_documents_tenant_id_request_key_key" ON "generated_documents"("tenant_id", "request_key");

-- AddForeignKey
ALTER TABLE "generated_documents" ADD CONSTRAINT "generated_documents_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
