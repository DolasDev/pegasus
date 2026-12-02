import { queryOptions } from '@tanstack/react-query'
import { listEventCatalog } from '@/api/event-catalog'

export const eventCatalogKeys = {
  all: ['event-catalog'] as const,
}

// The catalog changes only on deploy, so one fetch per session is plenty.
export const eventCatalogQueryOptions = queryOptions({
  queryKey: eventCatalogKeys.all,
  queryFn: () => listEventCatalog(),
  staleTime: Infinity,
})
