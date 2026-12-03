// Entry point for handlers: the platform's StripeClient, built from the lazily
// loaded keys. Tests swap the factory for a FakeStripeClient.

import { HttpStripeClient, type StripeClient } from './client'
import { loadStripeKeys, type StripeKeys } from './config'

export type StripeContext = { client: StripeClient; keys: StripeKeys }

type Factory = () => Promise<StripeContext>

const defaultFactory: Factory = async () => {
  const keys = await loadStripeKeys()
  return { client: new HttpStripeClient(keys.secretKey), keys }
}

let factory: Factory = defaultFactory

/** @throws PaymentsNotConfiguredError when the platform keys aren't configured. */
export function getStripe(): Promise<StripeContext> {
  return factory()
}

/** Test seam. Pass null to restore the real factory. */
export function setStripeFactory(f: Factory | null): void {
  factory = f ?? defaultFactory
}

export { PaymentsNotConfiguredError, paymentsEnabled, paymentsWebUrl } from './config'
export type { StripeKeys } from './config'
export { StripeApiError } from './client'
export type { StripeAccountSnapshot, StripeClient } from './client'
