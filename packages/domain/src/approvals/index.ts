// ---------------------------------------------------------------------------
// Driver Approvals tab — the pure rules (plans/*-driver-approvals-tab.md).
//
// Input is what the site's `GET /orders/{n}/services` answers (movemanager
// OrderServicesContracts); output is the three sections a driver reads. The
// site has already dropped inactive rows, other accounts' rows and every price,
// payer and note.
//
// A null quantity or size means the office never recorded it. It is left out or
// said in words, never shown as 0.
// ---------------------------------------------------------------------------

export interface OrderServiceSource {
  id: number
  description: string
  detail: string | null
  /** A | N | C | S | X | R; an unknown code falls back to `statusLabel`. */
  status: string
  statusLabel: string
  /** O | D | B | null. */
  location: string | null
  originQuantity: number | null
  destinationQuantity: number | null
  originProvider: { code: string; label: string } | null
  destinationProvider: { code: string; label: string } | null
  thirdPartyOrderId: number | null
  crateId: number | null
}

export interface ThirdPartyOrderSource {
  id: number
  vendorName: string | null
  isQuote: boolean
  isCod: boolean
  originDateFrom: string | null
  originDateTo: string | null
  destinationDateFrom: string | null
  destinationDateTo: string | null
}

export interface CrateSizeSource {
  length: number | null
  width: number | null
  height: number | null
}

export interface OrderCrateSource {
  id: number
  item: string | null
  quantity: number | null
  /** The item's size, inches. */
  estimated: CrateSizeSource | null
  /** The built crate's size, inches. */
  actual: CrateSizeSource | null
  room: string | null
  material: string | null
  built: boolean
  isCod: boolean
}

export interface OrderServicesSource {
  orderNumber: number
  services: OrderServiceSource[]
  thirdPartyOrders: ThirdPartyOrderSource[]
  crates: OrderCrateSource[]
}

export const APPROVAL_STATUSES = [
  'authorized',
  'cod',
  'shipper',
  'not_authorized',
  'canceled',
  'pending',
  'unknown',
] as const
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number]

const STATUS_BY_CODE: Record<string, { status: ApprovalStatus; label: string }> = {
  A: { status: 'authorized', label: 'Authorized' },
  C: { status: 'cod', label: 'COD' },
  S: { status: 'shipper', label: 'Shipper will handle' },
  N: { status: 'not_authorized', label: 'Not authorized' },
  X: { status: 'canceled', label: 'Canceled' },
  R: { status: 'pending', label: 'Pending' },
}

export interface ApprovalCrate {
  id: number
  item: string | null
  quantity: number | null
  room: string | null
  material: string | null
  /** "40 x 30 x 5 in"; a side the office left out is "?"; null when none was recorded. */
  itemSize: string | null
  crateSize: string | null
}

export interface ApprovalLine {
  id: number
  description: string
  detail: string | null
  status: ApprovalStatus
  statusLabel: string
  /** How many and at which end, in words; null when neither was recorded. */
  where: string | null
  crate: ApprovalCrate | null
}

export interface ThirdPartyGroup {
  /** Null for services marked "3rd Party Service" that are on no service order. */
  orderId: number | null
  vendorName: string | null
  isQuote: boolean
  originDateFrom: string | null
  originDateTo: string | null
  destinationDateFrom: string | null
  destinationDateTo: string | null
  services: ApprovalLine[]
}

export interface OrderApprovals {
  orderNum: number
  /** Decided accessorials. */
  accessorials: ApprovalLine[]
  /** Accessorials nobody decided: mostly the account's defaults, so shown collapsed. */
  pendingAccessorials: ApprovalLine[]
  thirdParty: ThirdPartyGroup[]
  /** Crates no service names. MoveManager records no approval for them, so they carry no status. */
  otherCrates: ApprovalCrate[]
}

const SIDE: Record<string, string> = {
  O: 'Origin',
  D: 'Destination',
  B: 'Origin and destination',
}

/** "GLASS TOP" → "Glass Top". Text with any lower case is left as the office typed it. */
export function tidyOfficeText(text: string | null): string | null {
  const t = (text ?? '').trim().replace(/\s+/g, ' ')
  if (t === '') return null
  if (t !== t.toUpperCase()) return t
  return t.replace(/[A-Z]+/g, (word) =>
    // "TV" and other vowel-less words are abbreviations.
    /[AEIOUY]/.test(word) ? word.charAt(0) + word.slice(1).toLowerCase() : word,
  )
}

/** How many and where: "Qty 2 · Origin", "Origin 2 · Destination 1", "Origin". */
export function approvalWhere(
  s: Pick<OrderServiceSource, 'location' | 'originQuantity' | 'destinationQuantity'>,
): string | null {
  const { originQuantity: o, destinationQuantity: d } = s
  if (o !== null && d !== null) {
    return o === d ? `Qty ${o} · Origin and destination` : `Origin ${o} · Destination ${d}`
  }
  if (o !== null) return `Qty ${o} · Origin`
  if (d !== null) return `Qty ${d} · Destination`
  return s.location === null ? null : (SIDE[s.location] ?? null)
}

export function formatCrateSize(size: CrateSizeSource | null): string | null {
  if (!size) return null
  const sides = [size.length, size.width, size.height]
  return sides.every((x) => x === null) ? null : `${sides.map((x) => x ?? '?').join(' x ')} in`
}

function toCrate(c: OrderCrateSource): ApprovalCrate {
  return {
    id: c.id,
    item: tidyOfficeText(c.item),
    quantity: c.quantity,
    room: tidyOfficeText(c.room),
    material: tidyOfficeText(c.material),
    itemSize: formatCrateSize(c.estimated),
    crateSize: formatCrateSize(c.actual),
  }
}

const isThirdParty = (s: OrderServiceSource): boolean =>
  s.thirdPartyOrderId !== null ||
  s.originProvider?.code === '3' ||
  s.destinationProvider?.code === '3'

const byStatus = (a: ApprovalLine, b: ApprovalLine): number =>
  APPROVAL_STATUSES.indexOf(a.status) - APPROVAL_STATUSES.indexOf(b.status)

export function buildOrderApprovals(source: OrderServicesSource): OrderApprovals {
  const crates = new Map(source.crates.map((c) => [c.id, c]))
  const toLine = (s: OrderServiceSource): ApprovalLine => {
    const known = STATUS_BY_CODE[s.status]
    const crate = s.crateId === null ? undefined : crates.get(s.crateId)
    return {
      id: s.id,
      description: tidyOfficeText(s.description) ?? 'Service',
      detail: tidyOfficeText(s.detail),
      status: known?.status ?? 'unknown',
      statusLabel: known?.label ?? s.statusLabel,
      where: approvalWhere(s),
      crate: crate ? toCrate(crate) : null,
    }
  }

  const accessorials = source.services.filter((s) => !isThirdParty(s)).map(toLine)

  const orders = new Map(source.thirdPartyOrders.map((o) => [o.id, o]))
  const groups = new Map<number | null, ThirdPartyGroup>()
  for (const s of source.services.filter(isThirdParty)) {
    const orderId = s.thirdPartyOrderId
    let group = groups.get(orderId)
    if (!group) {
      const order = orderId === null ? undefined : orders.get(orderId)
      group = {
        orderId,
        vendorName: tidyOfficeText(order?.vendorName ?? null),
        isQuote: order?.isQuote ?? false,
        originDateFrom: order?.originDateFrom ?? null,
        originDateTo: order?.originDateTo ?? null,
        destinationDateFrom: order?.destinationDateFrom ?? null,
        destinationDateTo: order?.destinationDateTo ?? null,
        services: [],
      }
      groups.set(orderId, group)
    }
    group.services.push(toLine(s))
  }

  const named = new Set(source.services.map((s) => s.crateId))
  return {
    orderNum: source.orderNumber,
    accessorials: accessorials.filter((l) => l.status !== 'pending').sort(byStatus),
    pendingAccessorials: accessorials.filter((l) => l.status === 'pending'),
    thirdParty: [...groups.values()].map((g) => ({ ...g, services: g.services.sort(byStatus) })),
    otherCrates: source.crates.filter((c) => !named.has(c.id)).map(toCrate),
  }
}
