/**
 * Drift guard: verifies that .github/deploy-manifest.json stays in sync with
 * the stacks that `cdk ls` produces for each env. Adding a stack to bin/app.ts
 * without updating the manifest will fail CI with an exact set diff.
 *
 * Runs in the infra vitest suite (lib/**\/__tests__\/**\/*.test.ts).
 * `cdk ls` is called 3× (dev / staging / prod) via execSync, plus once with
 * dependencies for the staging E2E gate check at the bottom.
 */

import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, describe, test, expect } from 'vitest'
import manifest from '../../../../../.github/deploy-manifest.json'

type EnvName = 'dev' | 'staging' | 'prod'

/**
 * Call `cdk ls` for the given env and return the sorted list of stack-suffix
 * names (the part after `PegasusXxx-`).
 *
 * `cdk ls` output lines look like:
 *   PegasusStaging-ApiStack (pegasus-staging-api)
 *
 * We take the construct-ID token (before the first space), then strip the
 * env-prefix word and leading dash to get just the stack suffix, e.g. "ApiStack".
 */
function cdkLsStacks(env: EnvName): string[] {
  const raw = execSync(`npx cdk ls -c env=${env} --app "npx tsx bin/app.ts"`, {
    cwd: `${__dirname}/../..`,
    encoding: 'utf8',
  })
  return raw
    .trim()
    .split('\n')
    .map((line) => {
      // Strip optional " (cfn-stack-name)" suffix so only the construct ID remains.
      const constructId = line.split(' ')[0] ?? line
      // constructId is like "PegasusDev-ApiStack"; drop everything up to and
      // including the first dash to get "ApiStack".
      const dashIdx = constructId.indexOf('-')
      return dashIdx === -1 ? constructId : constructId.slice(dashIdx + 1)
    })
    .sort()
}

/**
 * Derive the expected stack-suffix list from the manifest for a given env.
 * Applies envConditionalStacks (stacks that only exist in certain envs) and
 * envExtraStacks (per-env additions not tied to a component).
 */
function expectedStacks(env: EnvName): string[] {
  const conditionalMap = manifest.envConditionalStacks as Record<string, string[]>
  const allowed = (s: string): boolean => {
    const envList = conditionalMap[s]
    return envList == null || envList.includes(env)
  }

  const allStacks = [
    ...Object.values(manifest.components).flatMap((c) => c.stacks),
    ...(manifest.envExtraStacks[env as keyof typeof manifest.envExtraStacks] ?? []),
  ]
    .filter(allowed)
    // Deduplicate (envExtraStacks entries may overlap with component stacks).
    .filter((s, i, a) => a.indexOf(s) === i)

  return allStacks.sort()
}

describe('deploy-manifest.json drift guard', () => {
  test.each(['dev', 'staging', 'prod'] as const)(
    'manifest matches cdk ls for %s',
    (env) => {
      const actual = cdkLsStacks(env)
      const expected = expectedStacks(env)
      expect(actual).toEqual(expected)
    },
    // cdk ls synthesises the full app — give it generous time per env.
    120_000,
  )
})

/** A stack from `cdk ls --show-dependencies --json`; ids look like "PegasusStaging-ApiStack (pegasus-staging-api)". */
type StackNode = { id: string; dependencies: StackNode[] }

/**
 * deploy.yml's staging E2E gate reads the CDK outputs file, and `cdk deploy
 * <subset>` writes outputs only for the named stacks and their dependencies.
 * So whichever single component changed, the staging deploy must still reach
 * every stack the gate reads, or the gate fails and prod is skipped.
 */
describe('staging E2E gate outputs', () => {
  const infraDir = resolve(__dirname, '../../..')
  const workflow = readFileSync(resolve(infraDir, '../../.github/workflows/deploy.yml'), 'utf8')
  const gateStacks = [
    ...new Set(
      [...workflow.matchAll(/\["(pegasus-staging-[a-z0-9-]+)"\]/g)].map((m) => m[1] ?? ''),
    ),
  ]
  const outputStacks = new Map<string, string[]>()
  const collect = (node: StackNode): string[] => {
    const name = /\(([^)]+)\)/.exec(node.id)?.[1] ?? node.id
    return [name, ...node.dependencies.flatMap(collect)]
  }

  beforeAll(() => {
    const raw = execSync(
      'npx cdk ls -c env=staging --app "npx tsx bin/app.ts" --show-dependencies --json',
      { cwd: infraDir, encoding: 'utf8' },
    )
    for (const node of JSON.parse(raw) as StackNode[]) {
      const suffix = (node.id.split(' ')[0] ?? '').replace(/^PegasusStaging-/, '')
      outputStacks.set(suffix, collect(node))
    }
  }, 120_000)

  test('finds the stacks the gate reads', () => {
    expect(gateStacks).toContain('pegasus-staging-api')
    expect(gateStacks).toContain('pegasus-staging-frontend')
  })

  test.each(Object.entries(manifest.components))(
    'a staging deploy of only %s writes every output the gate reads',
    (_name, component) => {
      const deployed = [...component.stacks, ...manifest.envExtraStacks.staging]
      const written = new Set(deployed.flatMap((s) => outputStacks.get(s) ?? []))
      expect(gateStacks.filter((s) => !written.has(s))).toEqual([])
    },
  )
})

/**
 * The demo request form's handler lives in apps/api but runs in CompanySiteStack,
 * so an api-only release must deploy that stack or a handler change never ships.
 */
test('an api release also deploys the company site, whose form handler is in apps/api', () => {
  expect(manifest.components.api.stacks).toContain('CompanySiteStack')
})
