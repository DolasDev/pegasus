# Online payments for tenants: card, ACH and wallet payments through Stripe Connect

> **Amended 2026-12-03:** the standalone `/p/$token` pay page below is superseded by the
> customer portal (`plans/todo/customer-portal.md`, D5). Payment becomes a `pay` task on
> `portal.$token`, using the portal's link, code and session. Read every `/p/$token`
> mention below as "the portal's pay task". The Stripe design is unchanged.
>
> **Status 2026-12-02: PROPOSED, not approved.** Nothing implemented. Answer Q1-Q6
> below before Phase 0 can finish.
>
> Branch for this plan: `docs/online-payments-plan`. Each implementation phase gets its
> own `feat/` worktree and PR (`scripts/new-worktree.sh feat <slug>`).

**Goal:** a tenant's customer can pay a Pegasus invoice online (card, ACH bank debit,
Apple Pay or Google Pay). The money settles to the tenant's bank account, Pegasus can
take a platform fee, and each payment shows up as a `Payment` on the invoice without
anyone typing it in.

## Context (so a fresh agent needn't re-read the codebase)

- **There is no payment processor today.** `dolas/agents/project/DECISIONS.md`
  (usage-metering entry) says so explicitly. Payments are recorded by hand.
- **Domain:** `packages/domain/src/billing/index.ts` has `Invoice`, `Payment`,
  `InvoiceStatus` (`DRAFT|ISSUED|PARTIALLY_PAID|PAID|VOID`), `PaymentMethod`
  (`CARD|BANK_TRANSFER|CASH|CHECK`) and `calculateInvoiceBalance`. Domain rule: an
  invoice cannot be voided or deleted once payments exist.
- **Prisma:** `model Invoice` and `model Payment` in `apps/api/prisma/schema.prisma`
  (`public` schema, tenant-scoped through `Invoice.tenantId`). `Payment` has `amount`,
  `currency`, `method`, `paidAt` and a free-text `reference`. It has no processor id,
  status, fee or refund fields.
- **API:** `apps/api/src/handlers/billing.ts` already has
  `POST /invoices/:id/payments`. Inside a transaction it records the payment and emits
  `invoice.paid` **only when this payment takes the balance from above zero to zero or
  below** (it refetches inside the transaction so concurrent payments don't both
  emit). Processor-driven payments must go through the same path (refactor it into
  a shared service function) so `invoice.paid` still fires exactly once.
- **Public pages to copy:** `f.$token` (feedback) and `c.$token` (crew link) in
  `apps/tenant-web/src/routes/`, served by `handlers/feedback-public.ts` and
  `handlers/crew-link-public.ts` and mounted outside the protected `/api/v1` block in
  `apps/api/src/app.ts`. A public pay page `/p/$token` follows the same pattern.
- **Webhook pattern:** `apps/api/src/handlers/integrations/ringcentral-webhook.ts`
  is the existing third-party webhook. Copy its structure: a public mount, a fast
  ack, then persist the raw event. It does **not** do HMAC signing: it compares a
  `Verification-Token` header and echoes a `Validation-Token` handshake. Stripe's
  signature check over the raw body is new for this codebase (Phase 0 spike).
- **Rate limiting on public routes:** there is no shared rate limiter. The only
  limit is `crew-link-public.ts`'s cap on one-time codes (`TOO_MANY_CODES`, 429).
  The pay page needs its own limit (an API Gateway throttle or a per-token counter).
- **Collection rules for interstate household goods** (relevant to Phase 5):
  `docs/domain-reference/analysis/A7-charges-billing.md` §3.7 records
  49 CFR §375.519(d): weight tickets must accompany the freight bill before a
  carrier can collect a weight-dependent charge. It also records §375.707(b): no
  collection on a total loss in transit. Collect-at-delivery must not ask for a
  charge the tenant can't legally collect yet.
- **Secrets:** platform secrets live in Secrets Manager under `pegasus/${envName}/...`
  and the API Lambda gets IAM access by prefix (see the RingCentral block in
  `packages/infra/lib/stacks/api-stack.ts`). Follow the same pattern for
  `pegasus/${envName}/stripe/*`.
- **Feature flags:** follow `SUPPORT_ENABLED` (`addApiEnvironment(...)` in
  `api-stack.ts`, on for staging first). This feature's flag is `PAYMENTS_ENABLED`.
- **Authz:** `ReadInvoice/CreateInvoice/UpdateInvoice/DeleteInvoice` in
  `apps/api/src/authz/actions.ts`. New actions are needed for payment setup and refunds.
- **SDK boundary (CLAUDE.md):** `invoice.paid` is already in the SDK README and the
  MCP server. New `payment.*` events must be exposed the same way.
- **Mobile:** `apps/mobile` (Expo). Tap to Pay is a native module, so it ships in an
  **EAS store build, not OTA**. The Labor module's `expo-contacts` set the precedent.

## Decisions proposed (Steve to confirm)

- **D1 Stripe Connect, with Pegasus as the platform.** Not "bring your own processor".
  Adyen for Platforms has volume minimums and a heavier sales process. Payment-
  facilitator-as-a-service vendors (Finix, Rainforest, Payrix) pay a better revenue
  share but move underwriting, risk and support work onto us. We can revisit those
  once payment volume justifies it.
- **D2 Tenants carry their own losses: connected accounts where Stripe is the losses
  collector, with Stripe-hosted onboarding and dashboard.** Use Accounts v2 /
  controller properties (`losses_collector = stripe`, dashboard `full`), not the
  legacy "Express" type. Express puts losses on the platform
  ([controller-properties mapping](https://docs.stripe.com/connect/migrate-to-controller-properties)).
  Tenants who already use Stripe can connect their existing account (Q3). See Q0.
- **D3 Direct charges with `application_fee_amount`, not destination charges.**
  Stripe charges the **platform's** balance for refunds, disputes and negative
  balances on destination charges, **even with `on_behalf_of`**
  ([destination charges](https://docs.stripe.com/connect/destination-charges),
  [refunds and disputes](https://docs.stripe.com/connect/marketplace/tasks/refunds-disputes)).
  Moves are large payments in a dispute-prone industry, and Pegasus should not insure
  its tenants' chargebacks. With direct charges, the tenant is the merchant of
  record and carries disputes; Pegasus takes its fee through
  `application_fee_amount`. The platform fee is per-tenant data, not code (same idea
  as `TenantAutomationPlan`).
- **D4 Hosted card entry only.** Stripe Checkout or Payment Links first, Payment
  Element later. Card numbers never reach our servers, which keeps Pegasus at PCI
  SAQ A. We store Stripe IDs only (`acct_`, `cus_`, `pm_`, `pi_`, `ch_`, `re_`).
- **D5 The webhook decides when a payment counts.** A `Payment` row is written only from
  a verified Stripe webhook (`checkout.session.completed`,
  `payment_intent.succeeded`), never from the browser redirect. The handler is
  idempotent on the Stripe event id and the PaymentIntent id.
- **D6 ACH bank debit is first-class, not an add-on.** Moves typically cost $3k-$20k+,
  and Stripe's ACH fee is capped, unlike card fees. ACH settles in days and can fail
  after we've marked it pending, so `Payment` gets a status (see Phase 1).
- **D7 One platform Stripe account per environment.** Staging runs in test mode,
  prod in live mode. Connected accounts never cross environments.

## Open questions (block the phases noted)

- **Q0 (blocks Phase 1) Confirm who carries losses.** D2/D3 assume Pegasus takes no
  chargeback liability. Check with Stripe in Phase 0 that a Stripe-losses,
  full-dashboard, direct-charge setup is available for this platform. The
  alternative is destination charges + Express, which is simpler for us but makes
  Pegasus pay every tenant's disputes and negative balances, recovering money
  only through `reverse_transfer` and debiting the tenant's bank account. That would
  need reserves and a credit policy per tenant.
- **Q1 (blocks Phase 0) Where do real tenants' invoices live, and who pays them?**
  **RVS: confirmed legacy.** The billing-readiness work
  (`plans/todo/billing-readiness-followups.md`, slice 5b) reads RVS invoices from
  pegII `invoicemaster` (joined on `rvs_job`) and treats "invoiced" as
  `inv_status='I'` there. **NW and QMM: unverified.** Check whether prod has any
  Postgres `Invoice` rows for them before assuming either way. Two more facts narrow
  the scope:
  - Many shipments are **van-line (e.g. Allied) shipments billed to the van line, not
    to the household**. Only COD / private-customer moves are something a customer
    would pay online.
  - `packages/domain-reference` (A7, `charge-collection-refuses.ts`) deliberately
    does **not** define `invoice`, `payment` or `chargeCollection` as aggregates,
    because publishers disagree on what an invoice covers. That's the catalog, not
    `packages/domain`, but it argues for an "amount request against an order" over
    hard-wiring to the Postgres `Invoice`.

  Options:
  (a) payments attach only to Postgres `Invoice`s, so a tenant has to raise its
  invoices in Pegasus;
  (b) also allow "pay a balance on order/shipment X", with the amount set by the
  tenant user, and write the result back to the legacy system through an
  integration/workflow;
  (c) both.
  This decides whether Phase 2's pay link is keyed to an invoice or to an
  "amount request".

- **Q2 (blocks Phase 1) Platform fee model:** a percentage, a flat fee per
  transaction, both, or none at launch? Who absorbs Stripe's fees: the tenant (fee
  taken from their payout) or Pegasus (out of our application fee)?
- **Q3 (blocks Phase 1) Do any tenants already use Stripe?** If so, support
  connecting existing accounts (OAuth) alongside newly created ones from the start.
- **Q4 (blocks Phase 0) Risk review with Stripe.** Moving and storage (MCC 4214) may be
  treated as higher risk, with reserves or delayed payouts. **Unverified.** Ask Stripe
  sales before promising tenants anything about payout timing.
- **Q5 (blocks Phase 4) Card surcharges / convenience fees:** wanted at all? The rules
  differ by state and card network, so this needs a legal check. The default is no.
- **Q6 (blocks Phase 3) Deposit policy:** is the deposit a fixed amount or a
  percentage of the quote, does it come off the invoice total, and can it be refunded?

## Phases

### Phase 0: Platform account and spike (no product code)

- [ ] Open a Stripe platform account and enable Connect. Get answers on Q0 and
      Q2-Q4 from Stripe sales.
- [ ] Store test-mode keys in Secrets Manager: `pegasus/staging/stripe/secret-key`
      and `pegasus/staging/stripe/webhook-secret`. Never in `.env` files committed
      to the repo, and never read into an agent's context (use `asm-exec` /
      `{{resolve:secretsmanager:...}}`).
- [ ] Spike in a scratch worktree, not merged: onboarding link for a Stripe-losses connected account (Q0),
      a direct charge with an application fee, a webhook delivered to a local tunnel. The spike must confirm two things
      before we build on them: (1) Hono on Lambda gives us the exact raw bytes
      Stripe's signature check needs; (2) the `stripe` npm package bundles under
      `NodejsFunction` CJS (see the memory note on ESM-only deps crashing at INIT).
- [ ] Settle Q1 and write it into this plan.

### Phase 1: Tenant onboarding and the data model (API, dark)

One PR. Deployed with `PAYMENTS_ENABLED` on staging only.

- [ ] Domain (`packages/domain/src/billing/`): a `PaymentStatus` value object
      (`PENDING|SUCCEEDED|FAILED|REFUNDED|PARTIALLY_REFUNDED|DISPUTED`). The balance
      counts only `SUCCEEDED` payments plus the un-refunded part of refunded ones.
      Add `ACH_DEBIT` and `WALLET` to `PaymentMethod`, or keep `CARD` and add
      `instrument` detail (decide in TDD). Unit tests first.
- [ ] Prisma migration:
  - `TenantPaymentAccount` (tenant-scoped): `stripeAccountId`, `origin`
    (`CREATED|CONNECTED_EXISTING`), `chargesEnabled`, `payoutsEnabled`,
    `detailsSubmitted`, `requirementsDue` (json), `feeBps`, `feeFlatCents`,
    timestamps.
  - Add to `Payment`: `status`, `processor` (`MANUAL|STRIPE`),
    `processorPaymentId` (`@unique`, nullable), `processorChargeId`,
    `feeAmount`, `applicationFeeAmount`, `failureReason`. Existing rows backfill
    to `SUCCEEDED` + `MANUAL`.
  - `ProcessorEvent` (platform schema): the Stripe event id `@id`, type, received
    and processed timestamps, error. Webhook idempotency lives here.
- [ ] API (`apps/api/src/handlers/payments-setup.ts`, new):
      `POST /api/v1/payments/account`, which creates the connected account (D2) and returns
      an onboarding link; `GET /api/v1/payments/account`, which returns status and
      whatever requirements Stripe still has outstanding;
      `POST /api/v1/payments/account/dashboard-link` (the full Stripe dashboard login link, or
      embedded Connect components).
- [ ] Webhook (`apps/api/src/handlers/stripe-webhook.ts`, new; public, mounted outside
      `/api/v1` like the RingCentral webhook): verify the signature, insert into
      `ProcessorEvent` (a duplicate means no-op), handle `account.updated`. Payment
      events are added in Phase 2. Direct charges mean events arrive as **Connect**
      webhooks (`event.account` = the tenant's account): one Connect endpoint, and
      `tenantId` resolved from `event.account`, never from metadata alone.
- [ ] Authz: `ManagePaymentAccount` (tenant admin only). Touches `cedar.schema.json`,
      `actions.ts` and persona `.cedar` files. **These are merge-magnet files: land
      this PR before any other stream that edits them.**
- [ ] Infra (`api-stack.ts`): IAM read on `pegasus/${envName}/stripe/*`,
      `PAYMENTS_ENABLED` on staging, and an alarm on webhook 4xx/5xx.
- [ ] tenant-web: a "Payments" card on `settings.app.billing.tsx`: Connect, current
      status, the information Stripe still needs, and a link to the Stripe dashboard.
- [ ] Tests: integration tests for the handlers (Stripe client behind an interface,
      faked in tests); API e2e for onboarding-link creation against Stripe test mode,
      skip-guarded when the key is absent.

### Phase 2: Pay an invoice online (hosted Checkout)

- [ ] Refactor: move the record-payment transaction and the balance-boundary
      `invoice.paid` emit out of `billing.ts` into
      `apps/api/src/services/record-payment.ts`. The manual route and the webhook both
      call it.
- [ ] `PaymentRequest` model: tenant-scoped; `invoiceId` (or an order reference,
      depending on Q1), amount, a hashed public token, expiry, status. Creating one
      returns a `/p/$token` URL.
- [ ] Public API (`handlers/pay-public.ts`): `GET /public/pay/:token` returns the
      tenant name and logo, invoice number, balance due and allowed methods.
      `POST /public/pay/:token/checkout` creates a Checkout Session (a direct charge on
      the tenant's account via the `Stripe-Account` header, `application_fee_amount`, payment methods card +
      `us_bank_account` + wallets, and metadata `tenantId`, `invoiceId`,
      `paymentRequestId`) and returns its URL. Rate-limited (new: no shared limiter exists, see Context).
- [ ] Webhook: on `checkout.session.completed` / `payment_intent.processing` write
      `PENDING` (for ACH); on `payment_intent.succeeded` change it to
      `SUCCEEDED` through `record-payment`; on `payment_intent.payment_failed`
      write `FAILED`. Each step is idempotent on `processorPaymentId`.
- [ ] tenant-web: on the invoice, a "Request payment" button that copies the link or
      sends it by SMS or email using existing messaging. The `/p/$token` public page
      sends the customer to Stripe and back to a success or cancel page.
- [ ] Events + SDK: emit `payment.succeeded`, `payment.failed` and
      `payment.pending`, keeping `invoice.paid` as it is. Then update the SDK README,
      the authoring repo's `~/repos/pegasus-workflows/CLAUDE.md`, the MCP reference
      resources and OpenAPI. Bump and publish the SDK after the merge.
- [ ] e2e: the Stripe test card `4242...` and a test ACH bank account through
      Checkout in staging; browser test of the pay page with the Stripe redirect
      stubbed.

### Phase 3: Deposits, saved payment methods and charging the balance

- [ ] At pay time, offer "save this payment method for the remaining balance" (consent
      text the tenant can edit). Uses `setup_future_usage=off_session`. Store the
      Stripe customer and payment-method IDs on the Pegasus `Customer` per tenant
      (connected-account scope).
- [ ] Deposit request at quote acceptance (depends on Q6): a `PaymentRequest` linked
      to the quote, credited to the invoice when the invoice is generated.
- [ ] "Charge saved method" for a tenant user with `ChargePayment`, plus an
      off-session failure path (an authentication-required email to the customer).
- [ ] Workflow capability: a workflow can create a payment request, for example
      "text the balance link 2 days before delivery". Exposed through the SDK.

### Phase 4: Refunds, disputes and reconciliation

- [ ] Refunds (full or partial) from the invoice, under a new `RefundPayment` action.
      Updates the webhook status (`charge.refunded`). Decide whether the application
      fee is refunded too (`refund_application_fee`). With direct charges the refund
      comes out of the tenant's Stripe balance.
- [ ] Disputes: `charge.dispute.created/closed` sets the payment to `DISPUTED`,
      alerts the tenant (notification + email) and links to the evidence page in the
      tenant's Stripe dashboard. Under D2/D3 the dispute is debited from the tenant,
      not Pegasus.
- [ ] Payouts report: a tenant view of Stripe payouts with the payments in each, for
      the tenant's accounting.
- [ ] Platform fee report in admin-web: application fees per tenant per month.
      Consider tying this into usage-metering `UsageStatement`s.
- [ ] Surcharging only if Q5 says yes.

### Phase 5: Tap to Pay in the driver app (collect at delivery)

- [ ] Stripe Terminal React Native SDK (Tap to Pay on iPhone/Android) in
      `apps/mobile`. Needs an EAS store build and Apple's Tap to Pay entitlement
      (apply early, because it's a separate review on top of App Store approval).
- [ ] API: Terminal connection tokens per tenant connected account, and an in-person
      PaymentIntent tied to the invoice.
- [ ] Collect only what can be legally collected: no weight-dependent charge
      before weight tickets exist (§375.519(d)), and nothing on a total loss
      (§375.707(b)). See Context and A7 §3.7.
- [ ] The driver sees the balance due on the shipment, taps to collect, and the
      receipt goes by SMS or email. The resulting `Payment` comes from the same
      webhook path.
- [ ] Device tests on real hardware (owed before turning it on for a tenant).

### Later / out of scope

- Billing tenants for their own Pegasus subscription and usage with Stripe Billing
  (replacing manual invoices from `UsageStatement`). Same vendor, separate plan.
- A buy-now-pay-later option (Affirm/Klarna via Checkout) is close to a
  config-only change once Phase 2 is live; turn it on per tenant if they ask.
- Multi-currency or Canada: Connect supports CA. Test it if a Canadian tenant
  appears.

## Files (expected)

| Area          | Files                                                                                                                                                                                                                            |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Domain        | `packages/domain/src/billing/index.ts`, `packages/domain/src/billing/__tests__/billing.test.ts`                                                                                                                                  |
| Prisma        | `apps/api/prisma/schema.prisma` (**hot file**), new migration(s)                                                                                                                                                                 |
| API           | `apps/api/src/handlers/billing.ts`, new `payments-setup.ts`, `stripe-webhook.ts`, `pay-public.ts`, `services/record-payment.ts`, `lib/stripe/` (client interface + fake), `app.ts` (mount public routes), `lib/domain-events.ts` |
| Authz         | `apps/api/src/authz/actions.ts`, `cedar.schema.json`, persona `*.cedar` (**hot files**)                                                                                                                                          |
| Infra         | `packages/infra/lib/stacks/api-stack.ts` (+ snapshot)                                                                                                                                                                            |
| tenant-web    | `routes/settings.app.billing.tsx`, `routes/invoices.index.tsx` (+ invoice detail), new `routes/p.$token.tsx`, `router.tsx` (**hot file**), `api/queries/billing.ts`                                                              |
| mobile (Ph 5) | `apps/mobile` Terminal module + shipment collect screen, `app.json` plugins                                                                                                                                                      |
| SDK           | `packages/workflows-sdk-python` README, `cli/mcp_server.py`, version bump; `~/repos/pegasus-workflows/CLAUDE.md`                                                                                                                 |
| Docs          | `dolas/agents/project/DECISIONS.md` (replace the "no payment processor" line), `PATTERNS.md` (webhook idempotency), `GOTCHAS.md` as learned                                                                                      |

## Risks

- **Chargeback liability:** if Q0 falls back to destination charges, Pegasus pays
  every dispute and negative balance first ([Stripe](https://docs.stripe.com/connect/destination-charges)).
  Losses of $3k-$20k per dispute are possible. D2/D3 exist to avoid this.
- **Money correctness:** double-counting from webhook retries, or from a browser
  redirect and a webhook both writing. Mitigated by D5, the `ProcessorEvent` id plus
  a unique `processorPaymentId`, and the single `record-payment` path.
- **ACH failing late:** an ACH payment can show as succeeded and then be returned days
  later. Status must be able to go backwards (`SUCCEEDED` → `FAILED`/`DISPUTED`), and
  `invoice.paid` may already have fired. Decide whether to emit
  `invoice.payment_reversed`.
- **Tenant isolation:** every Stripe call must use the tenant's own `stripeAccountId`
  from the database, never an id supplied by the client. A test must prove that
  tenant A can't create a checkout that pays out to tenant B.
- **The public pay token is a bearer credential.** Hash it at rest, make it expire,
  rate-limit it, and show only what the payer needs to see (no addresses or
  inventory).
- **Underwriting (Q4)** could delay or limit payouts for some tenants; that's a
  business risk, not a code one.
- **Lambda bundling of `stripe`:** settled in the Phase 0 spike.
