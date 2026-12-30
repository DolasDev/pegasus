import type { TaskBucket } from '@pegasus/domain'
import type { DriverTask } from '../types/tasks'

// ---------------------------------------------------------------------------
// To Do screen grouping: Overdue / Today / Upcoming, each grouped by order.
// The API already sorts oldest due first, then by order; grouping keeps that
// order (an order sits where its first task falls). An offered trip has no
// order, so it is a card of its own.
// ---------------------------------------------------------------------------

export const BUCKET_TITLES: Record<TaskBucket, string> = {
  overdue: 'Overdue',
  today: 'Today',
  upcoming: 'Upcoming',
}

const BUCKETS: TaskBucket[] = ['overdue', 'today', 'upcoming']

export interface TaskOrderGroup {
  /** Unique in a section: `order:<n>` or `trip:<id>`. */
  key: string
  /** Null for a trip's card. */
  orderNum: number | null
  tripId: number | null
  shipperName: string | null
  tasks: DriverTask[]
}

export interface TaskSection {
  bucket: TaskBucket
  title: string
  orders: TaskOrderGroup[]
}

/** The trip a task is about, when it is about a trip and not an order. */
export function taskTripId(task: DriverTask): number | null {
  return task.orderNum === null && task.target.kind === 'respond-trip' ? task.target.tripId : null
}

/** "order 200" / "trip 77", for labels. */
export function taskSubject(task: DriverTask): string {
  return task.orderNum === null ? `trip ${taskTripId(task) ?? ''}`.trim() : `order ${task.orderNum}`
}

/** Non-empty sections only. */
export function groupTasks(tasks: readonly DriverTask[]): TaskSection[] {
  const out: TaskSection[] = []
  for (const bucket of BUCKETS) {
    const orders = new Map<string, TaskOrderGroup>()
    for (const t of tasks) {
      if (t.bucket !== bucket) continue
      const tripId = taskTripId(t)
      const key = t.orderNum === null ? `trip:${tripId}` : `order:${t.orderNum}`
      const g = orders.get(key)
      if (g) g.tasks.push(t)
      else {
        const { orderNum, shipperName } = t
        orders.set(key, { key, orderNum, tripId, shipperName, tasks: [t] })
      }
    }
    if (orders.size > 0)
      out.push({ bucket, title: BUCKET_TITLES[bucket], orders: [...orders.values()] })
  }
  return out
}

/** Overdue first, then today — the Dashboard's "Top 3". Upcoming never makes it. */
export function topTasks(tasks: readonly DriverTask[], n = 3): DriverTask[] {
  return [
    ...tasks.filter((t) => t.bucket === 'overdue'),
    ...tasks.filter((t) => t.bucket === 'today'),
  ].slice(0, n)
}

/** The drawer badge: what needs doing now (overdue + today). */
export function dueCount(tasks: readonly DriverTask[]): number {
  return tasks.filter((t) => t.bucket !== 'upcoming').length
}
