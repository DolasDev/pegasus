/**
 * Per-environment feature flags as bin/app.ts actually sets them.
 *
 * Synthesizes the real staging and prod apps (bundling skipped), the same way
 * lambda-live-alias.test.ts does, and checks the env vars the api Lambda ends
 * up with — so a flag flip in bin/app.ts is asserted where it takes effect.
 *
 *   - CUSTOM_EVENTS_ENABLED: on in staging (2026-11-22) and prod (2026-12-08,
 *     Steve) — the billing readiness sweep starts one keyed durable Workflow per
 *     order through a custom event (plans/todo/billing-readiness-followups.md).
 *   - SUPPORT_ENABLED: on in staging (2026-11-24) and prod (2026-12-15, Steve,
 *     with the mobile Help screen). AI triage (SUPPORT_TRIAGE_ENABLED) follows
 *     assistantEnabled, which is staging-only.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'

type Resources = Record<string, { Type: string; Properties?: Record<string, unknown> }>

function apiFunctionEnv(env: 'staging' | 'prod'): Record<string, unknown> {
  const out = mkdtempSync(path.join(tmpdir(), `env-flags-${env}-`))
  try {
    execFileSync('npx', ['tsx', 'bin/app.ts'], {
      cwd: path.join(__dirname, '../../..'),
      env: {
        ...process.env,
        CDK_DEFAULT_ACCOUNT: '111111111111',
        CDK_OUTDIR: out,
        CDK_CONTEXT_JSON: JSON.stringify({ env, 'aws:cdk:bundling-stacks': [] }),
      },
      stdio: 'pipe',
    })
    for (const f of readdirSync(out).filter((f) => f.endsWith('.template.json'))) {
      const t = JSON.parse(readFileSync(path.join(out, f), 'utf8')) as { Resources?: Resources }
      for (const [id, r] of Object.entries(t.Resources ?? {})) {
        if (r.Type === 'AWS::Lambda::Function' && /^ApiFunction[0-9A-F]{8}$/.test(id)) {
          const vars = (r.Properties?.['Environment'] as { Variables?: Record<string, unknown> })
            ?.Variables
          return vars ?? {}
        }
      }
    }
    throw new Error(`no ApiFunction in the ${env} synth`)
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}

describe.each(['staging', 'prod'] as const)('api Lambda feature flags (%s)', (env) => {
  let vars: Record<string, unknown>
  beforeAll(() => {
    vars = apiFunctionEnv(env)
  }, 180_000)

  it('enables tenant custom events (registry + emit)', () => {
    expect(vars['CUSTOM_EVENTS_ENABLED']).toBe('true')
  })

  it('enables the support channel; AI triage only where the assistant is on (staging)', () => {
    expect(vars['SUPPORT_ENABLED']).toBe('true')
    expect(vars['SUPPORT_TRIAGE_ENABLED']).toBe(env === 'staging' ? 'true' : undefined)
  })
})
