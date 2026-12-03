-- CreateTable
CREATE TABLE "tenant_payment_accounts" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "stripe_account_id" VARCHAR(255) NOT NULL,
    "livemode" BOOLEAN NOT NULL DEFAULT false,
    "charges_enabled" BOOLEAN NOT NULL DEFAULT false,
    "payouts_enabled" BOOLEAN NOT NULL DEFAULT false,
    "details_submitted" BOOLEAN NOT NULL DEFAULT false,
    "requirements_due" JSONB NOT NULL DEFAULT '[]',
    "disabled_reason" VARCHAR(255),
    "fee_bps" INTEGER NOT NULL DEFAULT 0,
    "fee_flat_cents" INTEGER NOT NULL DEFAULT 0,
    "stripe_synced_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_payment_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform"."stripe_events" (
    "id" VARCHAR(255) NOT NULL,
    "type" VARCHAR(100) NOT NULL,
    "account" VARCHAR(255),
    "livemode" BOOLEAN NOT NULL,
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ(6),
    "error" VARCHAR(1000),
    "attempts" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "stripe_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tenant_payment_accounts_tenant_id_key" ON "tenant_payment_accounts"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_payment_accounts_stripe_account_id_key" ON "tenant_payment_accounts"("stripe_account_id");

-- CreateIndex
CREATE INDEX "stripe_events_account_idx" ON "platform"."stripe_events"("account");

-- AddForeignKey
ALTER TABLE "tenant_payment_accounts" ADD CONSTRAINT "tenant_payment_accounts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
