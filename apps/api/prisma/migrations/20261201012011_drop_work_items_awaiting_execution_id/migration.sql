-- expand-contract: contract approved
--
-- Contract step for work_items.awaiting_execution_id (task queue 3a). Nothing
-- ever wrote it; the TaskAwait table replaced it in 3b (#993). Step 1 (#1003,
-- 6fd80ca3) removed it from the Prisma schema, and that release is live on
-- staging and prod (Deploy run 46550525491), so no deployed code, and no
-- rollback target, selects this column any more.

-- AlterTable
ALTER TABLE "work_items" DROP COLUMN "awaiting_execution_id";
