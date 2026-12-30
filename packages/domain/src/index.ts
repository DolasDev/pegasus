// ---------------------------------------------------------------------------
// packages/domain — public barrel
//
// Re-exports the full surface of every bounded context.
// Consumers should import from this file, not from internal context paths.
// ---------------------------------------------------------------------------

// Shared primitives
export type {
  Brand,
  UserId,
  AddressId,
  Address,
  Money,
  DateRange,
  Serialized,
} from './shared/types'
export {
  toUserId,
  toAddressId,
  createMoney,
  addMoney,
  validateAddress,
  dateRangesOverlap,
} from './shared/types'

// Semver precedence (workflow versions)
export { compareSemver } from './shared/semver'

// Domain errors
export { DomainError } from './shared/errors'

// SSO failure markers — wire contract between the pre-token Lambda and the
// tenant web login callback.
export type { SsoErrorMarker } from './shared/sso-errors'
export {
  SSO_ERROR_NO_EMAIL,
  SSO_ERROR_NOT_ROSTERED,
  SSO_ERROR_MARKERS,
  findSsoErrorMarker,
} from './shared/sso-errors'

// Customer context
export type {
  CustomerId,
  ContactId,
  LeadSourceId,
  AccountId,
  Customer,
  Contact,
  LeadSource,
} from './customer/index'
export {
  toCustomerId,
  toContactId,
  toLeadSourceId,
  toAccountId,
  hasPrimaryContact,
} from './customer/index'

// Schedule context
export type {
  CrewMemberId,
  VehicleId,
  AvailabilityId,
  CrewMember,
  Vehicle,
  Availability,
  CrewRole,
} from './schedule/index'
export { toCrewMemberId, toVehicleId, toAvailabilityId } from './schedule/index'

// Inventory context
export type {
  InventoryRoomId,
  InventoryItemId,
  InventoryRoom,
  InventoryItem,
  ItemCondition,
} from './inventory/index'
export { toInventoryRoomId, toInventoryItemId, roomTotalValue } from './inventory/index'

// Dispatch context
export type { MoveId, StopId, Move, Stop, MoveStatus, StopType } from './dispatch/index'
export { toMoveId, toStopId, MOVE_STATUSES, canTransition, canDispatch } from './dispatch/index'

// Quoting context
export type {
  QuoteId,
  QuoteLineItemId,
  RateTableId,
  RateId,
  Quote,
  QuoteLineItem,
  RateTable,
  Rate,
  QuoteStatus,
} from './quoting/index'
export {
  toQuoteId,
  toQuoteLineItemId,
  toRateTableId,
  toRateId,
  isQuoteValid,
  canFinalizeQuote,
  calculateQuoteTotal,
} from './quoting/index'

// Rating context
export type {
  TariffCode,
  TariffVersionId,
  RatingInput,
  RatedLineItem,
  RatingResult,
  MileageEstimate,
  MileageEstimator,
  Tariff400ngData,
  ServiceAreaRates,
} from './rating/index'
export {
  toTariffCode,
  toTariffVersionId,
  createZip3CentroidEstimator,
  haversineMiles,
  RATE_400NG,
  MIN_BILLABLE_WEIGHT_LBS,
  SHORTHAUL_THRESHOLD_MILES,
  rateCycleFor,
  billedWeight,
  cwt,
  invdLHS,
  fuelSurcharge,
  fscPercentForDieselPrice,
  rate400ng,
} from './rating/index'

// Billing context
export type {
  InvoiceId,
  PaymentId,
  Invoice,
  Payment,
  InvoiceStatus,
  PaymentMethod,
} from './billing/index'
export { toInvoiceId, toPaymentId, calculateInvoiceBalance, canVoidInvoice } from './billing/index'

// Billing — automation plans + usage statements (the billable-action meter)
export type {
  AutomationPlanCode,
  AutomationPlanTerms,
  AutomationPlanCatalogEntry,
  AutomationPlanPeriod,
} from './billing/automation-plans'
export {
  AUTOMATION_PLAN_CODES,
  AUTOMATION_PLAN_CATALOG,
  RENEWAL_ESCALATOR_RATE,
  isAutomationPlanCode,
  escalatePlanTerms,
  isIsoDate,
  addDays,
  addMonths,
  daysBetween,
  planInEffect,
  termEndFor,
  validatePlanChange,
} from './billing/automation-plans'
export type {
  StatementWindow,
  StatementInput,
  UsageStatementLines,
} from './billing/usage-statement'
export {
  isPeriodMonth,
  previousPeriodMonth,
  statementWindow,
  closeMonthlyStatement,
  projectTermUsage,
} from './billing/usage-statement'

// Document context
export type {
  DocumentId,
  Document,
  DocumentStatus,
  DocumentVariant,
  DocumentVariantKind,
  DocumentVariantStatus,
} from './document/index'
export { toDocumentId } from './document/index'

// Messaging context
export type {
  MessageId,
  RingCentralConnectionId,
  SubscriptionId,
  SmsThreadId,
  MessageDirection,
  MessageSource,
  MessageStatus,
  ForwardStatus,
  PhoneNumber,
  MessageContent,
  Message,
  NormalizedMessage,
  RcDirection,
  ThreadEntryInput,
  ThreadPhonePair,
  V1MessageInput,
  SmsKeyword,
} from './messaging/index'
export {
  toMessageId,
  toRingCentralConnectionId,
  toSubscriptionId,
  toSmsThreadId,
  MESSAGE_STATUSES,
  FORWARD_STATUSES,
  isValidE164,
  toPhoneNumber,
  dedupeKey,
  isSms,
  normalizeThreadEntry,
  normalizeV1Message,
  canForward,
  canTransitionForward,
  deriveMessageStatus,
  isWebhookValidationHandshake,
  VALIDATION_TOKEN_HEADER,
  classifySmsKeyword,
  SMS_OPT_OUT_KEYWORDS,
  SMS_OPT_IN_KEYWORDS,
} from './messaging/index'

// Chat context (per-move internal chat)
export type {
  ChatEntityType,
  ChatRoomRef,
  ChatScope,
  RecipientInput,
  ChatBodySegment,
  ChatAttachmentInput,
} from './chat/index'
export {
  CHAT_ENTITY_TYPES,
  MAX_CHAT_BODY_LENGTH,
  DRIVER_ROLE,
  parseChatRoomRef,
  validateChatBody,
  isValidClientMessageId,
  parseMentions,
  resolveChatScope,
  resolveRecipients,
  chatPushContent,
  driverChatPushContent,
  driverRoomAccess,
  isMappedDriver,
  splitMentions,
  formatMentionToken,
  MAX_CHAT_ATTACHMENTS,
  MAX_CHAT_ATTACHMENT_BYTES,
  CHAT_ATTACHMENT_TYPES,
  CHAT_ATTACHMENT_ACCEPT,
  validateChatMessageBody,
  validateChatAttachment,
  chatAttachmentMimeType,
  chatAttachmentKind,
  chatAttachmentHasPreview,
  attachmentPlaceholder,
} from './chat/index'

// Support context (tenant user ↔ platform operator threads)
export type {
  SupportThreadStatus,
  SupportAuthorKind,
  SupportContext,
  AlertDecisionInput,
  SupportDraftStatus,
  SupportWorkItemKind,
  SupportSeverity,
} from './support/index'
export {
  SUPPORT_THREAD_STATUSES,
  SUPPORT_AUTHOR_KINDS,
  MAX_SUPPORT_SUBJECT_LENGTH,
  MAX_SUPPORT_BODY_LENGTH,
  OPERATOR_ALERT_INTERVAL_MS,
  isSupportThreadStatus,
  statusAfterMessage,
  validateSupportSubject,
  validateSupportBody,
  subjectFromBody,
  shouldAlertOperator,
  sanitizeSupportContext,
  SUPPORT_DRAFT_STATUSES,
  SUPPORT_WORK_ITEM_KINDS,
  SUPPORT_SEVERITIES,
  TRIAGE_STALE_AFTER_MS,
  isSupportDraftStatus,
  effectiveDraftStatus,
  isDraftInFlight,
  redactContactDetails,
} from './support/index'

// Payments context (online payments through Stripe Connect)
export type { PaymentAccountStatus, PaymentAccountFlags, PlatformFee } from './payments/index'
export {
  PAYMENT_ACCOUNT_STATUSES,
  MAX_PLATFORM_FEE_BPS,
  MAX_PLATFORM_FEE_FLAT_CENTS,
  paymentAccountStatus,
  validatePlatformFee,
  applicationFeeCents,
  isStripeAccountId,
} from './payments/index'

// Labor context (driver-private cash-labor crews)
export type {
  CrewInput,
  NormalizedCrew,
  PackerInput,
  NormalizedPacker,
  NormalizedRating,
  LaborCountry,
  ServiceAreaInput,
  NormalizedServiceArea,
  LocationQuery,
  GeoPoint,
  RankableCrew,
  ExportCrew,
  ExportPacker,
  ActivityLaborCrewInput,
  NormalizedActivityLaborCrew,
} from './labor/index'
export {
  normalizePhoneNumber,
  formatPhoneNumber,
  foldKey,
  MAX_CREW_NAME_LENGTH,
  MAX_NICKNAME_LENGTH,
  validateCrew,
  normalizeNickname,
  validatePacker,
  MAX_RATING_COMMENT_LENGTH,
  validateRating,
  aggregateRating,
  US_STATES,
  CA_PROVINCES,
  countryOfRegion,
  MAX_SERVICE_AREAS,
  validateServiceAreas,
  MAX_ACTIVITY_CREWS,
  validateActivityLabor,
  MAX_CREW_MEMBERS,
  LABOR_ACTIVITY_TYPE_CODES,
  isLaborActivityType,
  isTripConfirmTransition,
  packLoadActivities,
  validateActivityMembers,
  parseLocationQuery,
  rankCrewsByDistance,
  crewsToVCard,
  GOOGLE_CONTACTS_CSV_HEADERS,
  crewsToGoogleContactsCsv,
} from './labor/index'

// Tasks (driver To Do, computed from state — plans/todo/task-queue-and-activity-feed.md)
export type {
  DriverTaskRuleId,
  TaskActSource,
  TaskAct,
  OfferedTrip,
  DriverTaskFacts,
  TaskTarget,
  TaskSpec,
  TaskBucket,
} from './tasks/index'
export {
  DRIVER_TASK_RULES,
  DRIVER_TASK_RULE_LABELS,
  isDriverTaskRuleId,
  BOL_ACT_CODES,
  WEIGHT_TICKET_ACT_CODES,
  BOL_DOCUMENT_TYPE,
  WEIGHT_TICKET_DOCUMENT_TYPE,
  DRIVER_ETA_ACTIVITY_CODES,
  DRIVER_WINDOW_ONLY_ACTIVITY_CODES,
  DEFAULT_ETA_LEAD_DAYS,
  ETA_LEAD_DAYS_MIN,
  ETA_LEAD_DAYS_MAX,
  taskKey,
  taskBucket,
  evaluateDriverTasks,
} from './tasks/index'

// Driver "paperwork submitted" (plans/*-driver-paperwork-submitted.md)
export type {
  PaperworkMethod,
  PaperworkStatus,
  PaperworkAssigneeKind,
  PaperworkAssignee,
  PaperworkOrderPeople,
  PaperworkSubmissionSummary,
} from './paperwork/index'
export {
  PAPERWORK_METHODS,
  PAPERWORK_STATUSES,
  PAPERWORK_RESUBMIT_AFTER_MS,
  PAPERWORK_PENDING_STALE_MS,
  isPaperworkMethod,
  toSalesmanCode,
  choosePaperworkAssignees,
  paperworkSubmitBlocker,
} from './paperwork/index'

// Driver order memos (plans/*-driver-order-memos.md)
export type {
  DriverMemoRecipientRole,
  DriverMemoStatus,
  DriverMemoOrderPeople,
  DriverMemoRecipient,
  DriverMemoTextBlocker,
} from './driver-memos/index'
export {
  DRIVER_MEMO_RECIPIENTS,
  DRIVER_MEMO_RECIPIENT_LABELS,
  DRIVER_MEMO_STATUSES,
  DRIVER_MEMO_SUBJECT_MAX,
  DRIVER_MEMO_TEXT_MAX,
  isDriverMemoRecipient,
  memoRecipientsFromOrder,
  resolveMemoRecipient,
  driverMemoSubject,
  driverMemoTextBlocker,
  isMemoAcknowledged,
} from './driver-memos/index'

// Driver Approvals tab (plans/*-driver-approvals-tab.md)
export type {
  OrderServicesSource,
  OrderServiceSource,
  ThirdPartyOrderSource,
  OrderCrateSource,
  CrateSizeSource,
  OrderApprovals,
  ApprovalLine,
  ApprovalCrate,
  ApprovalStatus,
  ThirdPartyGroup,
} from './approvals/index'
export {
  APPROVAL_STATUSES,
  buildOrderApprovals,
  approvalWhere,
  formatCrateSize,
  tidyOfficeText,
} from './approvals/index'

// Task predicates + the fact catalog (task queue Phase 3c-2)
export type {
  TaskPredicate,
  TaskPredicateRule,
  TaskPredicateOp,
  TaskPredicateResult,
  TaskFactValue,
} from './tasks/predicate'
export {
  TASK_PREDICATE_OPS,
  TASK_PREDICATE_LIMITS,
  evaluateTaskPredicate,
  taskPredicatePaths,
  canonicalJson,
} from './tasks/predicate'
export type {
  OrderMilestone,
  SiblingTaskStatus,
  TaskFactType,
  TaskFactSource,
  TaskFactSpec,
  TaskPredicateValidation,
  OrderFacts,
  CloudOrderFacts,
  TaskFactSources,
} from './tasks/facts'
export {
  ORDER_MILESTONES,
  SIBLING_TASK_STATUSES,
  TASK_FACT_CATALOG,
  TASK_FACT_OPS,
  lookupTaskFact,
  needsOrderFacts,
  validateTaskPredicate,
  deriveOrderFacts,
  taskFactResolver,
} from './tasks/facts'

// Driver trip accept / decline (plans/*/driver-trip-accept-decline.md)
export type {
  TripResponseKind,
  TripResponseStatus,
  TripResponseTrip,
  TripResponseSummary,
  TripResponseBlocker,
} from './trip-response/index'
export {
  TRIP_RESPONSE_KINDS,
  TRIP_RESPONSE_STATUSES,
  TRIP_STATUS_OFFERED,
  TRIP_STATUS_ACCEPTED,
  TRIP_RESPONSE_TEXT_MAX,
  isTripResponseKind,
  tripResponseBlocker,
  latestResponse,
  isTripResponseStale,
} from './trip-response/index'

// Notifications (Activity feed type registry — plans/todo/task-queue-and-activity-feed.md)
export type {
  NotificationChannel,
  NotificationType,
  NotificationTypeInfo,
} from './notifications/index'
export {
  NOTIFICATION_CHANNELS,
  NOTIFICATION_TYPES,
  NOTIFICATION_TYPE_INFO,
  isNotificationType,
  isNotificationChannel,
  effectiveChannel,
  channelWrites,
} from './notifications/index'

// Warehouse map: layout format, expansion and drawing (plans/in-progress/warehouse-map.md).
export * from './warehouse-map'
