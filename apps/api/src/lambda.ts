// ---------------------------------------------------------------------------
// Lambda entry point
//
// Wraps the Hono app with the AWS Lambda adapter.
//
// Secrets (DATABASE_URL, WORKFLOW_BROKER_SECRET) are not in the environment:
// CDK passes their names as <VAR>_SECRET_ID and prepareRuntime() loads them,
// then validates the env, before the first event is handled
// (lib/runtime-secrets.ts).
// ---------------------------------------------------------------------------

import { handle } from 'hono/aws-lambda'
import { app } from './app'
import { prepareRuntime } from './lib/runtime-secrets'

// Start loading at cold start (init time is not billed against the request);
// every invocation awaits the same promise.
void prepareRuntime().catch(() => {
  // Surfaced by the awaiting invocation below, which also retries.
})

const honoHandler = handle(app)

export const handler: typeof honoHandler = async (event, context) => {
  await prepareRuntime()
  return honoHandler(event, context)
}
