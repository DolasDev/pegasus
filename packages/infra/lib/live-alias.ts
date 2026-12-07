import * as lambda from 'aws-cdk-lib/aws-lambda'

/**
 * Name of the alias every in-stack invoker targets (schedules, queues, S3
 * notifications, the HTTP API, Cognito triggers, Lambda-to-Lambda invokes).
 */
export const LIVE_ALIAS_NAME = 'live'

const aliases = new WeakMap<lambda.Function, lambda.Alias>()

/**
 * The function's `live` alias, pointing at its current published version.
 *
 * Why: CloudFormation updates a function's configuration and its code in two
 * calls, about six seconds apart. In between, `$LATEST` runs the old code with
 * the new environment: when #1033 replaced DATABASE_URL with
 * DATABASE_URL_SECRET_ID, the old code threw "DATABASE_URL environment
 * variable is not set" on the invocations that landed in that window. A version
 * is an immutable snapshot of code + config, published after both updates, and
 * the alias moves to it in one step, so a caller of the alias never sees a
 * half-updated function.
 *
 * Old versions are deleted (the CDK default for `currentVersion`) once the
 * alias has moved, so they don't pile up against the code-storage quota.
 *
 * Async-invoke settings (`retryAttempts`, `maxEventAge`, destinations) are
 * per qualifier: the function's props configure `$LATEST` only, and an async
 * invoke of the alias would fall back to Lambda's defaults (2 retries, 6 h).
 * So the function's EventInvokeConfig is copied onto the alias. Set those
 * settings in the function's props, before the first liveAlias() call.
 *
 * Memoized: one alias per function, however many invokers ask for it.
 */
export function liveAlias(fn: lambda.Function): lambda.Alias {
  let alias = aliases.get(fn)
  if (!alias) {
    alias = fn.addAlias(LIVE_ALIAS_NAME)
    const src = fn.node.tryFindChild('EventInvokeConfig')?.node.defaultChild as
      lambda.CfnEventInvokeConfig | undefined
    if (src) {
      const cfg = new lambda.CfnEventInvokeConfig(alias, 'EventInvokeConfig', {
        functionName: fn.functionName,
        qualifier: LIVE_ALIAS_NAME,
        maximumRetryAttempts: src.maximumRetryAttempts,
        maximumEventAgeInSeconds: src.maximumEventAgeInSeconds,
        destinationConfig: src.destinationConfig,
      })
      cfg.addDependency(alias.node.defaultChild as lambda.CfnAlias)
    }
    aliases.set(fn, alias)
  }
  return alias
}
