-- AlterTable
ALTER TABLE "work_items" ADD COLUMN     "needs_order_facts" BOOLEAN NOT NULL DEFAULT false;

-- Backfill: open tasks scheduled for evaluation whose predicates name an
-- order.* fact (3c-2 rows created before this column). A miss only affects
-- which sweeper window the row waits in, never how it is evaluated.
UPDATE "work_items"
SET "needs_order_facts" = true
WHERE "next_eval_at" IS NOT NULL
  AND ("applies_when"::text LIKE '%"order.%' OR "satisfied_when"::text LIKE '%"order.%');

-- CreateIndex
CREATE INDEX "work_items_needs_order_facts_next_eval_at_idx" ON "work_items"("needs_order_facts", "next_eval_at");
