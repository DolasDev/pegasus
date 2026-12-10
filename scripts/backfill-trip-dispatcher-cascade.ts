#!/usr/bin/env tsx
// ---------------------------------------------------------------------------
// One-off repair: write each open trip's dispatcher onto the legacy `sales` row
// of orders the trip save never stamped.
//
// Until planDispatcherCascade (lib/longhaul-trip-save.ts), a trip save stamped
// `sales.operations_id` / `operations_name` only when the dispatcher CHANGED on
// an existing trip, and only for orders already on it. A trip created with its
// dispatcher, or an order added later, kept whatever `sales` held (usually the
// origin-zone default). The legacy DB trigger that once covered this
// (TriggerTripMasterUpdate) is disabled on NW. See
// plans/completed/trip-dispatcher-cascade.md.
//
// A mismatch is NOT always a bug: dispatchers hand a loaded order to someone
// else (another dispatcher, CPD 9000) by editing operations_id in MoveManager,
// which TriggerSalesUpdate logs to dispatch_log as 'OP ID'. So this only touches
// an order when NOBODY has changed its operations_id since it joined the trip
// (its first activity on the trip), which is exactly the never-stamped case. Requires dispatch_log; refuses
// without it.
//
// Scope: trips not yet Finalized (TripStatus_id 1-4). Side effects per row come
// from TriggerSalesUpdate: open OPS tasks move to the new dispatcher, one
// dispatch_log 'OP ID' row, and (for status 'A' orders with doc6/doc7 set) an
// "assigned as operations coordinator" memo. The preview counts those memos.
//
// Usage (needs `aws sso login --sso-session dolas` first). The Postgres URL is
// read from DATABASE_URL, resolved by asm-exec so it never passes through a
// terminal or an agent:
//
//   AWS_PROFILE=dolas-pegasus-prod AWS_REGION=us-east-1 asm-exec -- env \
//     'DATABASE_URL={{resolve:secretsmanager:pegasus/prod/database-url}}' \
//     npx tsx scripts/backfill-trip-dispatcher-cascade.ts <tenant-id> [--env prod|staging] [--exclude 1,2] [--apply]
//
//   (default)  dry run: prints every order that would change, and to what
//   --exclude  comma-separated order numbers to leave alone
//   --apply    performs the UPDATE after printing the same preview
// ---------------------------------------------------------------------------

import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PROFILES = { prod: 'dolas-pegasus-prod', staging: 'dolas-pegasus-staging' } as const
type EnvName = keyof typeof PROFILES

/** Strip anything credential-shaped (execFileSync errors echo argv, which carries the payload). */
function redact(text: string): string {
  return text
    .replace(/Password=[^;"\\]*/gi, 'Password=***')
    .replace(/"connectionString"\s*:\s*"[^"]*"/g, '"connectionString":"***"')
    .replace(/postgres(ql)?:\/\/[^\s"']*/gi, 'postgres://***')
}

function sh(cmd: string, args: string[]): string {
  try {
    return execFileSync(cmd, args, {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  } catch (err) {
    const stderr = redact(String((err as { stderr?: string }).stderr ?? ''))
    const status = (err as { status?: number }).status ?? '?'
    // The caught error is deliberately NOT attached as `cause`: its message and
    // stack embed the argv, which carries credentials.
    // eslint-disable-next-line preserve-caught-error -- `cause` would carry the password
    throw new Error(`${cmd} failed (${status}): ${stderr}`)
  }
}

function resolveExecutor(profile: string): string {
  const out = sh('aws', [
    'lambda',
    'list-functions',
    '--profile',
    profile,
    '--region',
    'us-east-1',
    '--query',
    "Functions[?contains(FunctionName,'MssqlExecutor')].FunctionName",
    '--output',
    'text',
  ])
  const name = out.split(/\s+/).filter(Boolean)[0]
  if (!name) throw new Error(`No MssqlExecutor function found in ${profile}`)
  return name
}

type Row = Record<string, unknown>

function query(profile: string, executor: string, connectionString: string, sql: string): Row[] {
  const payload = JSON.stringify({ connectionString, sql, timeoutMs: 14_000 })
  const dir = mkdtempSync(join(tmpdir(), 'pegasus-backfill-'))
  const outfile = join(dir, 'response.json')
  try {
    sh('aws', [
      'lambda',
      'invoke',
      '--profile',
      profile,
      '--region',
      'us-east-1',
      '--function-name',
      executor,
      '--cli-binary-format',
      'raw-in-base64-out',
      '--payload',
      payload,
      outfile,
    ])
    const res = JSON.parse(readFileSync(outfile, 'utf8')) as
      { ok: true; recordset: Row[] } | { ok: false; code: string; error: string }
    if (!res.ok) throw new Error(`${res.code}: ${redact(res.error)}`)
    return res.recordset
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// The targets. Both the preview and the UPDATE use this, so --apply re-checks
// every guard at write time: an order someone reassigned between the preview
// and the apply drops out instead of being overwritten.
//   - trip not Finalized, has a dispatcher that is a known salesman;
//   - the order's operations_id differs from it;
//   - no 'OP ID' change logged for the order since it joined the trip (a
//     minute of slack for clock skew between the two stamps).
// `name` matches what the trip save writes: "First Last".
const targetsCte = (exclude: number[]) => `
WITH on_trip AS (
  SELECT a.TripMaster_id AS trip_id, a.order_num, MIN(a.created_at) AS joined_at
  FROM LongDistanceDispatchActivity a
  WHERE a.order_num IS NOT NULL
  GROUP BY a.TripMaster_id, a.order_num
),
targets AS (
  SELECT t.id AS trip_id, t.TripStatus_id AS trip_status, t.created_date AS trip_created,
         o.joined_at, t.dispatcher_id AS new_id,
         LTRIM(RTRIM(ISNULL(sm.first_name, '') + ' ' + ISNULL(sm.last_name, ''))) AS new_name,
         s.order_num, s.operations_id AS old_id, s.operations_name AS old_name,
         CASE WHEN s.shipment_status = 'A' AND s.import_export IN ('H', 'HA', 'M', 'I', 'L')
                   AND s.doc6 IS NOT NULL AND s.doc7 IS NOT NULL THEN 1 ELSE 0 END AS makes_memo
  FROM TripMaster t
  JOIN on_trip o ON o.trip_id = t.id
  JOIN sales s ON s.order_num = o.order_num
  JOIN v_longhaul_salesman sm ON sm.code = t.dispatcher_id
  WHERE t.TripStatus_id IN (1, 2, 3, 4)
    AND t.dispatcher_id IS NOT NULL
    AND ISNULL(s.operations_id, -1) <> t.dispatcher_id
    ${exclude.length ? `AND s.order_num NOT IN (${exclude.join(', ')})` : ''}
    AND NOT EXISTS (
      SELECT 1 FROM dispatch_log d
      WHERE d.ord_num = s.order_num AND d.description = 'OP ID'
        AND d.update_time >= DATEADD(minute, -1, o.joined_at))
)`

const previewSql = (exclude: number[]) => `${targetsCte(exclude)}
SELECT trip_id, trip_status, trip_created, joined_at, order_num, old_id, old_name, new_id, new_name, makes_memo
FROM targets ORDER BY trip_created, trip_id, order_num`

// An order on two open trips would be ambiguous; refuse rather than pick one.
const ambiguousSql = (exclude: number[]) => `${targetsCte(exclude)}
SELECT order_num FROM targets GROUP BY order_num HAVING COUNT(DISTINCT trip_id) > 1`

const applySql = (exclude: number[]) => `${targetsCte(exclude)}
UPDATE s SET operations_id = tg.new_id, operations_name = tg.new_name
FROM sales s JOIN targets tg ON tg.order_num = s.order_num`

const HAS_DISPATCH_LOG_SQL = `SELECT COUNT(*) AS n FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_NAME = 'dispatch_log'`

function main(): void {
  const args = process.argv.slice(2)
  const tenantId = args.find((a, i) => !a.startsWith('-') && args[i - 1] !== '--env')
  const envName = (args.includes('--env') ? args[args.indexOf('--env') + 1] : 'prod') as EnvName
  const apply = args.includes('--apply')
  const excludeArg = args.includes('--exclude') ? (args[args.indexOf('--exclude') + 1] ?? '') : ''
  const exclude = excludeArg
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
    .map(Number)
  const dbUrl = process.env['DATABASE_URL']

  if (
    !tenantId ||
    !(envName in PROFILES) ||
    !/^[0-9a-zA-Z-]+$/.test(tenantId) ||
    !exclude.every((n) => Number.isInteger(n) && n > 0)
  ) {
    console.error(
      'usage: npx tsx scripts/backfill-trip-dispatcher-cascade.ts <tenant-id> [--env prod|staging] [--exclude 1,2] [--apply]',
    )
    process.exit(2)
  }
  if (!dbUrl) {
    console.error('DATABASE_URL is not set — run under asm-exec (see the header).')
    process.exit(2)
  }
  const profile = PROFILES[envName]

  const connectionString = sh('psql', [
    dbUrl,
    '-At',
    '-c',
    `SELECT mssql_connection_string FROM tenants WHERE id = '${tenantId}'`,
  ])
  if (!connectionString) {
    console.error(`Tenant ${tenantId} has no mssql_connection_string in ${envName}.`)
    process.exit(1)
  }
  const executor = resolveExecutor(profile)
  const q = (sql: string) => query(profile, executor, connectionString, sql)

  if (Number(q(HAS_DISPATCH_LOG_SQL)[0]?.['n'] ?? 0) === 0) {
    console.error(
      'This tenant has no dispatch_log, so deliberate hand-offs cannot be told apart. Refusing.',
    )
    process.exit(1)
  }

  console.log(
    `${envName} / tenant ${tenantId}: orders on open trips never stamped with the trip dispatcher\n`,
  )
  const ambiguous = q(ambiguousSql(exclude))
  if (ambiguous.length > 0) {
    console.error(
      `Refusing: ${ambiguous.length} order(s) sit on more than one open trip: ` +
        ambiguous.map((r) => r['order_num']).join(', '),
    )
    process.exit(1)
  }

  const rows = q(previewSql(exclude))
  if (rows.length === 0) {
    console.log('Nothing to repair.')
    return
  }
  const trips = new Set(rows.map((r) => r['trip_id'])).size
  const memos = rows.filter((r) => Number(r['makes_memo']) === 1).length
  console.log(
    `${rows.length} order(s) on ${trips} trip(s) would change (${memos} would get an "assigned" memo):`,
  )
  for (const r of rows) {
    console.log(
      `  trip ${String(r['trip_id']).padStart(6)} (status ${r['trip_status']})  ` +
        `order ${r['order_num']} (on trip since ${String(r['joined_at']).slice(0, 10)})  ${r['old_id']} ${String(r['old_name'] ?? '').trim()}  →  ` +
        `${r['new_id']} ${r['new_name']}`,
    )
  }

  if (!apply) {
    console.log('\nDry run — nothing written. Re-run with --apply to perform the update.')
    return
  }
  q(applySql(exclude))
  // Verify by re-reading rather than trusting a row count through the sales
  // triggers: each previewed order should now hold its trip's dispatcher.
  const inList = rows
    .map((r) => Number(r['order_num']))
    .filter(Number.isInteger)
    .join(', ')
  const after = q(`SELECT order_num, operations_id FROM sales WHERE order_num IN (${inList})`)
  const want = new Map(rows.map((r) => [Number(r['order_num']), Number(r['new_id'])]))
  const done = after.filter((r) => want.get(Number(r['order_num'])) === Number(r['operations_id']))
  console.log(
    `\nDone — ${done.length} of ${rows.length} order(s) now carry their trip's dispatcher.`,
  )
  if (done.length !== rows.length) process.exitCode = 1
}

main()
