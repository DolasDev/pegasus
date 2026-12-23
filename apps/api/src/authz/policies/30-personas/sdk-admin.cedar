// sdk_admin: the one role for everything the SDK / CLI publishes. It holds
// every action workflow_developer and integration_publisher hold, plus
// ReadFeedbackForms (needed by `feedback-form pull`) and ReadSigningRecord
// (needed by `documents signing-record`; a signed copy is customer data).
// Those two narrower roles
// stay, so existing keys keep working. authz.test.ts fails if either of them
// gains an action this role lacks, so grant new SDK actions here as well.
//
// It holds no other runtime-only action: it can write workflow secrets but not read
// them back, and it cannot send texts or emails, or edit orders, directly.
// It is still a powerful key: it can upload workflow code, which then runs
// with workflow_runtime's access.
permit (
  principal in Pegasus::Group::"sdk_admin",
  action in [
    Pegasus::Action::"ReadWorkflow",
    Pegasus::Action::"UploadWorkflow",
    Pegasus::Action::"RunWorkflow",
    Pegasus::Action::"ManageWorkflowTriggers",
    Pegasus::Action::"CancelWorkflowExecution",
    Pegasus::Action::"RetryWorkflowExecution",
    Pegasus::Action::"SignalWorkflowExecution",
    Pegasus::Action::"QueryWorkflowExecution",
    Pegasus::Action::"TerminateWorkflowExecution",
    Pegasus::Action::"ManageEventTypes",
    Pegasus::Action::"ManageWorkflowSecrets",
    Pegasus::Action::"ManageWorkflowConfigs",
    Pegasus::Action::"ManageIngress",
    Pegasus::Action::"ManageFeedbackForms",
    Pegasus::Action::"ReadFeedbackForms",
    Pegasus::Action::"ReadSigningRecord",
    Pegasus::Action::"ReadTaskDefinition",
    Pegasus::Action::"ManageTaskDefinitions",
    Pegasus::Action::"ReadReportingDataset",
    Pegasus::Action::"ReadIntegrationConfig",
    Pegasus::Action::"PublishIntegrationConfig",
    Pegasus::Action::"ReadWarehouseMap",
    Pegasus::Action::"PublishWarehouseLayout"
  ],
  resource
);
