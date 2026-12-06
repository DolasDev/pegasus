// ---------------------------------------------------------------------------
// Custom CloudWatch metric constants — used by the CDK stacks that build the
// alarms and dashboard widgets. The publisher side
// (apps/api/src/lambda-avp-store-count.ts) repeats the same strings literally
// rather than importing from here: apps/api does not depend on
// @pegasus/infra, and reversing that dep direction would let CDK code reach
// into the API bundle (and vice-versa). Duplication is the cheaper trade.
// If either string changes here, update the matching constant in the
// publisher in the same commit.
// ---------------------------------------------------------------------------

export const PEGASUS_AUTHZ_METRIC_NAMESPACE = 'Pegasus/Authorization'

/**
 * Count of `tenants` rows with a non-null `policy_store_id`. Emitted hourly
 * by the avp-store-count scheduled Lambda. AWS Verified Permissions has a
 * soft limit of ~100 policy stores per Region per AWS account; we provision
 * one per tenant, so this is also the active-tenant count in the AVP plane.
 *
 * Alarm thresholds (in MonitoringStack):
 *   - 60 → informational ("plan ahead")
 *   - 80 → critical ("file an AWS support ticket NOW to raise the quota")
 */
export const AVP_POLICY_STORE_COUNT_METRIC_NAME = 'PolicyStoreCount'

// ---------------------------------------------------------------------------
// RingCentral message-capture health metrics.
//
// Emitted every 15 minutes by the ringcentral-metrics scheduled Lambda
// (apps/api/src/lambda-ringcentral-metrics.ts), which repeats these strings
// literally for the same apps/api-can't-import-@pegasus/infra reason as above.
// The MonitoringStack alarms reference them from here. Keep both sides in sync.
//
// All are gauges (Maximum statistic). The emitter publishes 0 when the feature
// is inert (empty tables), so the alarms use treatMissingData NOT_BREACHING and
// fire only on real values once RINGCENTRAL_ENABLED is on.
// ---------------------------------------------------------------------------

export const PEGASUS_RINGCENTRAL_METRIC_NAMESPACE = 'Pegasus/RingCentral'

/** Forward-outbox rows awaiting delivery (status PENDING or FAILED). */
export const RC_OUTBOX_PENDING_METRIC_NAME = 'OutboxPending'
/** Forward-outbox rows dead-lettered after exhausting retries (status DEAD). */
export const RC_OUTBOX_DEAD_METRIC_NAME = 'OutboxDead'
/** Webhook subscriptions in a dead/blacklisted state (delivery broken). */
export const RC_SUBSCRIPTIONS_DEAD_METRIC_NAME = 'SubscriptionsDead'
/** Connections whose token/health is UNHEALTHY (e.g. token refresh failing). */
export const RC_CONNECTIONS_UNHEALTHY_METRIC_NAME = 'ConnectionsUnhealthy'
/** Seconds since the oldest sync cursor last advanced (capture staleness). */
export const RC_SYNC_LAG_SECONDS_METRIC_NAME = 'SyncLagSeconds'

// ---------------------------------------------------------------------------
// Workflow execution-runtime metrics (Phase 2).
//
// Emitted by the reconcile poller (apps/api/src/lambda-reconcile-workflow-
// executions.ts), which repeats these strings literally for the same
// apps/api-can't-import-@pegasus/infra reason as the emitters above. Keep both
// sides in sync if either string changes.
// ---------------------------------------------------------------------------

export const PEGASUS_WORKFLOWS_METRIC_NAMESPACE = 'Pegasus/Workflows'

// ---------------------------------------------------------------------------
// Temporal key expiry (namespace Pegasus/Workflows).
//
// Emitted by the temporal-provisioner Lambda's daily-maintenance run
// (apps/api/src/lib/temporal-provisioner.ts), which repeats these strings
// literally for the same apps/api-can't-import-@pegasus/infra reason. Keep
// both sides in sync.
// ---------------------------------------------------------------------------

/**
 * Gauge (Maximum), dimension `KeyClass`: whole days until a Temporal key
 * expires. `provisioner` = the provisioner's own Cloud Ops key (self-rotates
 * at 45 days); `tenant` = the soonest across READY tenant namespaces
 * (rotated at 45 days; 365 when there are none); `platform` = the
 * `pegasus/<env>/temporal-cloud` key, from the secret's `expiresAt` tag
 * (rotated by hand; 0 when the tag is missing, so the alarm fires).
 */
export const TEMPORAL_KEY_DAYS_TO_EXPIRY_METRIC_NAME = 'TemporalKeyDaysToExpiry'
export const TEMPORAL_KEY_CLASS_DIMENSION = 'KeyClass'
export const TEMPORAL_KEY_CLASSES = ['provisioner', 'tenant', 'platform'] as const

/**
 * Count: failed key rotations (tenant or own) and failed maintenance steps.
 * The daily run always publishes it (0 when healthy).
 */
export const TEMPORAL_KEY_ROTATION_FAILED_METRIC_NAME = 'TemporalKeyRotationFailed'

/**
 * Gauge: tenant Temporal namespaces that look unhealthy — FAILED, or READY /
 * PROVISIONING untouched for 20 minutes (a key that stopped authorizing, or a
 * provisioner that keeps dying). Published by the trigger dispatcher's phase 0
 * every full tick (0 when healthy), where namespaces are provisioned. A tenant
 * counted here can't run its Automations: with the legacy runner retired there
 * is no shared namespace to fall back to.
 */
export const TENANT_TEMPORAL_NAMESPACES_UNHEALTHY_METRIC_NAME = 'TenantTemporalNamespacesUnhealthy'

// ---------------------------------------------------------------------------
// Usage meter (billable automated actions).
//
// Emitted by the API Lambda (apps/api/src/lib/usage/meter-metrics.ts), which
// repeats these strings literally for the same apps/api-can't-import-
// @pegasus/infra reason as the emitters above. Keep both sides in sync.
// ---------------------------------------------------------------------------

export const PEGASUS_USAGE_METRIC_NAMESPACE = 'Pegasus/Usage'

/**
 * A billable action the meter failed to record (DB error, or a 2xx response
 * missing the field its subject key is built from). The action itself still
 * succeeded, so every datapoint is an under-count — unbilled usage. Published
 * twice per failure: once dimensioned by `Action`, once dimensionless (the
 * alarm's series).
 */
export const USAGE_METER_WRITE_FAILED_METRIC_NAME = 'MeterWriteFailed'

/**
 * Count of orphaned RUNNING executions the reconcile poller flipped to a
 * terminal state (a crashed worker never wrote back). One datapoint per
 * reconciled row, dimensioned by the resolved terminal `Status`. A sustained
 * non-zero value means workers are crashing mid-execution.
 */
export const WORKFLOW_EXECUTION_RECONCILED_METRIC_NAME = 'WorkflowExecutionReconciled'

/**
 * Count of durable Workflow executions (Phase 3c) the reconcile poller closed,
 * dimensioned by terminal `Status`. Unlike WorkflowExecutionReconciled this is
 * the NORMAL path: a durable Workflow has no runner write-back, so every one
 * closes here. Kept separate so it never trips the crashed-runner alarm.
 */
export const WORKFLOW_EXECUTION_CLOSED_METRIC_NAME = 'WorkflowExecutionClosed'

// ---------------------------------------------------------------------------
// Task-await sweeper metrics (task queue Phase 3b).
//
// Emitted once per tick by apps/api/src/lambda-task-sweeper.ts (its
// TASK_AWAIT_METRICS repeats these strings literally — keep both sides in
// sync). Undimensioned Counts, 0 included. No alarm: a site whose tunnel is
// down fails its legacy polls every tick until it's back, which is a site
// outage, not a platform fault. Sweeper crashes trip the account-wide Lambda
// Errors alarm; a waiter stuck past 12 attempts logs ERROR ("Task await
// stuck"), which the pegasus/cron-failures query surfaces.
// ---------------------------------------------------------------------------

/** Waiting Workflows signalled `pegasus.task_closed` by the sweeper this tick
 * (redelivered cloud closes + legacy closes found by polling). */
export const TASK_AWAIT_DELIVERED_METRIC_NAME = 'TaskAwaitDelivered'

/** Awaiters ended without delivery: the run ended, or the task / order is gone. */
export const TASK_AWAIT_ABANDONED_METRIC_NAME = 'TaskAwaitAbandoned'

/** Failed signal deliveries this tick; each stays waiting and is retried. */
export const TASK_AWAIT_DELIVERY_FAILED_METRIC_NAME = 'TaskAwaitDeliveryFailed'

/** (tenant, order) legacy polls that failed this tick (tunnel / site / identity). */
export const TASK_AWAIT_LEGACY_POLL_FAILED_METRIC_NAME = 'TaskAwaitLegacyPollFailed'

// Task predicate lane (d), task queue 3c-2: cloud tasks the sweeper closed or
// cancelled from their predicates, and the legacy order reads that failed (the
// order's facts were then unknown, so nothing acted). No alarm, for the same
// reason as the legacy poll: a down site is a site outage.

/** Cloud tasks closed as done because their satisfiedWhen held. */
export const TASK_AUTO_DONE_METRIC_NAME = 'TaskAutoDone'

/** Cloud tasks cancelled because their appliesWhen was definitely false. */
export const TASK_AUTO_CANCELLED_METRIC_NAME = 'TaskAutoCancelled'

/** Legacy order reads for task predicates that failed this tick. */
export const TASK_EVAL_ORDER_READ_FAILED_METRIC_NAME = 'TaskEvalOrderReadFailed'

// ---------------------------------------------------------------------------
// Tenant-runner orchestration metrics (Phase 3 Unit 9).
//
// Emitted by apps/api/src/lib/tenant-runner.ts (from both the API Lambda's
// run-path hook and the trigger dispatcher's per-minute sweep), which repeats
// these strings literally for the same apps/api-can't-import-@pegasus/infra
// reason as the emitters above. Keep both sides in sync. Alarms/dashboards
// land in Phase 3 Unit 11; the metrics exist from Unit 9.
// ---------------------------------------------------------------------------

/** Count of tenant-runner ECS tasks successfully launched via RunTask. */
export const TENANT_RUNNER_LAUNCHED_METRIC_NAME = 'TenantRunnerLaunched'

/** Count of failed tenant-runner launches (RunTask failures[], SDK errors,
 * broker-credential recovery failures). Sustained non-zero = QUEUED tenant
 * executions are waiting on a runner that cannot start. */
export const TENANT_RUNNER_LAUNCH_FAILED_METRIC_NAME = 'TenantRunnerLaunchFailed'

/** Gauge: tenant-runner tasks with lastStatus RUNNING, published every
 * dispatcher tick (0 included — scale-to-zero is the steady state). */
export const TENANT_RUNNERS_RUNNING_METRIC_NAME = 'TenantRunnersRunning'

/**
 * Gauge: number of tenants with QUEUED/RUNNING tenant-runner-lane executions
 * this dispatcher tick (0 included). Paired with TenantRunnersRunning to
 * detect starvation: demand exists (Needed >= 1) but supply is zero
 * (Running < 1) sustained. This is the ONLY signal that catches a
 * launch-succeeds-then-container-crashes loop — TenantRunnerLaunchFailed
 * stays 0 there (RunTask succeeded), and WorkflowExecutionReconciled lags by
 * the Temporal timeout. See the starvation alarm in monitoring-stack.ts.
 */
export const TENANT_RUNNERS_NEEDED_METRIC_NAME = 'TenantRunnersNeeded'

/** Cold-start latency in seconds (RunTask accept → task RUNNING), emitted
 * for tasks that reached RUNNING within the last tick window. The accepted
 * Resolved-#1 budget is ~30–60 s. */
export const TENANT_RUNNER_COLD_START_SECONDS_METRIC_NAME = 'TenantRunnerColdStartSeconds'

// ---------------------------------------------------------------------------
// Rating / tariff metrics.
//
// Emitted by the weekly EIA fuel-surcharge cron
// (apps/api/src/lambda-tariff-fsc-update.ts), which repeats these strings
// literally for the same apps/api-can't-import-@pegasus/infra reason as the
// emitters above. Keep both sides in sync.
//
// Both are Count events published only on a run outcome (one datapoint per
// run). The cron is inert until the EIA API-key secret exists, so the failure
// alarm uses treatMissingData NOT_BREACHING — it stays green until the feature
// is on AND a run actually fails, rather than paging on no-data.
// ---------------------------------------------------------------------------

export const PEGASUS_RATING_METRIC_NAMESPACE = 'Pegasus/Rating'

/** Count of successful weekly fuel-surcharge refreshes (one per successful run). */
export const FSC_UPDATE_SUCCESS_METRIC_NAME = 'FscUpdateSuccess'
/** Count of failed weekly fuel-surcharge refreshes (EIA fetch/parse/upsert errors). */
export const FSC_UPDATE_FAILURE_METRIC_NAME = 'FscUpdateFailure'

// ---------------------------------------------------------------------------
// Tariff coverage-staleness metrics.
//
// Emitted by the daily tariff coverage-check cron
// (apps/api/src/lambda-tariff-check.ts), which repeats these strings literally
// for the same apps/api-can't-import-@pegasus/infra reason as the emitters
// above. Keep both sides in sync.
// ---------------------------------------------------------------------------

/**
 * Gauge (Maximum): whole days of remaining ACTIVE 400NG coverage — the active
 * version's `effectiveTo` minus now. The emitter publishes 0 when NO version is
 * ACTIVE (a real lapse), so the < 45 alarm fires on lapse instead of going
 * missing-data. Emitted daily so a genuinely missing datapoint means the cron
 * itself is down — which is why the alarm treats missing data as BREACHING.
 */
export const TARIFF_COVERAGE_DAYS_METRIC_NAME = 'TariffCoverageDays'

/**
 * Count: emitted (Value 1) only if the best-effort probe of the next rate
 * year's USTRANSCOM Baseline Rates artifact URL unexpectedly returns 200. The
 * artifact is WAF-gated, so this normally never fires; a datapoint is a "the
 * next tariff might be fetchable now" signal for a human — there is no
 * auto-import.
 */
export const TARIFF_ARTIFACT_DETECTED_METRIC_NAME = 'TariffArtifactDetected'
