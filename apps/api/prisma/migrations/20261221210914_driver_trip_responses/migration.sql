-- CreateEnum
CREATE TYPE "TripResponseKind" AS ENUM ('accept', 'decline');

-- CreateEnum
CREATE TYPE "TripResponseStatus" AS ENUM ('pending', 'approved', 'rejected', 'superseded');

-- CreateTable
CREATE TABLE "trip_responses" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "trip_id" INTEGER NOT NULL,
    "driver_id" INTEGER NOT NULL,
    "driver_user_id" TEXT NOT NULL,
    "kind" "TripResponseKind" NOT NULL,
    "status" "TripResponseStatus" NOT NULL DEFAULT 'pending',
    "reason" VARCHAR(500),
    "planner_code" INTEGER NOT NULL,
    "planner_user_id" TEXT NOT NULL,
    "client_key" VARCHAR(64) NOT NULL,
    "decided_at" TIMESTAMPTZ(6),
    "decided_by_user_id" TEXT,
    "decision_note" VARCHAR(500),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "trip_responses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "trip_responses_tenant_id_trip_id_created_at_idx" ON "trip_responses"("tenant_id", "trip_id", "created_at");

-- CreateIndex
CREATE INDEX "trip_responses_tenant_id_planner_user_id_status_idx" ON "trip_responses"("tenant_id", "planner_user_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "trip_responses_tenant_id_client_key_key" ON "trip_responses"("tenant_id", "client_key");

-- AddForeignKey
ALTER TABLE "trip_responses" ADD CONSTRAINT "trip_responses_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- At most one response waiting for the planner per trip (Prisma can't express
-- a partial unique index). A second tap races into P2002 and is answered
-- RESPONSE_PENDING.
CREATE UNIQUE INDEX "trip_responses_one_pending_per_trip" ON "trip_responses"("tenant_id", "trip_id") WHERE "status" = 'pending';
