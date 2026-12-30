import { QueryClient } from '@tanstack/react-query'

/**
 * The app's one QueryClient. A module rather than a value in main.tsx because route
 * guards (auth/feature-guard.ts) and setSession need it outside React.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
    },
  },
})
