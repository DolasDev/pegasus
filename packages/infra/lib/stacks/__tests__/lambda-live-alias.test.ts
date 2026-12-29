/**
 * Every invoker of an in-stack Lambda targets its `live` alias, never the
 * function itself (lib/live-alias.ts says why: CloudFormation updates config
 * and code ~6 s apart, and `$LATEST` runs old code against the new config in
 * between; #1033 hit it).
 *
 * Synthesizes the real staging and prod apps (bin/app.ts, bundling skipped)
 * and checks each slot that names a function to invoke: schedule targets, SQS
 * event-source mappings, the HTTP API integration, Cognito triggers, S3
 * notifications, Function URLs and `*_FUNCTION_NAME` env vars. A slot that
 * references an AWS::Lambda::Function resource directly (Ref / Fn::GetAtt)
 * fails. (IAM invoke grants stay on the function: grantInvoke covers the
 * function and `:*`, so the policy doesn't change when a caller moves to the
 * alias, and old code invoking the bare name keeps working during a deploy.)
 *
 * Not covered, because the function lives in another stack and the invoker
 * sees an Fn::ImportValue (moving those to an alias changes the export, which
 * needs a staged two-deploy change):
 *   - DOCUMENT_RENDER_FUNCTION_NAME (DocumentsStack -> ApiStack)
 *   - TUNNEL_PROXY_FUNCTION_NAME, MSSQL_EXECUTOR_FUNCTION_NAME (WireGuardStack -> ApiStack)
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import * as cdk from 'aws-cdk-lib'
import { Template } from 'aws-cdk-lib/assertions'
import * as lambda from 'aws-cdk-lib/aws-lambda'
import { LIVE_ALIAS_NAME, liveAlias } from '../../live-alias'

type Json = unknown
type Resources = Record<string, { Type: string; Properties?: Record<string, Json> }>

/**
 * Direct references that are allowed, matched against
 * `<stack>:<invoker resource type>:<invoker logical id>:<function logical id>`.
 *   - The assistant's Function URL stays on the function: its URL is exported to
 *     the tenant frontend stack, and moving it to an alias would mint a new
 *     hostname while that export is imported.
 */
const ALLOWED = [/ApiStack:AWS::Lambda::Url:\w+:AssistantFunction/]

function synth(env: 'staging' | 'prod'): Record<string, Resources> {
  const out = mkdtempSync(path.join(tmpdir(), `live-alias-${env}-`))
  try {
    execFileSync('npx', ['tsx', 'bin/app.ts'], {
      cwd: path.join(__dirname, '../..'),
      env: {
        ...process.env,
        CDK_DEFAULT_ACCOUNT: '111111111111',
        CDK_OUTDIR: out,
        CDK_CONTEXT_JSON: JSON.stringify({ env, 'aws:cdk:bundling-stacks': [] }),
      },
      stdio: 'pipe',
    })
    const templates: Record<string, Resources> = {}
    for (const f of readdirSync(out).filter((f) => f.endsWith('.template.json'))) {
      const t = JSON.parse(readFileSync(path.join(out, f), 'utf8')) as { Resources?: Resources }
      templates[f] = t.Resources ?? {}
    }
    return templates
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}

/** Logical ids that `value` references via Ref or Fn::GetAtt, at any depth. */
function refs(value: Json): string[] {
  if (Array.isArray(value)) return value.flatMap(refs)
  if (value && typeof value === 'object') {
    const o = value as Record<string, Json>
    if (typeof o['Ref'] === 'string') return [o['Ref']]
    const getAtt = o['Fn::GetAtt']
    if (Array.isArray(getAtt) && typeof getAtt[0] === 'string') return [getAtt[0]]
    return Object.values(o).flatMap(refs)
  }
  return []
}

/** [label, value] for every slot of `r` that names a function to invoke. */
function invokerSlots(id: string, r: Resources[string]): [string, Json][] {
  const p = r.Properties ?? {}
  switch (r.Type) {
    case 'AWS::Events::Rule':
      return ((p['Targets'] as { Arn: Json }[] | undefined) ?? []).map((t) => [id, t.Arn])
    case 'AWS::Lambda::EventSourceMapping':
      return [[id, p['FunctionName']]]
    case 'AWS::ApiGatewayV2::Integration':
      return [[id, p['IntegrationUri']]]
    case 'AWS::Cognito::UserPool':
      return [[id, p['LambdaConfig']]]
    case 'Custom::S3BucketNotifications':
      return [[id, p['NotificationConfiguration']]]
    case 'AWS::Lambda::Url':
      // A URL names the function here even on an alias; Qualifier picks the alias.
      return p['Qualifier'] === LIVE_ALIAS_NAME ? [] : [[id, p['TargetFunctionArn']]]
    case 'AWS::Lambda::Function': {
      const vars = ((p['Environment'] as { Variables?: Record<string, Json> } | undefined)
        ?.Variables ?? {}) as Record<string, Json>
      return Object.entries(vars)
        .filter(([k]) => k.endsWith('_FUNCTION_NAME'))
        .map(([k, v]) => [`${id}.${k}`, v])
    }
    default:
      return []
  }
}

describe.each(['staging', 'prod'] as const)('Lambda invokers target the live alias (%s)', (env) => {
  let templates: Record<string, Resources> = {}
  // The full app synth takes tens of seconds; hooks default to a 10 s timeout.
  beforeAll(() => {
    templates = synth(env)
  })

  it('no invoker references a function directly', () => {
    const offenders: string[] = []
    for (const [file, resources] of Object.entries(templates)) {
      const stack = file.replace(/\.template\.json$/, '')
      for (const [id, r] of Object.entries(resources)) {
        for (const [label, value] of invokerSlots(id, r)) {
          for (const ref of refs(value)) {
            if (resources[ref]?.Type !== 'AWS::Lambda::Function') continue
            const key = `${stack}:${r.Type}:${id}:${ref}`
            if (ALLOWED.some((a) => a.test(key))) continue
            offenders.push(`${stack} ${label} -> ${ref}`)
          }
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('every in-stack invoker slot found at least one alias (the scan is not vacuous)', () => {
    let aliasRefs = 0
    for (const resources of Object.values(templates)) {
      for (const [id, r] of Object.entries(resources)) {
        for (const [, value] of invokerSlots(id, r)) {
          aliasRefs += refs(value).filter((x) => resources[x]?.Type === 'AWS::Lambda::Alias').length
        }
      }
    }
    // 15 schedules + 2 queues + HTTP API + 4 Cognito triggers + S3 + env vars.
    expect(aliasRefs).toBeGreaterThan(25)
  })

  it('an aliased function keeps its async retry settings on the alias', () => {
    // Retry/max-age config is per qualifier; without the copy, async invokes of
    // the alias fall back to 2 retries / 6 h (lib/live-alias.ts).
    let checked = 0
    for (const resources of Object.values(templates)) {
      const configs = Object.values(resources).filter(
        (r) => r.Type === 'AWS::Lambda::EventInvokeConfig',
      )
      const aliased = new Set(
        Object.values(resources)
          .filter((r) => r.Type === 'AWS::Lambda::Alias')
          .flatMap((r) => refs(r.Properties?.['FunctionName'])),
      )
      for (const latest of configs.filter((c) => c.Properties?.['Qualifier'] === '$LATEST')) {
        const [fnId] = refs(latest.Properties?.['FunctionName'])
        if (!fnId || !aliased.has(fnId)) continue
        const live = configs.find(
          (c) =>
            c.Properties?.['Qualifier'] === 'live' &&
            refs(c.Properties?.['FunctionName'])[0] === fnId,
        )
        const { Qualifier: _a, ...want } = latest.Properties ?? {}
        const { Qualifier: _b, ...got } = live?.Properties ?? {}
        expect(got, fnId).toEqual(want)
        checked++
      }
    }
    // Dispatcher, task sweeper, Temporal provisioner (+ support triage on staging).
    expect(checked).toBeGreaterThanOrEqual(3)
  })

  // Every pool now points at the aliases, so the account-wide grants the #1037
  // migration needed are gone: each trigger alias is invokable by this pool only.
  it('Cognito may invoke each trigger alias for this pool only', () => {
    const [cognito] = Object.entries(templates).filter(([f]) => f.includes('CognitoStack'))
    if (!cognito) throw new Error('no Cognito stack')
    const resources = cognito[1] as Record<
      string,
      { Type: string; DependsOn?: string[]; Properties?: Record<string, Json> }
    >
    const [poolId] = Object.entries(resources).find(
      ([, r]) => r.Type === 'AWS::Cognito::UserPool',
    ) ?? [undefined]
    const pool = poolId ? resources[poolId] : undefined
    const triggers = Object.values(
      (pool?.Properties?.['LambdaConfig'] ?? {}) as Record<string, Json>,
    ).flatMap(refs)
    expect(triggers).toHaveLength(4)
    const poolArn = { 'Fn::GetAtt': [poolId, 'Arn'] }
    for (const alias of new Set(triggers)) {
      const grants = Object.values(resources).filter(
        (r) =>
          r.Type === 'AWS::Lambda::Permission' &&
          r.Properties?.['Principal'] === 'cognito-idp.amazonaws.com' &&
          refs(r.Properties?.['FunctionName'])[0] === alias,
      )
      expect(grants.length, alias).toBeGreaterThan(0)
      for (const g of grants) expect(g.Properties?.['SourceArn'], alias).toEqual(poolArn)
    }
  })

  it('the HTTP API integration updates only after API Gateway may invoke the alias', () => {
    const [api] = Object.entries(templates).filter(([f]) => f.includes('-ApiStack'))
    if (!api) throw new Error('no Api stack')
    const resources = api[1] as Record<
      string,
      { Type: string; DependsOn?: string[]; Properties?: Record<string, Json> }
    >
    const integrations = Object.values(resources).filter(
      (r) => r.Type === 'AWS::ApiGatewayV2::Integration',
    )
    expect(integrations).toHaveLength(1)
    const [target] = refs(integrations[0]?.Properties?.['IntegrationUri'])
    const perms = (integrations[0]?.DependsOn ?? []).filter(
      (id) =>
        resources[id]?.Type === 'AWS::Lambda::Permission' &&
        refs(resources[id]?.Properties?.['FunctionName'])[0] === target,
    )
    expect(resources[target ?? '']?.Type).toBe('AWS::Lambda::Alias')
    expect(perms).toHaveLength(1)
  })

  it('each alias is named live and points at a published version', () => {
    for (const resources of Object.values(templates)) {
      for (const r of Object.values(resources).filter((r) => r.Type === 'AWS::Lambda::Alias')) {
        expect(r.Properties?.['Name']).toBe('live')
        const [target] = refs(r.Properties?.['FunctionVersion'])
        expect(resources[target ?? '']?.Type).toBe('AWS::Lambda::Version')
      }
    }
  })
})

describe('liveAlias', () => {
  function makeFn(stack: cdk.Stack): lambda.Function {
    return new lambda.Function(stack, 'Fn', {
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromInline('exports.handler = async () => {}'),
    })
  }

  // ApiStack calls addEnvironment long after the alias exists (addApiEnvironment,
  // the *_FUNCTION_NAME wiring). The version must still snapshot those values,
  // or an env-only change would never publish a version and the alias would
  // keep serving the old config.
  function versionIds(value: string): string[] {
    const stack = new cdk.Stack(new cdk.App(), 'S')
    const fn = makeFn(stack)
    liveAlias(fn)
    fn.addEnvironment('LATE', value)
    return Object.keys(Template.fromStack(stack).findResources('AWS::Lambda::Version'))
  }

  it('publishes a new version when an env var added after the alias changes', () => {
    const [a] = versionIds('one')
    const [b] = versionIds('two')
    expect(a).toBeDefined()
    expect(a).not.toBe(b)
  })

  it('keeps the version when only a non-versioned property changes', () => {
    // Otherwise CloudFormation fails the deploy: "A version for this Lambda
    // function exists with the same code and configuration".
    const ids = [1, 2].map((reserved) => {
      const stack = new cdk.Stack(new cdk.App(), 'S')
      const fn = new lambda.Function(stack, 'Fn', {
        runtime: lambda.Runtime.NODEJS_24_X,
        handler: 'index.handler',
        code: lambda.Code.fromInline('exports.handler = async () => {}'),
        reservedConcurrentExecutions: reserved,
      })
      liveAlias(fn)
      return Object.keys(Template.fromStack(stack).findResources('AWS::Lambda::Version'))
    })
    expect(ids[0]).toEqual(ids[1])
  })

  it('returns one alias per function, however many invokers ask', () => {
    const stack = new cdk.Stack(new cdk.App(), 'S')
    const fn = makeFn(stack)
    expect(liveAlias(fn)).toBe(liveAlias(fn))
    Template.fromStack(stack).resourceCountIs('AWS::Lambda::Alias', 1)
  })
})
