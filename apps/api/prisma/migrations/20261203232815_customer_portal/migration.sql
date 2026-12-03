-- CreateTable
CREATE TABLE "portal_links" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "order_ref" TEXT NOT NULL,
    "contact_name" TEXT NOT NULL,
    "contact_email" TEXT NOT NULL,
    "contact_phone" TEXT,
    "channel" TEXT NOT NULL DEFAULT 'email',
    "token_prefix" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "token_ciphertext" TEXT NOT NULL,
    "failed_attempts" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "burned_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "portal_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "portal_otps" (
    "id" TEXT NOT NULL,
    "link_id" TEXT NOT NULL,
    "destination" TEXT NOT NULL,
    "code_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "consumed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "portal_otps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "portal_sessions" (
    "id" TEXT NOT NULL,
    "link_id" TEXT NOT NULL,
    "token_prefix" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "portal_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "portal_audit" (
    "id" TEXT NOT NULL,
    "link_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "ip" TEXT,
    "user_agent" TEXT,
    "detail" JSONB,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "portal_audit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "portal_tasks" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "link_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "title" TEXT NOT NULL,
    "due_at" TIMESTAMPTZ(6),
    "payload_ref" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(6),

    CONSTRAINT "portal_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "portal_links_token_prefix_idx" ON "portal_links"("token_prefix");

-- CreateIndex
CREATE UNIQUE INDEX "portal_links_tenant_id_order_ref_key" ON "portal_links"("tenant_id", "order_ref");

-- CreateIndex
CREATE INDEX "portal_otps_link_id_created_at_idx" ON "portal_otps"("link_id", "created_at");

-- CreateIndex
CREATE INDEX "portal_otps_destination_created_at_idx" ON "portal_otps"("destination", "created_at");

-- CreateIndex
CREATE INDEX "portal_sessions_token_prefix_idx" ON "portal_sessions"("token_prefix");

-- CreateIndex
CREATE INDEX "portal_sessions_link_id_idx" ON "portal_sessions"("link_id");

-- CreateIndex
CREATE INDEX "portal_audit_link_id_at_idx" ON "portal_audit"("link_id", "at");

-- CreateIndex
CREATE INDEX "portal_tasks_link_id_status_idx" ON "portal_tasks"("link_id", "status");

-- CreateIndex
CREATE INDEX "portal_tasks_tenant_id_status_idx" ON "portal_tasks"("tenant_id", "status");

-- AddForeignKey
ALTER TABLE "portal_links" ADD CONSTRAINT "portal_links_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "portal_otps" ADD CONSTRAINT "portal_otps_link_id_fkey" FOREIGN KEY ("link_id") REFERENCES "portal_links"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "portal_sessions" ADD CONSTRAINT "portal_sessions_link_id_fkey" FOREIGN KEY ("link_id") REFERENCES "portal_links"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "portal_audit" ADD CONSTRAINT "portal_audit_link_id_fkey" FOREIGN KEY ("link_id") REFERENCES "portal_links"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "portal_tasks" ADD CONSTRAINT "portal_tasks_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "portal_tasks" ADD CONSTRAINT "portal_tasks_link_id_fkey" FOREIGN KEY ("link_id") REFERENCES "portal_links"("id") ON DELETE CASCADE ON UPDATE CASCADE;
