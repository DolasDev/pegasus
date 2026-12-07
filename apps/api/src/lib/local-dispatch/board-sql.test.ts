// The Local Dispatch board's legacy SQL. Run against prod NW/QMM/RVS (read-only)
// on 2026-12-07 before these were pinned — see the plan's step 0.

import { describe, it, expect } from 'vitest'
import {
  CREW_POOL_DAYS,
  JOB_ROW_CAP,
  UNSAVED_ROW_CAP,
  boardParams,
  buildBoardSql,
  buildUnsavedSql,
  unsavedParams,
} from './board-sql'

const statements = (sql: string) => sql.split(';\n')

describe('buildBoardSql', () => {
  const sql = buildBoardSql()

  it('is three read-only statements: jobs, crew pool, vehicles', () => {
    const parts = statements(sql)
    expect(parts).toHaveLength(3)
    expect(parts[0]).toMatch(/^SELECT TOP \(\d+\) .* FROM LocalDispatchJobs j/)
    expect(parts[1]).toMatch(/^WITH worked AS/)
    expect(parts[2]).toMatch(/^SELECT v\.id/)
    expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|MERGE|EXEC)\b/i)
  })

  it('reads one service day, optionally one office, capped one over the limit', () => {
    const jobs = statements(sql)[0]!
    expect(jobs).toContain(`TOP (${JOB_ROW_CAP + 1})`)
    expect(jobs).toContain('j.service_date = @date')
    expect(jobs).toContain('(@branchId IS NULL OR LTRIM(RTRIM(j.service_branch_id)) = @branchId)')
  })

  it('reads every slot: two drivers with equipment, ten helpers, five vendors, and the needs', () => {
    const jobs = statements(sql)[0]!
    for (const col of [
      'j.driver_id2',
      'j.driver_desc2',
      'j.truck_code2',
      'j.trailer_desc2',
      'j.helper_id10',
      'j.helper_desc10',
      'j.EquipmentVendor5',
      'j.EquipmentVendordesc5',
      'j.trucks_req',
      'j.trailers_req',
      'j.drivers_req',
      'j.helpers_req',
      'j.date_modified',
    ]) {
      expect(jobs).toContain(col)
    }
    // Never the dead conversion copies (GOTCHAS).
    expect(sql).not.toMatch(/LocalDispatchJob(Master|Drivers|Helpers|sDetail)\b/)
  })

  it('builds the pool from who worked recently, not from crew_class or is_local_drv', () => {
    const crew = statements(sql)[1]!
    expect(crew).toContain(`DATEADD(day, -${CREW_POOL_DAYS}, CAST(@date AS date))`)
    expect(crew).toContain('j.helper_id10')
    expect(crew).toContain("c.active = 'Y'")
    expect(crew).not.toMatch(/WHERE[^;]*crew_class\s*=/)
    expect(crew).not.toMatch(/is_local_drv\s*=/)
  })

  it('keeps a blank-branch person or vehicle visible under every office', () => {
    const [, crew, vehicles] = statements(sql)
    expect(crew).toContain("ISNULL(LTRIM(RTRIM(c.branch_id)), '') = ''")
    expect(vehicles).toContain("ISNULL(LTRIM(RTRIM(v.branch_id)), '') = ''")
  })

  it('leaves autos (class 3) out of the vehicle pool', () => {
    expect(statements(sql)[2]).toContain("ISNULL(LTRIM(RTRIM(v.vehicle_class)), '') <> '3'")
  })

  it('binds the date and the office, NULL for every office', () => {
    expect(boardParams('2026-12-07', null)).toEqual([
      { name: 'date', value: '2026-12-07' },
      { name: 'branchId', value: null },
    ])
  })
})

describe('buildUnsavedSql', () => {
  const sql = buildUnsavedSql()

  it("resolves the office's agency and reports whether the proc exists", () => {
    expect(sql).toContain('FROM branches b WHERE LTRIM(RTRIM(b.branch_id)) = @branchId')
    expect(sql).toContain("OBJECT_ID('sp_GetLocalDispatchJobsDateRange')")
    expect(sql).toContain('SELECT @agency AS agency_code, @proc AS proc_present')
  })

  it('runs the proc into a table variable only, and only when it can', () => {
    expect(sql).toContain("IF @agency IS NOT NULL AND @agency <> '' AND @proc = 1")
    expect(sql).toContain('DECLARE @ids TABLE (Id int)')
    expect(sql).toContain('INSERT @ids EXEC sp_GetLocalDispatchJobsDateRange @day, @day, @agency')
    // The only INSERT is into the table variable; nothing else writes.
    expect(sql.match(/\bINSERT\b/g)).toHaveLength(1)
    expect(sql).not.toMatch(/\b(UPDATE|DELETE|MERGE)\b/)
  })

  it('returns only orders with no saved job on the day, capped one over the limit', () => {
    expect(sql).toContain(`TOP (${UNSAVED_ROW_CAP + 1})`)
    expect(sql).toContain(
      'NOT EXISTS (SELECT 1 FROM LocalDispatchJobs j WHERE j.order_num = s.order_num AND j.service_date = @day)',
    )
    for (const col of ['s.pack_date', 's.load_date', 's.del_date', 's.carton_plan', 's.est_men']) {
      expect(sql).toContain(col)
    }
  })

  it('binds the date and the office', () => {
    expect(unsavedParams('2026-12-07', '03')).toEqual([
      { name: 'date', value: '2026-12-07' },
      { name: 'branchId', value: '03' },
    ])
  })
})
