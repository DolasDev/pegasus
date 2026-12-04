-- AlterTable
ALTER TABLE "task_definitions" ADD COLUMN     "applies_when" JSONB,
ADD COLUMN     "satisfied_when" JSONB;

-- AlterTable
ALTER TABLE "work_items" ADD COLUMN     "applies_when" JSONB,
ADD COLUMN     "next_eval_at" TIMESTAMPTZ(6),
ADD COLUMN     "satisfied_when" JSONB;

-- CreateIndex
CREATE INDEX "work_items_next_eval_at_idx" ON "work_items"("next_eval_at");
