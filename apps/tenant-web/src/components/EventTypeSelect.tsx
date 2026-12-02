import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { EventCatalogSource } from '@/api/event-catalog'
import { eventCatalogQueryOptions } from '@/api/queries/event-catalog'

// ---------------------------------------------------------------------------
// EventTypeSelect — pick an event type from the live built-in catalog
// (GET /api/v1/event-catalog), optionally alongside the tenant's custom types.
// Shows the picked event's description and any tenant setting it needs.
//
// While the catalog loads the select is disabled; if it fails to load, only the
// custom types (if any) are offered and an error line says why. When `value` is
// empty it is set to the first offered event once the catalog arrives.
// ---------------------------------------------------------------------------

const GROUP_LABEL: Record<EventCatalogSource, string> = {
  domain: 'Built-in',
  integration: 'Integration (pegII)',
}

export function EventTypeSelect({
  id,
  value,
  onChange,
  sources,
  customNames = [],
  className,
}: {
  id: string
  value: string
  onChange: (name: string) => void
  /** Which catalog sources to offer, in this order. */
  sources: readonly EventCatalogSource[]
  /** Tenant custom event names, offered in a "Custom" group after the catalog. */
  customNames?: readonly string[]
  className?: string
}) {
  const { data, isPending, isError } = useQuery(eventCatalogQueryOptions)
  const groups = sources.map((source) => ({
    source,
    entries: (data ?? []).filter((e) => e.source === source),
  }))
  // Wait for the catalog to settle: otherwise a custom-events list that lands
  // first would become the default and stick.
  const firstName = isPending
    ? undefined
    : (groups.flatMap((g) => g.entries)[0]?.name ?? customNames[0])

  useEffect(() => {
    if (value === '' && firstName !== undefined) onChange(firstName)
  }, [value, firstName, onChange])

  const selected = data?.find((e) => e.name === value)

  return (
    <>
      <select
        id={id}
        className={className}
        value={value}
        disabled={isPending}
        onChange={(e) => onChange(e.target.value)}
      >
        {isPending && <option value="">Loading event types…</option>}
        {groups.map(
          (g) =>
            g.entries.length > 0 && (
              <optgroup key={g.source} label={GROUP_LABEL[g.source]}>
                {g.entries.map((e) => (
                  <option key={e.name} value={e.name}>
                    {e.name}
                  </option>
                ))}
              </optgroup>
            ),
        )}
        {customNames.length > 0 && (
          <optgroup label="Custom">
            {customNames.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </optgroup>
        )}
      </select>
      {isError && (
        <p role="alert" className="mt-1 text-xs text-destructive">
          Couldn&apos;t load the built-in event types. Reload to try again.
        </p>
      )}
      {selected && (
        <p className="mt-1 text-xs text-muted-foreground">
          {selected.description}
          {selected.requires && <> Needs {selected.requires}.</>}
        </p>
      )}
    </>
  )
}
