// ---------------------------------------------------------------------------
// App Settings → Operations → Task routing
//
// Which store each role's NEW tasks go to (task queue Phase 3a):
// `operations.taskRouting = { "<role>": "legacy" | "cloud" }`. A role with no
// entry, and a task with no role, use legacy (MoveManager), so this card only
// writes the roles set to cloud. Patching replaces the whole map; the API's
// mergeAppSettings is shallow per section, so other operations settings are
// untouched. Existing tasks stay in the store they were created in: an id's
// shape names its store.
// ---------------------------------------------------------------------------

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import {
  appSettingsQueryOptions,
  useUpdateAppSettings,
  type TaskStore,
} from '@/api/queries/app-settings'
import { roleOptionsQueryOptions } from '@/api/queries/users'

/** The owner that resolves per move to its dispatcher (api lib/task-routing.ts). */
const OPERATIONS_ROLE = {
  name: 'operations',
  label: 'Operations',
  description: "The move's dispatcher.",
}

/** Only the roles routed to the cloud: legacy is the default for everything else. */
function cloudOnly(routing: Readonly<Record<string, TaskStore>>): Record<string, TaskStore> {
  return Object.fromEntries(Object.entries(routing).filter(([, store]) => store === 'cloud'))
}

function sameRouting(a: Record<string, TaskStore>, b: Record<string, TaskStore>): boolean {
  const ka = Object.keys(a).sort()
  const kb = Object.keys(b).sort()
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a[k] === b[k])
}

export function TaskRoutingCard() {
  const { data } = useQuery(appSettingsQueryOptions)
  const { data: roleOptions, isError: rolesFailed } = useQuery(roleOptionsQueryOptions)
  const mutation = useUpdateAppSettings()

  const current = cloudOnly(data?.operations.taskRouting ?? {})
  const [draft, setDraft] = useState<Record<string, TaskStore> | null>(null)
  const value = draft ?? current
  const isDirty = draft !== null && !sameRouting(draft, current)

  const roles = [OPERATIONS_ROLE, ...(roleOptions ?? [])]

  function setStore(role: string, store: TaskStore) {
    const next = { ...value }
    if (store === 'cloud') next[role] = 'cloud'
    else delete next[role]
    setDraft(next)
  }

  function handleSave() {
    mutation.mutate({ operations: { taskRouting: value } }, { onSuccess: () => setDraft(null) })
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Task routing</CardTitle>
        <CardDescription>
          Where each role&apos;s new tasks are kept: MoveManager (legacy) or Pegasus (cloud). Every
          role uses MoveManager until you switch it. Switching affects new tasks only; existing
          tasks stay where they were created.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {rolesFailed && (
          <p className="mb-2 text-xs text-destructive">
            Couldn&apos;t load the role list; only Operations is shown.
          </p>
        )}
        <table className="w-full text-sm" data-testid="task-routing-table">
          <tbody>
            {roles.map((role) => (
              <tr key={role.name} className="border-b last:border-0">
                <td className="py-2 pr-4">
                  <div className="font-medium">{role.label}</div>
                  <div className="text-xs text-muted-foreground">{role.description}</div>
                </td>
                <td className="py-2 text-right">
                  <select
                    aria-label={`Task store for ${role.label}`}
                    data-testid={`task-routing-${role.name}`}
                    className="rounded-md border bg-background px-2 py-1 text-sm"
                    value={value[role.name] ?? 'legacy'}
                    onChange={(e) => setStore(role.name, e.target.value as TaskStore)}
                  >
                    <option value="legacy">MoveManager</option>
                    <option value="cloud">Pegasus</option>
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
      <CardFooter className="gap-2">
        <Button
          type="button"
          onClick={handleSave}
          disabled={!isDirty || mutation.isPending}
          data-testid="task-routing-save"
        >
          {mutation.isPending ? 'Saving…' : 'Save'}
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={() => setDraft(null)}
          disabled={!isDirty || mutation.isPending}
        >
          Reset
        </Button>
        {mutation.isError && (
          <span className="text-xs text-destructive">
            Save failed: {mutation.error instanceof Error ? mutation.error.message : 'unknown'}
          </span>
        )}
      </CardFooter>
    </Card>
  )
}
