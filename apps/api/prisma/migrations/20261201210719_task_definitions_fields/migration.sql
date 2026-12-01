-- AlterTable
ALTER TABLE "task_definitions" ADD COLUMN     "created_by_user_id" TEXT,
ADD COLUMN     "description" VARCHAR(1000),
ADD COLUMN     "due_in_days" INTEGER,
ADD COLUMN     "priority" VARCHAR(10) NOT NULL DEFAULT 'normal',
ADD COLUMN     "retired_at" TIMESTAMPTZ(6);
