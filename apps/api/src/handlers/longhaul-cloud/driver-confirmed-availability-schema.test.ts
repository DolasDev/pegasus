import { describe, it, expect } from 'vitest'
import { ENSURE_CONFIRMED_TABLE_SQL } from './driver-confirmed-availability-schema'

// The driver's own ready-date report lives in three columns the mobile app
// writes. Both branches matter: CREATE for a tenant that has never written an
// override, the COL_LENGTH ALTER for a table that predates the columns.
describe('ENSURE_CONFIRMED_TABLE_SQL', () => {
  const columns: Array<[string, string]> = [
    ['driver_reported_date', 'varchar(50)'],
    ['driver_reported_location', 'varchar(255)'],
    ['driver_reported_at', 'datetime'],
  ]

  it.each(columns)('creates %s on a fresh table', (col, type) => {
    const create = ENSURE_CONFIRMED_TABLE_SQL.split('ELSE')[0]!
    expect(create).toContain(`${col} ${type} NULL`)
  })

  // A plain substring check on whitespace-collapsed SQL (the ALTER lines are
  // column-aligned with padding). No RegExp is built from the column type, so
  // nothing in it needs escaping.
  it.each(columns)('adds %s to an existing table only when missing', (col, type) => {
    const flat = ENSURE_CONFIRMED_TABLE_SQL.replace(/\s+/g, ' ')
    expect(flat).toContain(
      `IF COL_LENGTH('DriverConfirmedAvailability','${col}') IS NULL ALTER TABLE DriverConfirmedAvailability ADD ${col} ${type} NULL;`,
    )
  })
})
