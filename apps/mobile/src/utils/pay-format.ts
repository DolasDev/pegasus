// Money and month labels for the driver's own pay (Account, Pay detail).

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "$1,234.56"; "—" when unknown. `+ 0` turns -0 into 0, which would print as "-$0.00". */
export function formatMoney(value: number | null | undefined): string {
  return value == null ? '—' : currency.format(value + 0)
}

/** "Nov 2026" from a site's year and 1-based month. */
export function formatPayMonth({ year, month }: { year: number; month: number }): string {
  return `${MONTHS[month - 1] ?? month} ${year}`
}
