import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import * as cdk from 'aws-cdk-lib'
import { Template, Match } from 'aws-cdk-lib/assertions'
import * as ec2 from 'aws-cdk-lib/aws-ec2'
import * as s3 from 'aws-cdk-lib/aws-s3'
import * as lambda from 'aws-cdk-lib/aws-lambda'
import {
  ApiStack,
  ASSISTANT_KIMI_K3_1,
  ASSISTANT_NOVA_2_LITE,
  ASSISTANT_OPUS_5,
  resolveAssistantModels,
} from '../api-stack'
import { CognitoStack } from '../cognito-stack'

function synthApiStack() {
  const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } })
  const apiStack = new ApiStack(app, 'TestApi')
  return Template.fromStack(apiStack)
}

function synthApiStackWithDocuments() {
  const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } })
  // Documents bucket lives in a sibling stack so the IAM policy edges become
  // cross-stack references — exactly how production wires DocumentsStack.
  const docsStack = new cdk.Stack(app, 'TestDocs', {
    env: { account: '111111111111', region: 'us-east-1' },
  })
  const bucket = new s3.Bucket(docsStack, 'DocsBucket', { bucketName: 'pegasus-test-docs' })
  const apiStack = new ApiStack(app, 'TestApiWithDocs', {
    env: { account: '111111111111', region: 'us-east-1' },
    documentsBucket: bucket,
  })
  return Template.fromStack(apiStack)
}

// Synth with `cognitoStackName` set so the conditional cognito-idp IAM block
// in api-stack.ts:269-286 actually fires. The pegasus-{env}-cognito stack
// name doesn't have to exist as a real construct — api-stack only uses it as
// a string prefix for `cdk.Fn.importValue` lookups, which CFN resolves at
// deploy time, not synth time.
function synthApiStackWithCognito() {
  const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } })
  const apiStack = new ApiStack(app, 'TestApiWithCognito', {
    env: { account: '111111111111', region: 'us-east-1' },
    cognitoStackName: 'TestCognitoStack',
  })
  return Template.fromStack(apiStack)
}

describe('ApiStack — Lambda function', () => {
  it('creates the expected Lambda functions (HTTP API + AVP store-count + AVP policy reconciler + tariff fuel-surcharge update + tariff coverage-check + RingCentral token-refresh/sync/renew/capture/forward/buffer-purge/metrics + usage-statement close + push forward + Trigger invoker)', () => {
    // HTTP API handler + AvpStoreCountFunction + SyncAvpPoliciesFunction +
    // TariffFscUpdateFunction + TariffCheckFunction + RingCentralTokenRefreshFunction +
    // RingCentralSyncFunction + RingCentralRenewFunction +
    // RingCentralCaptureFunction + RingCentralForwardFunction +
    // RingCentralBufferPurgeFunction + RingCentralMetricsFunction +
    // UsageStatementCloseFunction + PushForwardFunction + the CDK Triggers
    // framework's invoker Lambda.
    const template = synthApiStack()
    // …plus the streaming AssistantFunction.
    template.resourceCountIs('AWS::Lambda::Function', 16)
  })

  it('uses Node.js 20.x runtime', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::Lambda::Function', {
      Runtime: 'nodejs24.x',
    })
  })

  it('configures 512 MB memory', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::Lambda::Function', {
      MemorySize: 512,
    })
  })

  it('configures a 29-second timeout', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::Lambda::Function', {
      Timeout: 29,
    })
  })

  it('enables active X-Ray tracing on the API Lambda', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::Lambda::Function', {
      MemorySize: 512,
      Timeout: 29,
      TracingConfig: { Mode: 'Active' },
    })
  })

  it('sets NODE_ENV to production', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: {
        Variables: Match.objectLike({
          NODE_ENV: 'production',
        }),
      },
    })
  })

  it('passes the api functions the DB secret NAME, never its value', () => {
    const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [], env: 'staging' } })
    const template = Template.fromStack(
      new ApiStack(app, 'TestApi', {
        workflowBrokerSecretArn:
          'arn:aws:secretsmanager:us-east-1:111111111111:secret:pegasus/staging/workflow-broker-secret-AbCdEf',
      }),
    )
    const fns = template.findResources('AWS::Lambda::Function')
    const apiFns = Object.entries(fns).filter(([id]) =>
      /^(Api|Assistant)Function[A-F0-9]{8}$/.test(id),
    )
    expect(apiFns).toHaveLength(2)
    for (const [id, fn] of apiFns) {
      const vars = fn.Properties?.Environment?.Variables ?? {}
      expect(vars, id).toMatchObject({
        DATABASE_URL_SECRET_ID: 'pegasus/staging/database-url',
        WORKFLOW_BROKER_SECRET_SECRET_ID: 'pegasus/staging/workflow-broker-secret',
      })
      expect(vars, id).not.toHaveProperty('DATABASE_URL')
      expect(vars, id).not.toHaveProperty('WORKFLOW_BROKER_SECRET')
      expect(JSON.stringify(vars), id).not.toContain('resolve:secretsmanager')
    }
    // The shared role may read both secrets at runtime.
    const roleRef = (apiFns[0]![1].Properties?.Role as { 'Fn::GetAtt'?: string[] })[
      'Fn::GetAtt'
    ]?.[0]
    const docs = JSON.stringify(
      Object.values(template.findResources('AWS::IAM::Policy')).filter((pol) =>
        JSON.stringify(pol.Properties?.Roles ?? []).includes(String(roleRef)),
      ),
    )
    expect(docs).toContain('secret:pegasus/staging/database-url')
    expect(docs).toContain('secret:pegasus/staging/workflow-broker-secret-AbCdEf')
  })

  it('does not place the Lambda in a VPC', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::Lambda::Function', {
      VpcConfig: Match.absent(),
    })
  })

  it('sets COGNITO_MOBILE_CLIENT_ID environment variable (per D-07)', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: {
        Variables: Match.objectLike({
          COGNITO_MOBILE_CLIENT_ID: Match.anyValue(),
        }),
      },
    })
  })

  // Cloud identity I4: the desktop client id is imported from the cognito stack's
  // explicit DesktopAppClientRefExport — a name chosen in cognito-stack.ts, so it
  // can't drift the way the CDK auto-generated export ids did.
  it('imports COGNITO_DESKTOP_CLIENT_ID from the pinned desktop client export', () => {
    const template = synthApiStackWithCognito()
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: {
        Variables: Match.objectLike({
          COGNITO_DESKTOP_CLIENT_ID: {
            'Fn::ImportValue': 'TestCognitoStack:DesktopAppClientRefExport',
          },
        }),
      },
    })
  })

  // Fn::ImportValue resolves by export NAME at deploy time, so a typo synthesizes
  // fine and only fails the CloudFormation deploy. Pin every import against the
  // real CognitoStack's exports.
  it('every Cognito import names an export the CognitoStack actually publishes', () => {
    const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } })
    const cognito = Template.fromStack(new CognitoStack(app, 'TestCognitoStack'))
    const exported = new Set(
      Object.values(cognito.toJSON()['Outputs'] as Record<string, { Export?: { Name?: unknown } }>)
        .map((o) => o.Export?.Name)
        .filter((n): n is string => typeof n === 'string'),
    )
    const imports = new Set(
      [
        ...JSON.stringify(synthApiStackWithCognito().toJSON()).matchAll(
          /"Fn::ImportValue":"(TestCognitoStack:[^"]+)"/g,
        ),
      ].map((m) => m[1]!),
    )
    expect(imports.size).toBeGreaterThan(0)
    expect([...imports].filter((i) => !exported.has(i))).toEqual([])
  })

  it('sets COGNITO_HOSTED_UI_DOMAIN environment variable for mobile SSO', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: {
        Variables: Match.objectLike({
          COGNITO_HOSTED_UI_DOMAIN: Match.anyValue(),
        }),
      },
    })
  })

  it('declares WIREGUARD_HUB_PUBLIC_KEY + WIREGUARD_HUB_ENDPOINT (empty when not wired)', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: {
        Variables: Match.objectLike({
          WIREGUARD_HUB_PUBLIC_KEY: Match.anyValue(),
          WIREGUARD_HUB_ENDPOINT: Match.anyValue(),
        }),
      },
    })
  })
})

describe('ApiStack — IAM permissions', () => {
  it('grants sm:GetSecretValue on the Neon database secret', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: Match.arrayWith(['secretsmanager:GetSecretValue']),
            Effect: 'Allow',
          }),
        ]),
      },
    })
  })

  // pegII calls carry cloud-issued tokens only; the retired hub service-user
  // credential secrets (pegasus/<env>/pegii/*) must no longer be readable.
  it('grants no access to the retired pegII credential prefix', () => {
    const template = synthApiStack()
    const policies = template.findResources('AWS::IAM::Policy')
    expect(JSON.stringify(policies)).not.toMatch(/:secret:pegasus\/[a-z]+\/pegii\//)
  })

  // Regression: the AWS-RunShellScript document is AWS-managed and its ARN
  // has an empty account portion. Templating in `this.account` here makes the
  // policy resource never match, and SendCommand fails closed at runtime.
  it('grants ssm:SendCommand on AWS-RunShellScript with an empty-account ARN', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: 'ssm:SendCommand',
            Effect: 'Allow',
            Resource: {
              'Fn::Join': [
                '',
                Match.arrayWith([
                  'arn:aws:ssm:',
                  Match.objectLike({ Ref: 'AWS::Region' }),
                  '::document/AWS-RunShellScript',
                ]),
              ],
            },
          }),
        ]),
      },
    })
  })

  // Regression: ssm:resourceTag/* conditions evaluate per-resource. AWS-managed
  // documents don't carry customer tags, so combining the document and the
  // instance scope in one statement under a tag condition filters the whole
  // statement out for the document resource, and SendCommand fails closed.
  // The document statement must be unconditional; the tag condition belongs
  // only on the instance statement.
  it('does not gate the AWS-RunShellScript ssm:SendCommand statement on a resource tag', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: 'ssm:SendCommand',
            Effect: 'Allow',
            Resource: {
              'Fn::Join': [
                '',
                Match.arrayWith([
                  'arn:aws:ssm:',
                  Match.objectLike({ Ref: 'AWS::Region' }),
                  '::document/AWS-RunShellScript',
                ]),
              ],
            },
            Condition: Match.absent(),
          }),
        ]),
      },
    })
  })
})

describe('ApiStack — HTTP API Gateway', () => {
  it('creates exactly one HTTP API', () => {
    const template = synthApiStack()
    template.resourceCountIs('AWS::ApiGatewayV2::Api', 1)
  })

  it('names the API correctly', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::ApiGatewayV2::Api', {
      Name: 'Pegasus Move Management API',
      ProtocolType: 'HTTP',
    })
  })

  it('configures CORS to allow all origins by default (dev — no corsAllowedOrigins prop)', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::ApiGatewayV2::Api', {
      CorsConfiguration: Match.objectLike({
        AllowOrigins: Match.arrayWith(['*']),
      }),
    })
  })

  it('restricts CORS to the provided allowlist and mirrors it into the Lambda env', () => {
    const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } })
    const apiStack = new ApiStack(app, 'TestApiWithCors', {
      corsAllowedOrigins: ['https://pegasus.dolas.dev', 'https://admin.pegasus.dolas.dev'],
    })
    const template = Template.fromStack(apiStack)

    template.hasResourceProperties('AWS::ApiGatewayV2::Api', {
      CorsConfiguration: Match.objectLike({
        AllowOrigins: ['https://pegasus.dolas.dev', 'https://admin.pegasus.dolas.dev'],
      }),
    })

    // The Hono layer reads the same allowlist from CORS_ALLOWED_ORIGINS.
    template.hasResourceProperties('AWS::Lambda::Function', {
      Handler: 'index.handler',
      Environment: Match.objectLike({
        Variables: Match.objectLike({
          CORS_ALLOWED_ORIGINS: 'https://pegasus.dolas.dev,https://admin.pegasus.dolas.dev',
        }),
      }),
    })
  })

  it('applies default-route throttling on the $default stage', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::ApiGatewayV2::Stage', {
      StageName: '$default',
      DefaultRouteSettings: Match.objectLike({
        ThrottlingRateLimit: 25,
        ThrottlingBurstLimit: 50,
      }),
    })
  })

  it('enables access logging on the $default stage with integration latency', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::ApiGatewayV2::Stage', {
      StageName: '$default',
      AccessLogSettings: {
        DestinationArn: Match.anyValue(),
        // Format is a JSON string; assert the two latency fields the latency
        // investigation depends on are present.
        Format: Match.stringLikeRegexp('.*integrationLatency.*'),
      },
    })
  })

  it('grants API Gateway write access to the access-log group', () => {
    const template = synthApiStack()
    // grantWrite to the apigateway service principal renders a CloudWatch Logs
    // resource policy scoped to the access-log group.
    template.hasResourceProperties('AWS::Logs::ResourcePolicy', {
      PolicyName: Match.stringLikeRegexp('.*ApiAccessLogGroupPolicy.*'),
    })
  })

  it('adds a catch-all proxy route', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
      RouteKey: 'ANY /{proxy+}',
    })
  })

  it('creates a Lambda integration for the proxy route', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::ApiGatewayV2::Integration', {
      IntegrationType: 'AWS_PROXY',
      PayloadFormatVersion: '2.0',
    })
  })
})

describe('ApiStack — CloudWatch log group', () => {
  it('creates a log group with one-month retention', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::Logs::LogGroup', {
      RetentionInDays: 30,
    })
  })
})

describe('ApiStack — Documents bucket wiring', () => {
  it('injects DOCUMENTS_BUCKET_NAME env var when a bucket is provided', () => {
    const template = synthApiStackWithDocuments()
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: {
        Variables: Match.objectLike({
          DOCUMENTS_BUCKET_NAME: Match.anyValue(),
        }),
      },
    })
  })

  it('grants the Lambda role s3:GetObject and s3:PutObject on the documents bucket', () => {
    const template = synthApiStackWithDocuments()
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: Match.arrayWith(['s3:GetObject*', 's3:PutObject']),
            Effect: 'Allow',
          }),
        ]),
      },
    })
  })

  it('grants s3:DeleteObject* on the documents bucket', () => {
    const template = synthApiStackWithDocuments()
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: 's3:DeleteObject*',
            Effect: 'Allow',
          }),
        ]),
      },
    })
  })

  it('does not inject DOCUMENTS_BUCKET_NAME when no bucket is provided', () => {
    const template = synthApiStack()
    // Confirm the env var key is absent from the Lambda function properties.
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: {
        Variables: Match.not(Match.objectLike({ DOCUMENTS_BUCKET_NAME: Match.anyValue() })),
      },
    })
  })
})

describe('ApiStack — CloudFormation Outputs', () => {
  it('exports the API URL', () => {
    const template = synthApiStack()
    template.hasOutput('ApiUrl', {
      Export: { Name: 'PegasusApiUrl' },
    })
  })
})

// ---------------------------------------------------------------------------
// AVP / Cognito IAM — regression suite for AVP per-tenant policy-store
// provisioning (`apps/api/src/lib/authz-provision.ts`,
// `POST /api/admin/tenants`).
//
// Between 2026-05-03 and 2026-05-06 four separate provisioning regressions
// reached staging, each manifesting as a generic `AUTHZ_ERROR` response and
// distinguishable only by reading CloudWatch:
//
//   - 5588b18: Lambda asset missing cedar.schema.json + policies/ (bundling).
//   - 46fb673: cognito-idp:DescribeUserPool not granted to the API role.
//   - cf36796: cognito-idp:ListUserPoolClients + DescribeUserPoolClient not granted.
//   - 02a2961: PutSchema racing CreatePolicyStore eventual consistency.
//
// This block pins the IAM permission sets that AVP requires from the *caller*
// when provisioning a new policy store. AVP itself is the SDK target, but
// `CreateIdentitySource` validates the attached Cognito User Pool by issuing
// a sequence of cognito-idp introspection calls under the caller's
// credentials — see
// https://docs.aws.amazon.com/verifiedpermissions/latest/userguide/identity-providers-cognito.html.
//
// What this catches:
//   - Someone tightening IAM and dropping a pinned action.
//   - A future api-stack refactor that breaks one of these statements.
//
// What this misses:
//   - AWS adding a new requirement we don't yet know about (see the live
//     integration test in plans/todo/avp-provisioning-regression-tests.md
//     item #3).
//   - Actual AVP runtime errors (eventual consistency, malformed schema, etc).
// ---------------------------------------------------------------------------

const AVP_PER_STORE_ACTIONS = [
  'verifiedpermissions:IsAuthorized',
  'verifiedpermissions:IsAuthorizedWithToken',
  'verifiedpermissions:BatchIsAuthorized',
  'verifiedpermissions:BatchIsAuthorizedWithToken',
  'verifiedpermissions:DeletePolicyStore',
  'verifiedpermissions:PutSchema',
  'verifiedpermissions:CreatePolicy',
  'verifiedpermissions:CreateIdentitySource',
] as const

const COGNITO_INTROSPECTION_ACTIONS = [
  // Direct calls from apps/api code paths.
  // Deliberately no AdminDisableUser/AdminEnableUser — see api-stack.ts's
  // comment at this grant: the API never calls them, since deactivating a
  // user in one tenant must not lock them out of every other tenant in the
  // shared Cognito user pool.
  'cognito-idp:AdminCreateUser',
  'cognito-idp:AdminResetUserPassword',
  'cognito-idp:AdminGetUser',
  // handlers/admin/cognito.ts: case-insensitive user lookup + email re-verify
  // before a password reset. Without ListUsers every invite 500s.
  'cognito-idp:ListUsers',
  'cognito-idp:AdminUpdateUserAttributes',
  'cognito-idp:CreateIdentityProvider',
  'cognito-idp:UpdateIdentityProvider',
  'cognito-idp:DeleteIdentityProvider',
  // handlers/sso.ts adds each newly registered IdP to the tenant app client's
  // SupportedIdentityProviders (and removes it on delete). Without this grant the
  // provider registers but no client may use it, and login dies at
  // /oauth2/idpresponse with a bare 400 and no error_description — the exact
  // undiagnosable failure that cost a prod debugging session on 2026-07-16.
  'cognito-idp:UpdateUserPoolClient',
  // Required indirectly by AVP CreateIdentitySource.
  'cognito-idp:DescribeUserPool',
  'cognito-idp:ListUserPoolClients',
  // DescribeUserPoolClient serves AVP and sso.ts both — the latter reads the client's
  // full config before every write, since UpdateUserPoolClient replaces it wholesale.
  'cognito-idp:DescribeUserPoolClient',
] as const

describe('ApiStack — AVP / Cognito IAM', () => {
  // ---------------- AVP per-store actions ----------------
  // One assertion per action so a missing entry names exactly which action
  // was dropped, instead of a vague "policy doesn't match" failure.
  for (const action of AVP_PER_STORE_ACTIONS) {
    it(`grants ${action} on policy-store ARNs`, () => {
      const template = synthApiStack()
      template.hasResourceProperties('AWS::IAM::Policy', {
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Action: Match.arrayWith([action]),
              Effect: 'Allow',
            }),
          ]),
        },
      })
    })
  }

  it('grants verifiedpermissions:CreatePolicyStore as an account-scoped action', () => {
    // CreatePolicyStore has no resource ARN (the store doesn't exist yet),
    // so it must be on its own statement against `*`. Splitting it from the
    // per-store statement was the correct shape from the original
    // foundation merge — this test pins it so a future "consolidate the IAM"
    // refactor doesn't accidentally re-merge the statements and break
    // CreatePolicyStore at runtime.
    const template = synthApiStack()
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: 'verifiedpermissions:CreatePolicyStore',
            Effect: 'Allow',
            Resource: '*',
          }),
        ]),
      },
    })
  })

  // ---------------- Cognito introspection actions ----------------
  // These only appear when cognitoStackName is supplied, so synth with the
  // helper that wires it up.
  for (const action of COGNITO_INTROSPECTION_ACTIONS) {
    it(`grants ${action} on the user pool when cognitoStackName is set`, () => {
      const template = synthApiStackWithCognito()
      template.hasResourceProperties('AWS::IAM::Policy', {
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Action: Match.arrayWith([action]),
              Effect: 'Allow',
            }),
          ]),
        },
      })
    })
  }

  it('does NOT emit the cognito-idp policy statement when cognitoStackName is absent', () => {
    // Confirms the conditional in api-stack.ts:269 still gates the block
    // correctly — the synth-without-cognito case (used by all other tests
    // and by CI runs that synthesise without a Cognito stack) must not
    // fail with a missing-import error.
    const template = synthApiStack()
    // None of the cognito-idp introspection actions should be present.
    for (const action of COGNITO_INTROSPECTION_ACTIONS) {
      template.hasResourceProperties('AWS::IAM::Policy', {
        PolicyDocument: {
          Statement: Match.not(
            Match.arrayWith([
              Match.objectLike({
                Action: Match.arrayWith([action]),
              }),
            ]),
          ),
        },
      })
    }
  })
})

// ---------------------------------------------------------------------------
// AVP policy-store count metric emitter — see plans/in-progress/
// authz-cedar-avp-followups.md item #9.
//
// Hourly Lambda + EventBridge schedule that publishes the count of tenants
// with a non-null policy_store_id to CloudWatch. The metric drives the
// MonitoringStack alarms for the AVP soft quota (~100 stores per Region per
// account). Pinned here because:
//   - the metric is NOT a CFN-tracked resource (it appears when published),
//     so a silent regression in this Lambda wouldn't show up at synth time
//     unless the Lambda construct itself disappears
//   - the IAM policy must scope cloudwatch:PutMetricData to the
//     `Pegasus/Authorization` namespace; tightening the role to `*` resource
//     without the namespace condition would let it write to any namespace,
//     defeating the blast-radius bound
// ---------------------------------------------------------------------------
describe('ApiStack — AVP store-count metric emitter', () => {
  it('creates the AVP store-count Lambda with 256 MB / 30s timeout', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::Lambda::Function', {
      MemorySize: 256,
      Timeout: 30,
    })
  })

  it('schedules the AVP store-count Lambda hourly via EventBridge', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::Events::Rule', {
      ScheduleExpression: 'rate(1 hour)',
      State: 'ENABLED',
    })
  })

  it('grants the API Lambda cloudwatch:PutMetricData scoped to Pegasus/Usage (meter backstop)', () => {
    const template = synthApiStack()
    // Unconditional: the meter is on in every environment, so a missing grant
    // would silently drop the only signal that billable usage went unrecorded.
    const apiRole = Object.entries(template.findResources('AWS::IAM::Role')).find(([id]) =>
      id.startsWith('ApiFunctionServiceRole'),
    )?.[0]
    expect(apiRole).toBeDefined()
    template.hasResourceProperties('AWS::IAM::Policy', {
      Roles: [{ Ref: apiRole }],
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: 'cloudwatch:PutMetricData',
            Effect: 'Allow',
            Resource: '*',
            Condition: { StringEquals: { 'cloudwatch:namespace': 'Pegasus/Usage' } },
          }),
        ]),
      },
    })
  })

  it('grants cloudwatch:PutMetricData scoped to the Pegasus/Authorization namespace', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: 'cloudwatch:PutMetricData',
            Effect: 'Allow',
            Resource: '*',
            Condition: {
              StringEquals: { 'cloudwatch:namespace': 'Pegasus/Authorization' },
            },
          }),
        ]),
      },
    })
  })
})

// ---------------------------------------------------------------------------
describe('ApiStack — tariff fuel-surcharge cron', () => {
  it('schedules the fuel-surcharge Lambda weekly via EventBridge', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::Events::Rule', {
      ScheduleExpression: 'rate(7 days)',
      State: 'ENABLED',
      Description: Match.stringLikeRegexp('fuel-surcharge refresh from EIA'),
    })
  })

  it('injects the EIA API-key secret name so the Lambda reads it at runtime', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: {
        Variables: Match.objectLike({ EIA_API_KEY_SECRET_NAME: 'pegasus/dev/eia-api-key' }),
      },
    })
  })

  it('grants cloudwatch:PutMetricData scoped to the Pegasus/Rating namespace', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: 'cloudwatch:PutMetricData',
            Effect: 'Allow',
            Resource: '*',
            Condition: {
              StringEquals: { 'cloudwatch:namespace': 'Pegasus/Rating' },
            },
          }),
        ]),
      },
    })
  })

  it('grants read on the EIA API-key secret (deploys before the secret exists)', () => {
    const template = synthApiStack()
    // The secret ARN is a Fn::Join object, so assert against the serialized
    // policies: some IAM policy grants GetSecretValue on the eia-api-key secret.
    const policies = JSON.stringify(template.findResources('AWS::IAM::Policy'))
    expect(policies).toContain('secretsmanager:GetSecretValue')
    expect(policies).toContain('pegasus/dev/eia-api-key')
  })
})

// ---------------------------------------------------------------------------
describe('ApiStack — tariff coverage-check cron', () => {
  it('schedules the coverage-check Lambda daily via EventBridge', () => {
    const template = synthApiStack()
    // rate(1 day) is unique among the stack's schedules, so match on it plus the
    // description (the FSC cron above uses rate(7 days), so no collision).
    template.hasResourceProperties('AWS::Events::Rule', {
      ScheduleExpression: 'rate(1 day)',
      State: 'ENABLED',
      Description: Match.stringLikeRegexp('coverage-staleness check'),
    })
  })

  it('grants cloudwatch:PutMetricData scoped to the Pegasus/Rating namespace', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: 'cloudwatch:PutMetricData',
            Effect: 'Allow',
            Resource: '*',
            Condition: {
              StringEquals: { 'cloudwatch:namespace': 'Pegasus/Rating' },
            },
          }),
        ]),
      },
    })
  })

  it('provisions a 256 MB / 30s DB-reading Lambda for the coverage check', () => {
    const template = synthApiStack()
    // Matches the shipped cron shape (FSC/AVP): 256/30, DATABASE_URL injected,
    // no VPC. Not unique on its own, but paired with the daily schedule + the
    // Pegasus/Rating grant above it pins the coverage cron's function config.
    template.hasResourceProperties('AWS::Lambda::Function', {
      MemorySize: 256,
      Timeout: 30,
      Environment: {
        Variables: Match.objectLike({ DATABASE_URL: Match.anyValue() }),
      },
    })
  })
})

// ---------------------------------------------------------------------------
describe('ApiStack — RingCentral credential health-check cron', () => {
  it('schedules the credential health-check Lambda every 30 minutes', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::Events::Rule', {
      ScheduleExpression: 'rate(30 minutes)',
      State: 'ENABLED',
      Description: 'Health-checks RingCentral connection credentials.',
    })
  })

  it('schedules the reconciliation-sync Lambda every 15 minutes', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::Events::Rule', {
      ScheduleExpression: 'rate(15 minutes)',
      State: 'ENABLED',
      Description: 'RingCentral reconciliation sync (dual-store SMS capture).',
    })
  })

  it('schedules the subscription-renewal Lambda hourly', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::Events::Rule', {
      ScheduleExpression: 'rate(1 hour)',
      State: 'ENABLED',
      Description: 'Ensures RingCentral webhook subscriptions stay alive.',
    })
  })

  it('schedules the on-prem forwarder Lambda every 5 minutes', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::Events::Rule', {
      ScheduleExpression: 'rate(5 minutes)',
      State: 'ENABLED',
      Description: 'Forwards captured RingCentral SMS to the on-prem SQL Server.',
    })
  })

  it('schedules the buffer-purge Lambda every 6 hours', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::Events::Rule', {
      ScheduleExpression: 'rate(6 hours)',
      State: 'ENABLED',
      Description: 'Purges forwarded RingCentral SMS bodies + old tombstones from Neon.',
    })
  })

  it('schedules the usage-statement close daily (a rate: self-healing, not a month-end cron)', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::Events::Rule', {
      ScheduleExpression: 'rate(1 day)',
      State: 'ENABLED',
      Description: 'Closes monthly usage statements (billable automated actions) per tenant.',
    })
    template.hasResourceProperties('AWS::Lambda::Function', {
      Handler: 'index.handler',
      Environment: { Variables: Match.objectLike({ DATABASE_URL: Match.anyValue() }) },
      LoggingConfig: Match.objectLike({
        LogGroup: { Ref: Match.stringLikeRegexp('^UsageStatementCloseLogGroup') },
      }),
    })
  })

  it('schedules the health-metrics emitter every 15 minutes with a scoped PutMetricData grant', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::Events::Rule', {
      ScheduleExpression: 'rate(15 minutes)',
      State: 'ENABLED',
      Description: 'Emits RingCentral capture-health gauges (Pegasus/RingCentral).',
    })
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: 'cloudwatch:PutMetricData',
            Condition: { StringEquals: { 'cloudwatch:namespace': 'Pegasus/RingCentral' } },
          }),
        ]),
      },
    })
  })

  it('creates the capture queue + DLQ with a redrive policy', () => {
    const template = synthApiStack()
    // Two RingCentral SQS queues (capture + its DLQ).
    template.resourceCountIs('AWS::SQS::Queue', 2)
    template.hasResourceProperties('AWS::SQS::Queue', {
      RedrivePolicy: Match.objectLike({ maxReceiveCount: 5 }),
    })
  })

  it('wires the capture queue as an event source for the worker (partial batch failures)', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::Lambda::EventSourceMapping', {
      FunctionResponseTypes: ['ReportBatchItemFailures'],
    })
  })

  it('grants Secrets Manager read/write scoped to the ringcentral name prefix', () => {
    const template = synthApiStack()
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: Match.arrayWith([
              'secretsmanager:CreateSecret',
              'secretsmanager:PutSecretValue',
              'secretsmanager:GetSecretValue',
            ]),
            Effect: 'Allow',
            // Resource is an Fn::Join embedding region/account refs and ending
            // in the ringcentral name-prefix wildcard.
            Resource: {
              'Fn::Join': ['', Match.arrayWith([Match.stringLikeRegexp('ringcentral/\\*')])],
            },
          }),
        ]),
      },
    })
  })
})

describe('ApiStack — RingCentral master switch (ringcentralEnabled)', () => {
  function synthEnabled() {
    const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } })
    const apiStack = new ApiStack(app, 'TestApiRcEnabled', {
      env: { account: '111111111111', region: 'us-east-1' },
      ringcentralEnabled: true,
    })
    return Template.fromStack(apiStack)
  }

  it('leaves RINGCENTRAL_ENABLED unset on every Lambda by default (inert)', () => {
    const template = synthApiStack()
    const fns = template.findResources('AWS::Lambda::Function')
    const withFlag = Object.values(fns).filter(
      (fn) => fn.Properties?.Environment?.Variables?.RINGCENTRAL_ENABLED !== undefined,
    )
    if (withFlag.length !== 0) {
      throw new Error(`expected no Lambda to carry RINGCENTRAL_ENABLED, found ${withFlag.length}`)
    }
  })

  it('sets RINGCENTRAL_ENABLED=true on the api + cron Lambdas when enabled', () => {
    const template = synthEnabled()
    const fns = template.findResources('AWS::Lambda::Function')
    const enabled = Object.values(fns).filter(
      (fn) => fn.Properties?.Environment?.Variables?.RINGCENTRAL_ENABLED === 'true',
    )
    // api Lambda + its assistant twin + capture/sync/renew/token-refresh crons = 6.
    if (enabled.length !== 6) {
      throw new Error(`expected 6 Lambdas with RINGCENTRAL_ENABLED=true, found ${enabled.length}`)
    }
  })

  it('gives every RingCentral Lambda the shared-token KMS key id + encrypt/decrypt grant', () => {
    // A RingCentral caller without the key silently falls back to minting its
    // own token per container — the session churn that evicted the legacy
    // desktop's token (401 OAU-213). So every RINGCENTRAL_ENABLED Lambda must
    // carry WORKFLOW_TOKEN_KMS_KEY_ID AND a role policy allowing kms:Encrypt +
    // kms:Decrypt.
    const template = synthEnabled()
    const fns = template.findResources('AWS::Lambda::Function')
    const policies = Object.values(template.findResources('AWS::IAM::Policy'))
    const rcFns = Object.entries(fns).filter(
      ([, fn]) => fn.Properties?.Environment?.Variables?.RINGCENTRAL_ENABLED === 'true',
    )
    expect(rcFns).toHaveLength(6)

    // The grant must be on THIS key — some roles hold KMS actions on other keys.
    const [keyId] = Object.entries(template.findResources('AWS::KMS::Key')).find(([, k]) =>
      String(k.Properties?.Description).startsWith('Encrypts per-workflow runtime'),
    )!
    type Stmt = { Action: string | string[]; Resource?: unknown }
    const onKey = (s: Stmt) => JSON.stringify(s.Resource ?? null).includes(`"${keyId}"`)
    const actionsOf = (s: Stmt) => (Array.isArray(s.Action) ? s.Action : [s.Action])
    for (const [id, fn] of rcFns) {
      expect(fn.Properties.Environment.Variables.WORKFLOW_TOKEN_KMS_KEY_ID, id).toEqual({
        Ref: keyId,
      })
      const roleId = fn.Properties.Role['Fn::GetAtt'][0]
      const actions = policies
        .filter((p) =>
          (p.Properties.Roles as Array<{ Ref?: string }>).some((r) => r.Ref === roleId),
        )
        .flatMap((p) => p.Properties.PolicyDocument.Statement as Stmt[])
        .filter(onKey)
        .flatMap(actionsOf)
      expect(actions, id).toEqual(expect.arrayContaining(['kms:Encrypt', 'kms:Decrypt']))
    }
  })

  it('sets RINGCENTRAL_WEBHOOK_URL (own API endpoint) only on the renew cron', () => {
    const template = synthEnabled()
    // Exactly one Lambda — the renewal cron — registers the subscription, so it
    // is the only one that needs the public delivery address.
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: {
        Variables: Match.objectLike({
          RINGCENTRAL_ENABLED: 'true',
          RINGCENTRAL_WEBHOOK_URL: {
            'Fn::Join': [
              '',
              Match.arrayWith([Match.stringLikeRegexp('/api/integrations/ringcentral/webhook')]),
            ],
          },
        }),
      },
    })
    const fns = template.findResources('AWS::Lambda::Function')
    const withUrl = Object.values(fns).filter(
      (fn) => fn.Properties?.Environment?.Variables?.RINGCENTRAL_WEBHOOK_URL !== undefined,
    )
    if (withUrl.length !== 1) {
      throw new Error(
        `expected exactly 1 Lambda with RINGCENTRAL_WEBHOOK_URL, found ${withUrl.length}`,
      )
    }
  })
})

describe('ApiStack — integration-config publish switch (integrationConfigPublishEnabled)', () => {
  function synthEnabled() {
    const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } })
    const apiStack = new ApiStack(app, 'TestApiIcEnabled', {
      env: { account: '111111111111', region: 'us-east-1' },
      integrationConfigPublishEnabled: true,
    })
    return Template.fromStack(apiStack)
  }

  it('leaves INTEGRATION_CONFIG_PUBLISH_ENABLED unset on every Lambda by default', () => {
    const template = synthApiStack()
    const fns = template.findResources('AWS::Lambda::Function')
    const withFlag = Object.values(fns).filter(
      (fn) =>
        fn.Properties?.Environment?.Variables?.INTEGRATION_CONFIG_PUBLISH_ENABLED !== undefined,
    )
    if (withFlag.length !== 0) {
      throw new Error(
        `expected no Lambda to carry INTEGRATION_CONFIG_PUBLISH_ENABLED, found ${withFlag.length}`,
      )
    }
  })

  it('sets INTEGRATION_CONFIG_PUBLISH_ENABLED=true only on the api Lambda when enabled', () => {
    const template = synthEnabled()
    const fns = template.findResources('AWS::Lambda::Function')
    const enabled = Object.values(fns).filter(
      (fn) => fn.Properties?.Environment?.Variables?.INTEGRATION_CONFIG_PUBLISH_ENABLED === 'true',
    )
    // The api Lambda and its streaming assistant twin (AssistantFunction mirrors
    // every api env var via addApiEnvironment) — and no cron or executor.
    if (enabled.length !== 2) {
      throw new Error(
        `expected exactly 2 Lambdas (api + assistant) with INTEGRATION_CONFIG_PUBLISH_ENABLED=true, found ${enabled.length}`,
      )
    }
  })
})

describe('ApiStack — reporting switch (reportingEnabled)', () => {
  function synthEnabled() {
    const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } })
    const apiStack = new ApiStack(app, 'TestApiReportingEnabled', {
      env: { account: '111111111111', region: 'us-east-1' },
      reportingEnabled: true,
    })
    return Template.fromStack(apiStack)
  }

  // Absent — not 'false' — is the off state: the handler tests `=== 'true'`.
  it('leaves REPORTING_ENABLED unset on every Lambda by default', () => {
    const template = synthApiStack()
    const fns = template.findResources('AWS::Lambda::Function')
    const withFlag = Object.values(fns).filter(
      (fn) => fn.Properties?.Environment?.Variables?.REPORTING_ENABLED !== undefined,
    )
    if (withFlag.length !== 0) {
      throw new Error(`expected no Lambda to carry REPORTING_ENABLED, found ${withFlag.length}`)
    }
  })

  it('sets REPORTING_ENABLED=true only on the api Lambda when enabled', () => {
    const template = synthEnabled()
    const fns = template.findResources('AWS::Lambda::Function')
    const enabled = Object.values(fns).filter(
      (fn) => fn.Properties?.Environment?.Variables?.REPORTING_ENABLED === 'true',
    )
    // No cron or executor reads this flag — the api Lambda is the whole surface.
    // The api Lambda and its streaming assistant twin (AssistantFunction mirrors
    // every api env var via addApiEnvironment) — and no cron or executor.
    if (enabled.length !== 2) {
      throw new Error(
        `expected exactly 2 Lambdas (api + assistant) with REPORTING_ENABLED=true, found ${enabled.length}`,
      )
    }
  })
})

describe('ApiStack — feedback switch (feedbackEnabled / feedbackPublicWebUrl)', () => {
  function synthEnabled() {
    const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } })
    const apiStack = new ApiStack(app, 'TestApiFeedbackEnabled', {
      env: { account: '111111111111', region: 'us-east-1' },
      feedbackEnabled: true,
      feedbackPublicWebUrl: 'https://pegasus.dolas.dev',
    })
    return Template.fromStack(apiStack)
  }

  it('leaves FEEDBACK_ENABLED unset on every Lambda by default', () => {
    const template = synthApiStack()
    const fns = template.findResources('AWS::Lambda::Function')
    const withFlag = Object.values(fns).filter(
      (fn) => fn.Properties?.Environment?.Variables?.FEEDBACK_ENABLED !== undefined,
    )
    if (withFlag.length !== 0) {
      throw new Error(`expected no Lambda to carry FEEDBACK_ENABLED, found ${withFlag.length}`)
    }
  })

  it('sets FEEDBACK_ENABLED=true + FEEDBACK_PUBLIC_WEB_URL only on the api Lambda when enabled', () => {
    const template = synthEnabled()
    const fns = template.findResources('AWS::Lambda::Function')
    const enabled = Object.values(fns).filter(
      (fn) =>
        fn.Properties?.Environment?.Variables?.FEEDBACK_ENABLED === 'true' &&
        fn.Properties?.Environment?.Variables?.FEEDBACK_PUBLIC_WEB_URL ===
          'https://pegasus.dolas.dev',
    )
    // The api Lambda and its streaming assistant twin (AssistantFunction mirrors
    // every api env var via addApiEnvironment) — and no cron or executor.
    if (enabled.length !== 2) {
      throw new Error(
        `expected exactly 2 Lambdas (api + assistant) with FEEDBACK_ENABLED + FEEDBACK_PUBLIC_WEB_URL, found ${enabled.length}`,
      )
    }
  })
})

describe('ApiStack — outbound OAuth shared token cache (outboundOAuthSharedCacheEnabled)', () => {
  function synthEnabled() {
    const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } })
    const apiStack = new ApiStack(app, 'TestApiOauthCacheEnabled', {
      env: { account: '111111111111', region: 'us-east-1' },
      outboundOAuthSharedCacheEnabled: true,
    })
    return Template.fromStack(apiStack)
  }

  it('leaves OUTBOUND_OAUTH_SHARED_CACHE_ENABLED unset on every Lambda by default', () => {
    // Default-off is what makes the measurement phase of sdk-feedback 0027
    // meaningful — deploying this change must not itself alter behavior.
    const template = synthApiStack()
    const fns = template.findResources('AWS::Lambda::Function')
    const withFlag = Object.values(fns).filter(
      (fn) =>
        fn.Properties?.Environment?.Variables?.OUTBOUND_OAUTH_SHARED_CACHE_ENABLED !== undefined,
    )
    if (withFlag.length !== 0) {
      throw new Error(
        `expected no Lambda to carry OUTBOUND_OAUTH_SHARED_CACHE_ENABLED, found ${withFlag.length}`,
      )
    }
  })

  it('sets OUTBOUND_OAUTH_SHARED_CACHE_ENABLED=true only on the api Lambda when enabled', () => {
    const template = synthEnabled()
    const fns = template.findResources('AWS::Lambda::Function')
    const enabled = Object.values(fns).filter(
      (fn) => fn.Properties?.Environment?.Variables?.OUTBOUND_OAUTH_SHARED_CACHE_ENABLED === 'true',
    )
    // The api Lambda and its streaming assistant twin (AssistantFunction mirrors
    // every api env var via addApiEnvironment) — and no cron or executor.
    if (enabled.length !== 2) {
      throw new Error(
        `expected exactly 2 Lambdas (api + assistant) with OUTBOUND_OAUTH_SHARED_CACHE_ENABLED=true, found ${enabled.length}`,
      )
    }
  })
})

// ---------------------------------------------------------------------------
describe('ApiStack — workflow-execution reconcile poller (Phase 2 Unit 6.5)', () => {
  // A complete secret ARN (with the random 6-char suffix) is required by
  // Secret.fromSecretCompleteArn — see the no-suffix-rejection gotcha.
  const temporalProps = {
    env: { account: '111111111111', region: 'us-east-1' },
    temporalAddress: 'pegasus-staging.chgel.tmprl.cloud:7233',
    temporalNamespace: 'pegasus-staging.chgel',
    temporalTaskQueue: 'pegasus-stdlib-staging',
    temporalCloudSecretArn:
      'arn:aws:secretsmanager:us-east-1:111111111111:secret:pegasus/staging/temporal-cloud-aBcDeF',
  }

  function synthTemporal() {
    const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } })
    const apiStack = new ApiStack(app, 'TestApiTemporal', temporalProps)
    return Template.fromStack(apiStack)
  }

  it('does NOT synthesize the poller when Temporal is unconfigured', () => {
    const template = synthApiStack()
    const rules = template.findResources('AWS::Events::Rule')
    const reconcileRules = Object.values(rules).filter((r) =>
      String(r.Properties?.Description ?? '').includes('reconcile'),
    )
    if (reconcileRules.length !== 0) {
      throw new Error(
        `expected no reconcile Rule without Temporal config, found ${reconcileRules.length}`,
      )
    }
  })

  it('schedules the reconcile poller every minute via EventBridge', () => {
    const template = synthTemporal()
    template.hasResourceProperties('AWS::Events::Rule', {
      ScheduleExpression: 'rate(1 minute)',
      State: 'ENABLED',
      Description:
        'Reconciles orphaned RUNNING workflow executions against Temporal Cloud (crash-recovery backstop).',
    })
  })

  it('can decrypt a cut-over tenant’s Temporal key (3b.2): KMS key id env + kms:Decrypt', () => {
    const template = synthTemporal()
    const fns = template.findResources('AWS::Lambda::Function')
    const [logicalId, poller] =
      Object.entries(fns).find(([id]) => id.startsWith('ReconcileWorkflowExecutionsFunction')) ?? []
    if (!poller || !logicalId) throw new Error('reconcile poller Lambda not found')
    if (poller.Properties?.Environment?.Variables?.WORKFLOW_TOKEN_KMS_KEY_ID === undefined) {
      throw new Error('reconcile poller is missing WORKFLOW_TOKEN_KMS_KEY_ID')
    }
    // Its role may decrypt with the workflow-token key — and not encrypt.
    const roleRef = (poller.Properties?.Role as { 'Fn::GetAtt'?: string[] })['Fn::GetAtt']?.[0]
    const policies = Object.values(template.findResources('AWS::IAM::Policy')).filter((p) =>
      JSON.stringify(p.Properties?.Roles ?? []).includes(String(roleRef)),
    )
    const actions = JSON.stringify(policies.map((p) => p.Properties?.PolicyDocument))
    if (!actions.includes('kms:Decrypt')) throw new Error('reconcile poller cannot kms:Decrypt')
    if (actions.includes('kms:Encrypt')) throw new Error('reconcile poller must not kms:Encrypt')
  })

  it('wires the poller Lambda with DATABASE_URL + the Temporal env trio + API key', () => {
    const template = synthTemporal()
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: {
        Variables: Match.objectLike({
          DATABASE_URL: Match.anyValue(),
          TEMPORAL_ADDRESS: 'pegasus-staging.chgel.tmprl.cloud:7233',
          TEMPORAL_NAMESPACE: 'pegasus-staging.chgel',
          TEMPORAL_TASK_QUEUE: 'pegasus-stdlib-staging',
          TEMPORAL_CLOUD_SECRET_ARN: Match.anyValue(),
        }),
      },
    })
  })

  it('never bakes the Temporal key into a Lambda env; every ARN holder may read it', () => {
    const template = synthTemporal()
    const fns = template.findResources('AWS::Lambda::Function')
    // A dynamic reference to the secret in an env var would put the key in the
    // function's configuration as plaintext (and over the api's 4 KB cap).
    for (const [id, fn] of Object.entries(fns)) {
      const env = JSON.stringify(fn.Properties?.Environment ?? {})
      expect(env, id).not.toContain('temporal-cloud-aBcDeF:SecretString')
      expect(fn.Properties?.Environment?.Variables ?? {}, id).not.toHaveProperty(
        'TEMPORAL_CLOUD_API_KEY',
      )
    }
    const holders = Object.entries(fns).filter(
      ([, fn]) =>
        fn.Properties?.Environment?.Variables?.TEMPORAL_CLOUD_SECRET_ARN ===
        temporalProps.temporalCloudSecretArn,
    )
    // api + assistant + reconcile + dispatcher + task sweeper
    expect(holders.map(([id]) => id.replace(/[A-F0-9]{8}$/, '')).sort()).toEqual(
      [
        'ApiFunction',
        'AssistantFunction',
        'DispatchWorkflowTriggersFunction',
        'ReconcileWorkflowExecutionsFunction',
        'TaskSweeperFunction',
      ].sort(),
    )
    const policies = Object.values(template.findResources('AWS::IAM::Policy'))
    for (const [id, fn] of holders) {
      const roleRef = (fn.Properties?.Role as { 'Fn::GetAtt'?: string[] })['Fn::GetAtt']?.[0]
      const docs = JSON.stringify(
        policies
          .filter((pol) => JSON.stringify(pol.Properties?.Roles ?? []).includes(String(roleRef)))
          .map((pol) => pol.Properties?.PolicyDocument),
      )
      expect(docs, id).toContain('secretsmanager:GetSecretValue')
      expect(docs, id).toContain(temporalProps.temporalCloudSecretArn)
    }
  })

  it('grants cloudwatch:PutMetricData scoped to the Pegasus/Workflows namespace', () => {
    const template = synthTemporal()
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: 'cloudwatch:PutMetricData',
            Effect: 'Allow',
            Resource: '*',
            Condition: {
              StringEquals: { 'cloudwatch:namespace': 'Pegasus/Workflows' },
            },
          }),
        ]),
      },
    })
  })

  // ── Workflow trigger dispatcher (Phase 3 Unit 3) ──────────────────────────

  it('does NOT synthesize the trigger dispatcher when Temporal is unconfigured', () => {
    const template = synthApiStack()
    const rules = template.findResources('AWS::Events::Rule')
    const dispatchRules = Object.values(rules).filter((r) =>
      String(r.Properties?.Description ?? '').includes('workflow triggers'),
    )
    if (dispatchRules.length !== 0) {
      throw new Error(
        `expected no dispatch Rule without Temporal config, found ${dispatchRules.length}`,
      )
    }
  })

  it('schedules the trigger dispatcher every minute via EventBridge', () => {
    const template = synthTemporal()
    template.hasResourceProperties('AWS::Events::Rule', {
      ScheduleExpression: 'rate(1 minute)',
      State: 'ENABLED',
      Description:
        'Dispatches undispatched domain events to matching workflow triggers (event-driven executions).',
    })
  })

  it('wires the dispatcher Lambda with DATABASE_URL + Temporal env + the workflow-token KMS key', () => {
    const template = synthTemporal()
    // WORKFLOW_TOKEN_KMS_KEY_ID disambiguates the dispatcher from the
    // reconcile poller (which shares the rest of the env surface) — the
    // shared run path lazily mints + KMS-encrypts runtime credentials.
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: {
        Variables: Match.objectLike({
          DATABASE_URL: Match.anyValue(),
          TEMPORAL_ADDRESS: 'pegasus-staging.chgel.tmprl.cloud:7233',
          TEMPORAL_NAMESPACE: 'pegasus-staging.chgel',
          TEMPORAL_TASK_QUEUE: 'pegasus-stdlib-staging',
          TEMPORAL_CLOUD_SECRET_ARN: Match.anyValue(),
          WORKFLOW_TOKEN_KMS_KEY_ID: Match.anyValue(),
        }),
      },
      MemorySize: 256,
      Timeout: 120,
    })
    // Since 3b.2 the reconcile poller also carries WORKFLOW_TOKEN_KMS_KEY_ID
    // (it decrypts cut-over tenants' Temporal keys), so the env no longer
    // tells the two apart: find the dispatcher by its construct id.
    const fns = template.findResources('AWS::Lambda::Function')
    const dispatchers = Object.entries(fns).filter(
      ([id, fn]) =>
        id.startsWith('DispatchWorkflowTriggersFunction') &&
        fn.Properties?.Environment?.Variables?.WORKFLOW_TOKEN_KMS_KEY_ID !== undefined &&
        fn.Properties?.Environment?.Variables?.TEMPORAL_ADDRESS !== undefined &&
        fn.Properties?.MemorySize === 256,
    )
    if (dispatchers.length !== 1) {
      throw new Error(`expected exactly 1 dispatcher Lambda, found ${dispatchers.length}`)
    }
  })

  // ── Dispatcher kicks: one dispatcher at a time, async-invoked by its callers ──

  function dispatcherLogicalId(template: Template): string {
    const id = Object.keys(template.findResources('AWS::Lambda::Function')).find((k) =>
      k.startsWith('DispatchWorkflowTriggersFunction'),
    )
    if (!id) throw new Error('dispatcher Lambda not found')
    return id
  }

  it('runs one dispatcher at a time (reserved concurrency 1) — the cap check relies on it', () => {
    const template = synthTemporal()
    const fn = template.findResources('AWS::Lambda::Function')[dispatcherLogicalId(template)]
    expect(fn?.Properties?.ReservedConcurrentExecutions).toBe(1)
  })

  it('drops a stale or failed async invoke instead of retrying — the next tick is the retry', () => {
    const template = synthTemporal()
    template.hasResourceProperties('AWS::Lambda::EventInvokeConfig', {
      FunctionName: { Ref: dispatcherLogicalId(template) },
      MaximumRetryAttempts: 0,
      MaximumEventAgeInSeconds: 60,
    })
  })

  it('lets the api, RingCentral capture and RingCentral sync Lambdas kick the dispatcher', () => {
    const template = synthTemporal()
    const dispatcher = dispatcherLogicalId(template)
    const fns = template.findResources('AWS::Lambda::Function')
    const policies = Object.values(template.findResources('AWS::IAM::Policy'))
    for (const prefix of ['ApiFunction', 'RingCentralCaptureFunction', 'RingCentralSyncFunction']) {
      const [, fn] =
        Object.entries(fns).find(([id]) => id.startsWith(prefix) && !id.includes('LogRetention')) ??
        []
      if (!fn) throw new Error(`${prefix} not found`)
      expect(fn.Properties?.Environment?.Variables?.TRIGGER_DISPATCHER_FUNCTION_NAME).toEqual({
        Ref: dispatcher,
      })
      const roleRef = (fn.Properties?.Role as { 'Fn::GetAtt'?: string[] })['Fn::GetAtt']?.[0]
      const docs = JSON.stringify(
        policies
          .filter((p) => JSON.stringify(p.Properties?.Roles ?? []).includes(String(roleRef)))
          .map((p) => p.Properties?.PolicyDocument),
      )
      expect(docs).toContain('lambda:InvokeFunction')
      expect(docs).toContain(dispatcher)
    }
  })

  it('without Temporal there is no dispatcher, so nothing is told to kick one', () => {
    const template = synthApiStack()
    const fns = Object.values(template.findResources('AWS::Lambda::Function'))
    const withVar = fns.filter(
      (fn) => fn.Properties?.Environment?.Variables?.TRIGGER_DISPATCHER_FUNCTION_NAME !== undefined,
    )
    expect(withVar).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
describe('ApiStack — task-await sweeper (task queue Phase 3b)', () => {
  const temporalProps = {
    env: { account: '111111111111', region: 'us-east-1' },
    temporalAddress: 'pegasus-staging.chgel.tmprl.cloud:7233',
    temporalNamespace: 'pegasus-staging.chgel',
    temporalTaskQueue: 'pegasus-stdlib-staging',
    temporalCloudSecretArn:
      'arn:aws:secretsmanager:us-east-1:111111111111:secret:pegasus/staging/temporal-cloud-aBcDeF',
  }
  const DESCRIPTION =
    'Task-await sweeper: delivers closed tasks to waiting durable Workflows (cloud redelivery + legacy poll) and abandons waits whose run ended.'

  /** With Temporal, a tunnel proxy and a pegII token issuer — the production shape. */
  function synth() {
    const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } })
    const tunnelStack = new cdk.Stack(app, 'TestTunnel', { env: temporalProps.env })
    const tunnelProxyFunction = lambda.Function.fromFunctionArn(
      tunnelStack,
      'TunnelProxy',
      'arn:aws:lambda:us-east-1:111111111111:function:pegasus-tunnel-proxy-staging',
    )
    const apiStack = new ApiStack(app, 'TestApiTaskSweeper', {
      ...temporalProps,
      tunnelProxyFunction,
      pegiiTokenIssuer: 'https://api.staging.example',
    })
    return Template.fromStack(apiStack)
  }

  function sweeper(template: Template) {
    const entry = Object.entries(template.findResources('AWS::Lambda::Function')).find(([id]) =>
      id.startsWith('TaskSweeperFunction'),
    )
    if (!entry) throw new Error('task sweeper Lambda not found')
    return { logicalId: entry[0], fn: entry[1] }
  }

  function sweeperPolicyDocs(template: Template): string {
    const roleRef = (sweeper(template).fn.Properties?.Role as { 'Fn::GetAtt'?: string[] })[
      'Fn::GetAtt'
    ]?.[0]
    return JSON.stringify(
      Object.values(template.findResources('AWS::IAM::Policy'))
        .filter((p) => JSON.stringify(p.Properties?.Roles ?? []).includes(String(roleRef)))
        .map((p) => p.Properties?.PolicyDocument),
    )
  }

  it('does NOT synthesize the sweeper when Temporal is unconfigured', () => {
    const template = synthApiStack()
    const ids = Object.keys(template.findResources('AWS::Lambda::Function'))
    expect(ids.some((id) => id.startsWith('TaskSweeperFunction'))).toBe(false)
    const rules = Object.values(template.findResources('AWS::Events::Rule'))
    expect(rules.some((r) => r.Properties?.Description === DESCRIPTION)).toBe(false)
  })

  it('runs every 5 minutes via EventBridge', () => {
    const template = synth()
    template.hasResourceProperties('AWS::Events::Rule', {
      ScheduleExpression: 'rate(5 minutes)',
      State: 'ENABLED',
      Description: DESCRIPTION,
      Targets: Match.arrayWith([
        Match.objectLike({ Arn: { 'Fn::GetAtt': [sweeper(template).logicalId, 'Arn'] } }),
      ]),
    })
  })

  it('one sweep at a time, with a timeout past the 4-minute work budget', () => {
    const { fn } = sweeper(synth())
    expect(fn.Properties?.ReservedConcurrentExecutions).toBe(1)
    expect(fn.Properties?.Timeout).toBe(300)
    expect(fn.Properties?.MemorySize).toBe(256)
  })

  it('drops a failed or stale tick instead of retrying — the next tick is the retry', () => {
    const template = synth()
    template.hasResourceProperties('AWS::Lambda::EventInvokeConfig', {
      FunctionName: { Ref: sweeper(template).logicalId },
      MaximumRetryAttempts: 0,
      MaximumEventAgeInSeconds: 300,
    })
  })

  it('has the DB, Temporal, workflow-token and pegII env it signals and polls with', () => {
    const vars = sweeper(synth()).fn.Properties?.Environment?.Variables ?? {}
    expect(vars).toMatchObject({
      TEMPORAL_ADDRESS: 'pegasus-staging.chgel.tmprl.cloud:7233',
      TEMPORAL_NAMESPACE: 'pegasus-staging.chgel',
      TEMPORAL_TASK_QUEUE: 'pegasus-stdlib-staging',
      PEGII_TOKEN_ISSUER: 'https://api.staging.example',
      PEGII_API_TUNNEL_SCHEME: 'http',
      PEGII_API_TUNNEL_PORT: '65274',
      TUNNEL_PROXY_FUNCTION_NAME: 'pegasus-tunnel-proxy-staging',
    })
    for (const key of [
      'DATABASE_URL',
      'TEMPORAL_CLOUD_SECRET_ARN',
      'WORKFLOW_TOKEN_KMS_KEY_ID',
      'PEGII_TOKEN_KMS_KEY_IDS',
    ]) {
      expect(vars[key], key).toBeDefined()
    }
  })

  it('may sign pegII tokens (Sign + GetPublicKey only) and invoke the tunnel proxy', () => {
    const docs = sweeperPolicyDocs(synth())
    expect(docs).toContain('kms:Sign')
    expect(docs).toContain('kms:GetPublicKey')
    expect(docs).toContain('PegiiTokenSigningKey')
    expect(docs).toContain('lambda:InvokeFunction')
    expect(docs).toContain('pegasus-tunnel-proxy-staging')
  })

  it('may encrypt + decrypt with the workflow-token key (tenant keys; runner broker credential)', () => {
    const docs = sweeperPolicyDocs(synth())
    expect(docs).toContain('kms:Decrypt')
    expect(docs).toContain('kms:Encrypt')
    expect(docs).toContain('WorkflowTokenKey')
  })

  it('publishes metrics only to the Pegasus/Workflows namespace', () => {
    const docs = sweeperPolicyDocs(synth())
    expect(docs).toContain('cloudwatch:PutMetricData')
    expect(docs).toContain('"cloudwatch:namespace":"Pegasus/Workflows"')
  })

  it('without a tunnel proxy it still synthesizes, with no tunnel env or invoke grant', () => {
    const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } })
    const template = Template.fromStack(
      new ApiStack(app, 'TestApiTaskSweeperNoTunnel', temporalProps),
    )
    const vars = sweeper(template).fn.Properties?.Environment?.Variables ?? {}
    expect(vars.TUNNEL_PROXY_FUNCTION_NAME).toBeUndefined()
    expect(vars.PEGII_TOKEN_ISSUER).toBeUndefined()
    expect(sweeperPolicyDocs(template)).not.toContain('lambda:InvokeFunction')
  })
})

// ---------------------------------------------------------------------------
describe('ApiStack — tenant-runner orchestration wiring (Phase 3 Unit 9)', () => {
  // Runner wiring needs the Temporal branch active PLUS the network refs
  // (subnets + SG) WireGuardStack provides in production. A sibling network
  // stack stands in for WireGuardStack here, mirroring the
  // temporal-worker-stack.test.ts trick.
  function synthTenantRunner() {
    const app = new cdk.App({
      // env=staging context pins the by-name cross-stack contract
      // (pegasus-temporal-worker-staging cluster etc.) the assertions check.
      context: { 'aws:cdk:bundling-stacks': [], env: 'staging' },
    })
    const networkStack = new cdk.Stack(app, 'TestRunnerNetwork', {
      env: { account: '111111111111', region: 'us-east-1' },
    })
    const vpc = new ec2.Vpc(networkStack, 'TestVpc', {
      maxAzs: 2,
      natGateways: 1,
      subnetConfiguration: [
        { name: 'public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        {
          name: 'temporal-worker-egress',
          subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
          cidrMask: 24,
        },
      ],
    })
    const apiStack = new ApiStack(app, 'TestApiTenantRunner', {
      env: { account: '111111111111', region: 'us-east-1' },
      temporalAddress: 'pegasus-staging.chgel.tmprl.cloud:7233',
      temporalNamespace: 'pegasus-staging.chgel',
      temporalTaskQueue: 'pegasus-stdlib-staging',
      temporalCloudSecretArn:
        'arn:aws:secretsmanager:us-east-1:111111111111:secret:pegasus/staging/temporal-cloud-aBcDeF',
      tenantRunnerSubnets: vpc.selectSubnets({ subnetGroupName: 'temporal-worker-egress' }).subnets,
      tenantRunnerSecurityGroup: new ec2.SecurityGroup(networkStack, 'TestRunnerSg', { vpc }),
    })
    return Template.fromStack(apiStack)
  }

  it('stays inert without the runner network props (no TENANT_RUNNER_* env anywhere)', () => {
    // The plain Temporal synth (used by the poller tests above) passes no
    // subnets/SG — exactly the dev shape. Nothing runner-related may leak in.
    const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } })
    const template = Template.fromStack(
      new ApiStack(app, 'TestApiNoRunner', {
        env: { account: '111111111111', region: 'us-east-1' },
        temporalAddress: 'pegasus-staging.chgel.tmprl.cloud:7233',
        temporalNamespace: 'pegasus-staging.chgel',
        temporalTaskQueue: 'pegasus-stdlib-staging',
        temporalCloudSecretArn:
          'arn:aws:secretsmanager:us-east-1:111111111111:secret:pegasus/staging/temporal-cloud-aBcDeF',
      }),
    )
    const fns = template.findResources('AWS::Lambda::Function')
    for (const fn of Object.values(fns)) {
      const vars = fn.Properties?.Environment?.Variables ?? {}
      if ('TENANT_RUNNER_CLUSTER_ARN' in vars) {
        throw new Error('TENANT_RUNNER_* env must not be set without the runner network props')
      }
    }
  })

  it('injects the TENANT_RUNNER_* env contract into exactly the API, dispatcher and task-sweeper Lambdas', () => {
    const template = synthTenantRunner()
    const fns = template.findResources('AWS::Lambda::Function')
    const wiredEntries = Object.entries(fns).filter(
      ([, fn]) => fn.Properties?.Environment?.Variables?.TENANT_RUNNER_CLUSTER_ARN !== undefined,
    )
    // The API Lambda (run-path hook), the trigger dispatcher (sweep), and the
    // task-await sweeper (its delivery is a signal, which ensures the tenant's
    // runner). The reconcile poller and the other crons must NOT get launch
    // powers.
    const wiredIds = wiredEntries.map(([id]) => id.replace(/[0-9A-F]{8}$/, '')).sort()
    expect(wiredIds).toEqual([
      'ApiFunction',
      'DispatchWorkflowTriggersFunction',
      'TaskSweeperFunction',
    ])
    const wired = wiredEntries.map(([, fn]) => fn)
    for (const fn of wired) {
      const vars = fn.Properties?.Environment?.Variables ?? {}
      if (
        vars.TENANT_RUNNER_CLUSTER_ARN !==
        'arn:aws:ecs:us-east-1:111111111111:cluster/pegasus-temporal-worker-staging'
      ) {
        throw new Error(`unexpected cluster ARN: ${JSON.stringify(vars.TENANT_RUNNER_CLUSTER_ARN)}`)
      }
      // The scoped family is the only one (legacy shared-key runner retired).
      if (vars.TENANT_RUNNER_TASK_DEFINITION !== 'pegasus-tenant-runner-scoped-staging') {
        throw new Error('TENANT_RUNNER_TASK_DEFINITION must be the scoped bare family name')
      }
      if ('TENANT_RUNNER_SCOPED_TASK_DEFINITION' in vars) {
        throw new Error('TENANT_RUNNER_SCOPED_TASK_DEFINITION is retired')
      }
      if (vars.TENANT_RUNNER_CONTAINER_NAME !== 'tenant-runner') {
        throw new Error('TENANT_RUNNER_CONTAINER_NAME mismatch')
      }
      if (vars.TENANT_RUNNER_SECURITY_GROUP_ID === undefined) {
        throw new Error('TENANT_RUNNER_SECURITY_GROUP_ID missing')
      }
      // Subnet ids are cross-stack tokens joined with ','.
      if (vars.TENANT_RUNNER_SUBNET_IDS === undefined) {
        throw new Error('TENANT_RUNNER_SUBNET_IDS missing')
      }
    }
  })

  it('grants ecs:RunTask on the runner task-definition family, cluster-conditioned', () => {
    synthTenantRunner().hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: Match.objectLike({
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: 'ecs:RunTask',
            Effect: 'Allow',
            // Revisioned pattern (ECS normally authorizes the resolved
            // revision) + the bare-family form, belt-and-braces — see the
            // statement comment in api-stack.ts.
            Resource: [
              // The scoped family only: the legacy family is retired.
              'arn:aws:ecs:us-east-1:111111111111:task-definition/pegasus-tenant-runner-scoped-staging:*',
              'arn:aws:ecs:us-east-1:111111111111:task-definition/pegasus-tenant-runner-scoped-staging',
            ],
            Condition: {
              ArnEquals: {
                'ecs:cluster':
                  'arn:aws:ecs:us-east-1:111111111111:cluster/pegasus-temporal-worker-staging',
              },
            },
          }),
        ]),
      }),
    })
  })

  it('grants ecs:ListTasks + ecs:DescribeTasks confined to the worker cluster', () => {
    synthTenantRunner().hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: Match.objectLike({
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: ['ecs:ListTasks', 'ecs:DescribeTasks'],
            Effect: 'Allow',
            Resource: '*',
            Condition: {
              ArnEquals: {
                'ecs:cluster':
                  'arn:aws:ecs:us-east-1:111111111111:cluster/pegasus-temporal-worker-staging',
              },
            },
          }),
        ]),
      }),
    })
  })

  it('grants iam:PassRole on ONLY the two runner roles, confined to ecs-tasks', () => {
    synthTenantRunner().hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: Match.objectLike({
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: 'iam:PassRole',
            Effect: 'Allow',
            Resource: [
              'arn:aws:iam::111111111111:role/pegasus-tenant-runner-task-staging',
              'arn:aws:iam::111111111111:role/pegasus-tenant-runner-exec-staging',
            ],
            Condition: {
              StringEquals: { 'iam:PassedToService': 'ecs-tasks.amazonaws.com' },
            },
          }),
        ]),
      }),
    })
  })

  it('every launch-capable role carries the RunTask statement (api + dispatcher + task sweeper)', () => {
    const template = synthTenantRunner().toJSON() as {
      Resources?: Record<
        string,
        {
          Type: string
          Properties?: {
            PolicyDocument?: { Statement?: Array<{ Action?: string | string[] }> }
          }
        }
      >
    }
    const policiesWithRunTask = Object.values(template.Resources ?? {}).filter(
      (r) =>
        r.Type === 'AWS::IAM::Policy' &&
        (r.Properties?.PolicyDocument?.Statement ?? []).some((s) =>
          (Array.isArray(s.Action) ? s.Action : [s.Action]).includes('ecs:RunTask'),
        ),
    )
    // One default policy per role — the API Lambda, the dispatcher, and the
    // task sweeper (its signals ensure the tenant's runner).
    if (policiesWithRunTask.length !== 3) {
      throw new Error(
        `expected ecs:RunTask in exactly 3 role policies, found ${policiesWithRunTask.length}`,
      )
    }
  })
})

// ---------------------------------------------------------------------------
describe('ApiStack — Temporal namespace provisioner (Phase 3b)', () => {
  const PROVISIONER_ARN =
    'arn:aws:secretsmanager:us-east-1:111111111111:secret:pegasus/staging/temporal-provisioner-aBcDeF'
  const temporalProps = {
    env: { account: '111111111111', region: 'us-east-1' },
    temporalAddress: 'pegasus-staging.chgel.tmprl.cloud:7233',
    temporalNamespace: 'pegasus-staging.chgel',
    temporalTaskQueue: 'pegasus-stdlib-staging',
    temporalCloudSecretArn:
      'arn:aws:secretsmanager:us-east-1:111111111111:secret:pegasus/staging/temporal-cloud-aBcDeF',
  }

  function synth(extra: { temporalProvisionerSecretArn?: string } = {}) {
    const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [], env: 'staging' } })
    return Template.fromStack(
      new ApiStack(app, 'TestApiProvisioner', { ...temporalProps, ...extra }),
    )
  }

  type Resource = { Properties?: Record<string, unknown> }
  const vars = (fn: Resource) =>
    ((fn.Properties?.['Environment'] as { Variables?: Record<string, unknown> } | undefined)
      ?.Variables ?? {}) as Record<string, unknown>
  const provisionerFns = (template: Template) =>
    Object.entries(template.findResources('AWS::Lambda::Function')).filter(
      ([, fn]) => vars(fn)['TEMPORAL_PROVISIONER_SECRET_ARN'] !== undefined,
    )

  describe('without temporalProvisionerSecretArn (Stage A: inert)', () => {
    it('creates no provisioner function, no schedule, and no API env', () => {
      const template = synth()
      expect(provisionerFns(template)).toHaveLength(0)
      for (const fn of Object.values(template.findResources('AWS::Lambda::Function'))) {
        expect(vars(fn)).not.toHaveProperty('TEMPORAL_PROVISIONER_FUNCTION_NAME')
      }
      const rules = Object.values(template.findResources('AWS::Events::Rule'))
      expect(
        rules.some((r) => String(r.Properties?.Description).includes('Temporal key maintenance')),
      ).toBe(false)
    })

    it('references no temporal-provisioner secret anywhere', () => {
      expect(JSON.stringify(synth().toJSON())).not.toContain('temporal-provisioner')
    })
  })

  describe('with temporalProvisionerSecretArn', () => {
    it('creates exactly one provisioner: Node 24, no VPC, 15 min, 256 MB, no async retries', () => {
      const template = synth({ temporalProvisionerSecretArn: PROVISIONER_ARN })
      const fns = provisionerFns(template)
      expect(fns).toHaveLength(1)
      const [logicalId, fn] = fns[0]!
      expect(fn.Properties).toMatchObject({ Runtime: 'nodejs24.x', Timeout: 900, MemorySize: 256 })
      // saas-api.tmprl.cloud is NXDOMAIN inside the WireGuard VPC (3a).
      expect(fn.Properties).not.toHaveProperty('VpcConfig')
      expect(vars(fn)).toMatchObject({
        ENV_NAME: 'staging',
        TEMPORAL_PROVISIONER_SECRET_ARN: PROVISIONER_ARN,
        DATABASE_URL: expect.anything(),
        WORKFLOW_TOKEN_KMS_KEY_ID: expect.anything(),
      })
      // The key is read at runtime, never injected as a plaintext env var.
      expect(JSON.stringify(vars(fn))).not.toContain('apiKey')
      template.hasResourceProperties('AWS::Lambda::EventInvokeConfig', {
        FunctionName: { Ref: logicalId },
        MaximumRetryAttempts: 0,
      })
    })

    it('lets only the provisioner read the provisioner secret', () => {
      const template = synth({ temporalProvisionerSecretArn: PROVISIONER_ARN })
      const [provisionerId, provisioner] = provisionerFns(template)[0]!
      const policies = Object.values(template.findResources('AWS::IAM::Policy'))
      const readers = policies.filter((p) =>
        JSON.stringify(p.Properties?.['PolicyDocument']).includes('temporal-provisioner'),
      )
      expect(readers).toHaveLength(1)
      const role = (provisioner.Properties?.['Role'] as { 'Fn::GetAtt': string[] })['Fn::GetAtt'][0]
      expect(readers[0]!.Properties?.['Roles']).toEqual([{ Ref: role }])
      expect(provisionerId).toBeTruthy()
    })

    it('gives the API and the trigger dispatcher (only) the function name and invoke on the provisioner', () => {
      const template = synth({ temporalProvisionerSecretArn: PROVISIONER_ARN })
      const [provisionerId] = provisionerFns(template)[0]!
      const withName = Object.entries(template.findResources('AWS::Lambda::Function')).filter(
        ([, fn]) => vars(fn)['TEMPORAL_PROVISIONER_FUNCTION_NAME'] !== undefined,
      )
      // The dispatcher requests a namespace for a trigger-fired start and
      // retries failed provisions (legacy-runner retirement).
      // AssistantFunction is the API's streaming twin and mirrors its env.
      expect(withName.map(([id]) => id.replace(/[0-9A-F]{8}$/, '')).sort()).toEqual([
        'ApiFunction',
        'AssistantFunction',
        'DispatchWorkflowTriggersFunction',
      ])
      for (const [, fn] of withName) {
        expect(vars(fn)['TEMPORAL_PROVISIONER_FUNCTION_NAME']).toEqual({ Ref: provisionerId })
      }
      template.hasResourceProperties('AWS::IAM::Policy', {
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Action: 'lambda:InvokeFunction',
              Resource: Match.arrayWith([{ 'Fn::GetAtt': [provisionerId, 'Arn'] }]),
            }),
          ]),
        },
      })
    })

    it('schedules daily-maintenance', () => {
      const template = synth({ temporalProvisionerSecretArn: PROVISIONER_ARN })
      template.hasResourceProperties('AWS::Events::Rule', {
        ScheduleExpression: 'rate(1 day)',
        Description: Match.stringLikeRegexp('Temporal key maintenance'),
        Targets: Match.arrayWith([
          Match.objectLike({ Input: JSON.stringify({ action: 'daily-maintenance' }) }),
        ]),
      })
    })

    // ---------------------------------------------------------------------
    // Key rotation: what the provisioner may do to secrets, and nothing more
    // ---------------------------------------------------------------------

    type Statement = { Action: string | string[]; Resource: unknown; Condition?: unknown }
    const actions = (s: Statement) => (Array.isArray(s.Action) ? s.Action : [s.Action])
    /** Every IAM statement, tagged with the roles its policy attaches to. */
    function statements(template: Template) {
      return Object.values(template.findResources('AWS::IAM::Policy')).flatMap((p) =>
        ((p.Properties?.['PolicyDocument'] as { Statement: Statement[] }).Statement ?? []).map(
          (s) => ({ ...s, roles: p.Properties?.['Roles'] as unknown[] }),
        ),
      )
    }
    function provisionerRole(template: Template) {
      const [, fn] = provisionerFns(template)[0]!
      return { Ref: (fn.Properties?.['Role'] as { 'Fn::GetAtt': string[] })['Fn::GetAtt'][0] }
    }

    /** Whether an IAM Resource (string, wildcard, list or token) could cover `arn`. */
    function covers(resource: unknown, arn: string): boolean {
      if (Array.isArray(resource)) return resource.some((r) => covers(r, arn))
      if (typeof resource !== 'string') {
        // A token (Fn::Join …): count it if it names the secret at all.
        return JSON.stringify(resource).includes(arn.split(':secret:')[1]!.split('-')[0]!)
      }
      const glob = resource.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
      return new RegExp(`^${glob}$`).test(arn)
    }

    it('lets only the provisioner write its secret, with PutSecretValue alone', () => {
      const template = synth({ temporalProvisionerSecretArn: PROVISIONER_ARN })
      const all = statements(template)
      // Other functions write their own secrets (pegasus/<env>/ringcentral/*);
      // none of those grants, wildcards included, reaches this one.
      const writers = all.filter(
        (s) =>
          actions(s).some(
            (a) => a === 'secretsmanager:PutSecretValue' || a === 'secretsmanager:*',
          ) && covers(s.Resource, PROVISIONER_ARN),
      )
      expect(writers).toHaveLength(1)
      expect(writers[0]!.roles).toEqual([provisionerRole(template)])
      expect(writers[0]!.Resource).toBe(PROVISIONER_ARN)
      expect(actions(writers[0]!)).toEqual(['secretsmanager:PutSecretValue'])
      // None of grantWrite's extras, on any secret.
      for (const s of all) {
        expect(actions(s)).not.toContain('secretsmanager:UpdateSecret')
        expect(actions(s)).not.toContain('secretsmanager:UpdateSecretVersionStage')
      }
    })

    it("reads only the platform secret's metadata, never its value", () => {
      const template = synth({ temporalProvisionerSecretArn: PROVISIONER_ARN })
      const role = JSON.stringify(provisionerRole(template))
      const PLATFORM_ARN = temporalProps.temporalCloudSecretArn
      const onPlatform = statements(template).filter(
        (s) =>
          (s.roles as unknown[]).some((r) => JSON.stringify(r) === role) &&
          actions(s).some((a) => a.startsWith('secretsmanager:')) &&
          covers(s.Resource, PLATFORM_ARN),
      )
      // Exactly one statement of the provisioner's touches the platform
      // secret, and it is DescribeSecret alone: no GetSecretValue.
      expect(onPlatform).toHaveLength(1)
      expect(onPlatform[0]!.Resource).toBe(PLATFORM_ARN)
      expect(actions(onPlatform[0]!)).toEqual(['secretsmanager:DescribeSecret'])
      const [, fn] = provisionerFns(template)[0]!
      expect(vars(fn)['TEMPORAL_PLATFORM_SECRET_ARN']).toBe(temporalProps.temporalCloudSecretArn)
    })

    it('publishes metrics to Pegasus/Workflows only', () => {
      const template = synth({ temporalProvisionerSecretArn: PROVISIONER_ARN })
      template.hasResourceProperties('AWS::IAM::Policy', {
        Roles: [provisionerRole(template)],
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Action: 'cloudwatch:PutMetricData',
              Resource: '*',
              Condition: { StringEquals: { 'cloudwatch:namespace': 'Pegasus/Workflows' } },
            }),
          ]),
        },
      })
    })
  })
})

describe('ApiStack — move chat kicks the push forwarder', () => {
  type Resource = { Properties?: Record<string, unknown> }
  const vars = (fn: Resource) =>
    ((fn.Properties?.['Environment'] as { Variables?: Record<string, unknown> } | undefined)
      ?.Variables ?? {}) as Record<string, unknown>

  it('gives exactly one function (the API) the forwarder name and invoke on it', () => {
    const template = synthApiStack()
    const functions = template.findResources('AWS::Lambda::Function')
    const [forwarderId] = Object.entries(functions).find(([id]) =>
      id.startsWith('PushForwardFunction'),
    )!
    const withName = Object.entries(functions).filter(
      ([, fn]) => vars(fn)['PUSH_FORWARD_FUNCTION_NAME'] !== undefined,
    )
    // The API Lambda and its streaming assistant twin (which mirrors its env).
    expect(withName.map(([id]) => id)).toEqual([
      expect.stringMatching(/^ApiFunction/) as unknown as string,
      expect.stringMatching(/^AssistantFunction/) as unknown as string,
    ])
    expect(vars(withName[0]![1])['PUSH_FORWARD_FUNCTION_NAME']).toEqual({ Ref: forwarderId })
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: 'lambda:InvokeFunction',
            Resource: Match.arrayWith([{ 'Fn::GetAtt': [forwarderId, 'Arn'] }]),
          }),
        ]),
      },
    })
  })
})

describe('ApiStack — customer portal switch (customerPortalEnabled)', () => {
  function synthEnabled(extra: Record<string, unknown> = {}) {
    const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } })
    const apiStack = new ApiStack(app, 'TestApiPortalEnabled', {
      env: { account: '111111111111', region: 'us-east-1' },
      customerPortalEnabled: true,
      customerPortalPublicWebUrl: 'https://pegasus-qa.dolas.dev',
      portalEmailFromAddress: 'no-reply@pegasus-qa.dolas.dev',
      portalEmailConfigurationSet: 'pegasus-invite-emails',
      ...extra,
    })
    return Template.fromStack(apiStack)
  }

  const sesStatements = (template: Template) =>
    Object.values(template.findResources('AWS::IAM::Policy')).flatMap((p) =>
      (p.Properties.PolicyDocument.Statement as Array<{ Action: unknown }>).filter((st) =>
        JSON.stringify(st.Action).includes('ses:'),
      ),
    )

  it('is off by default: no flag on any Lambda and no SES grant', () => {
    const template = synthApiStack()
    const fns = Object.values(template.findResources('AWS::Lambda::Function'))
    expect(
      fns.filter((fn) => fn.Properties?.Environment?.Variables?.CUSTOMER_PORTAL_ENABLED),
    ).toHaveLength(0)
    expect(sesStatements(template)).toEqual([])
  })

  const portalEnvs = (template: Template) =>
    Object.values(template.findResources('AWS::Lambda::Function'))
      .map((fn) => (fn.Properties?.Environment?.Variables ?? {}) as Record<string, unknown>)
      .filter((v) => v.CUSTOMER_PORTAL_ENABLED === 'true')

  it('sets the flag, URL and sender only on the api Lambda (and its assistant twin)', () => {
    const envs = portalEnvs(synthEnabled())
    expect(envs).toHaveLength(2)
    for (const v of envs) {
      expect(v.CUSTOMER_PORTAL_PUBLIC_WEB_URL).toBe('https://pegasus-qa.dolas.dev')
      expect(v.PORTAL_EMAIL_FROM_ADDRESS).toBe('no-reply@pegasus-qa.dolas.dev')
      // The api Lambda's env is capped at 4 KB: the set name is a constant in the api.
      expect(v).not.toHaveProperty('PORTAL_EMAIL_CONFIGURATION_SET')
    }
  })

  it('skips the portal URL var when the crew-link or feedback origin already carries it', () => {
    const origin = 'https://pegasus-qa.dolas.dev'
    for (const extra of [
      { crewLeaderLinkEnabled: true, crewLeaderLinkPublicWebUrl: origin },
      { feedbackEnabled: true, feedbackPublicWebUrl: origin },
    ]) {
      const envs = portalEnvs(synthEnabled(extra))
      expect(envs).toHaveLength(2)
      for (const v of envs) expect(v).not.toHaveProperty('CUSTOMER_PORTAL_PUBLIC_WEB_URL')
    }
    // A different origin, or one whose feature is off, is not a fallback.
    for (const extra of [
      { crewLeaderLinkEnabled: true, crewLeaderLinkPublicWebUrl: 'https://other.example' },
      { feedbackEnabled: false, feedbackPublicWebUrl: origin },
    ]) {
      for (const v of portalEnvs(synthEnabled(extra))) {
        expect(v.CUSTOMER_PORTAL_PUBLIC_WEB_URL).toBe(origin)
      }
    }
  })

  it('grants SES on the same configuration set the api names as a constant', () => {
    const src = readFileSync(
      path.resolve(__dirname, '../../../../../apps/api/src/lib/portal-access.ts'),
      'utf8',
    )
    const m = /export const PORTAL_EMAIL_CONFIGURATION_SET = '([^']+)'/.exec(src)
    expect(m?.[1]).toBe('pegasus-invite-emails')
    const appSrc = readFileSync(path.resolve(__dirname, '../../../bin/app.ts'), 'utf8')
    expect(appSrc).toContain(`portalEmailConfigurationSet: '${m?.[1]}'`)
  })

  it('grants ses:SendEmail pinned to the portal sender address', () => {
    const statements = sesStatements(synthEnabled())
    expect(statements).toHaveLength(1)
    expect(statements[0]).toMatchObject({
      Action: 'ses:SendEmail',
      Effect: 'Allow',
      Condition: { StringEquals: { 'ses:FromAddress': 'no-reply@pegasus-qa.dolas.dev' } },
    })
    expect(JSON.stringify(statements[0])).toContain('configuration-set/pegasus-invite-emails')
  })

  it('lets the browser send the X-Portal-Session header', () => {
    const apis = Object.values(synthApiStack().findResources('AWS::ApiGatewayV2::Api'))
    const headers: string[] = apis[0]?.Properties?.CorsConfiguration?.AllowHeaders ?? []
    expect(headers).toContain('X-Portal-Session')
  })
})

describe('ApiStack — crew-leader link switch (crewLeaderLinkEnabled)', () => {
  function synthEnabled() {
    const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } })
    const apiStack = new ApiStack(app, 'TestApiCrewLinkEnabled', {
      env: { account: '111111111111', region: 'us-east-1' },
      crewLeaderLinkEnabled: true,
      crewLeaderLinkPublicWebUrl: 'https://pegasus-qa.dolas.dev',
    })
    return Template.fromStack(apiStack)
  }

  it('leaves CREW_LEADER_LINK_ENABLED unset on every Lambda by default', () => {
    const template = synthApiStack()
    const fns = template.findResources('AWS::Lambda::Function')
    const withFlag = Object.values(fns).filter(
      (fn) => fn.Properties?.Environment?.Variables?.CREW_LEADER_LINK_ENABLED !== undefined,
    )
    if (withFlag.length !== 0) {
      throw new Error(
        `expected no Lambda to carry CREW_LEADER_LINK_ENABLED, found ${withFlag.length}`,
      )
    }
  })

  it('sets CREW_LEADER_LINK_ENABLED + its web URL only on the api Lambda when enabled', () => {
    const template = synthEnabled()
    const fns = template.findResources('AWS::Lambda::Function')
    const enabled = Object.values(fns).filter(
      (fn) =>
        fn.Properties?.Environment?.Variables?.CREW_LEADER_LINK_ENABLED === 'true' &&
        fn.Properties?.Environment?.Variables?.CREW_LEADER_LINK_PUBLIC_WEB_URL ===
          'https://pegasus-qa.dolas.dev',
    )
    // The api Lambda and its streaming assistant twin (AssistantFunction mirrors
    // every api env var via addApiEnvironment) — and no cron or executor.
    if (enabled.length !== 2) {
      throw new Error(
        `expected exactly 2 Lambdas (api + assistant) with the crew-link flag + URL, found ${enabled.length}`,
      )
    }
  })

  it('lets the browser send the X-Crew-Session header', () => {
    const template = synthApiStack()
    const apis = Object.values(template.findResources('AWS::ApiGatewayV2::Api'))
    const headers: string[] = apis[0]?.Properties?.CorsConfiguration?.AllowHeaders ?? []
    if (!headers.includes('X-Crew-Session')) {
      throw new Error(`expected CORS AllowHeaders to include X-Crew-Session, got ${headers}`)
    }
  })

  it('lets the browser read Retry-After (the Workflow query waits out a cold runner)', () => {
    const template = synthApiStack()
    const apis = Object.values(template.findResources('AWS::ApiGatewayV2::Api'))
    const exposed: string[] = apis[0]?.Properties?.CorsConfiguration?.ExposeHeaders ?? []
    if (!exposed.includes('Retry-After')) {
      throw new Error(`expected CORS ExposeHeaders to include Retry-After, got ${exposed}`)
    }
  })
})

// ---------------------------------------------------------------------------
// AI assistant (plans/*/ai-chat-assistant.md)
// ---------------------------------------------------------------------------
describe('ApiStack — AI assistant', () => {
  type Props = NonNullable<ConstructorParameters<typeof ApiStack>[2]>
  const synth = (props: Partial<Props> = {}) => {
    const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } })
    const stack = new ApiStack(app, 'TestApiAssistant', {
      env: { account: '111111111111', region: 'us-east-1' },
      ...props,
    })
    return Template.fromStack(stack)
  }

  type FnProps = {
    Timeout: number
    Role: unknown
    ReservedConcurrentExecutions?: number
    Environment: { Variables: Record<string, unknown> }
  }
  /** Lambda properties keyed by timeout: 29 = the API Lambda, 300 = the assistant. */
  const fnByTimeout = (t: Template, timeout: number): FnProps => {
    const matches = Object.values(t.findResources('AWS::Lambda::Function'))
      .map((f) => f['Properties'] as FnProps)
      .filter(
        (p) =>
          p.Timeout === timeout && p.Environment?.Variables?.['COGNITO_JWKS_URL'] !== undefined,
      )
    expect(matches).toHaveLength(1)
    return matches[0]!
  }

  it('deploys the assistant Lambda with reserved concurrency and the pinned US geo model id', () => {
    const fn = fnByTimeout(synth(), 300)
    expect(fn.ReservedConcurrentExecutions).toBe(50)
    expect(fn.Environment.Variables['ASSISTANT_MODEL_ID']).toBe('us.anthropic.claude-opus-5')
  })

  it('shares the API Lambda role (same reach, grants cannot drift)', () => {
    const t = synth()
    expect(JSON.stringify(fnByTimeout(t, 300).Role)).toBe(JSON.stringify(fnByTimeout(t, 29).Role))
  })

  it('mirrors every API env var onto the assistant (no drift)', () => {
    const t = synth({ reportingEnabled: true, corsAllowedOrigins: ['https://a.example'] })
    const api = fnByTimeout(t, 29).Environment.Variables
    const assistant = fnByTimeout(t, 300).Environment.Variables
    expect(Object.keys(api).length).toBeGreaterThan(10)
    for (const key of Object.keys(api)) {
      expect(JSON.stringify(assistant[key]), key).toBe(JSON.stringify(api[key]))
    }
  })

  it('grants exactly bedrock:InvokeModel + InvokeModelWithResponseStream on the profile and US model ARNs', () => {
    const t = synth()
    t.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: Match.objectLike({
        Statement: Match.arrayWith([
          Match.objectLike({
            Sid: 'AssistantBedrockInvoke',
            Effect: 'Allow',
            Action: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
            Resource: [
              'arn:aws:bedrock:us-east-1:111111111111:inference-profile/us.anthropic.claude-opus-5',
              'arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-opus-5',
              'arn:aws:bedrock:us-east-2::foundation-model/anthropic.claude-opus-5',
              'arn:aws:bedrock:us-west-1::foundation-model/anthropic.claude-opus-5',
              'arn:aws:bedrock:us-west-2::foundation-model/anthropic.claude-opus-5',
            ],
          }),
        ]),
      }),
    })
    // Nothing wider: no wildcard bedrock action, no API-key auth, no global profile.
    const policies = JSON.stringify(t.findResources('AWS::IAM::Policy'))
    expect(policies).not.toContain('bedrock:*')
    expect(policies).not.toContain('bedrock:CallWithBearerToken')
    expect(policies).not.toMatch(/inference-profile\/global\./)
  })

  it('defaults the model list to Opus 5 on both functions', () => {
    const t = synth()
    for (const timeout of [29, 300]) {
      const env = fnByTimeout(t, timeout).Environment.Variables
      expect(env['ASSISTANT_MODEL_ID']).toBe('us.anthropic.claude-opus-5')
      expect(env['ASSISTANT_ALLOWED_MODELS']).toBe('us.anthropic.claude-opus-5')
    }
  })

  it('grants exactly the listed models and exposes them as ASSISTANT_ALLOWED_MODELS', () => {
    const nova = {
      profileId: 'us.amazon.nova-2-lite-v1:0',
      foundationModelId: 'amazon.nova-2-lite-v1:0',
      destinationRegions: ['us-east-1', 'us-west-2'],
    }
    const t = synth({
      assistantModels: [ASSISTANT_OPUS_5, nova],
      assistantDefaultModel: nova.profileId,
    })
    t.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: Match.objectLike({
        Statement: Match.arrayWith([
          Match.objectLike({
            Sid: 'AssistantBedrockInvoke',
            Action: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
            Resource: [
              'arn:aws:bedrock:us-east-1:111111111111:inference-profile/us.anthropic.claude-opus-5',
              'arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-opus-5',
              'arn:aws:bedrock:us-east-2::foundation-model/anthropic.claude-opus-5',
              'arn:aws:bedrock:us-west-1::foundation-model/anthropic.claude-opus-5',
              'arn:aws:bedrock:us-west-2::foundation-model/anthropic.claude-opus-5',
              'arn:aws:bedrock:us-east-1:111111111111:inference-profile/us.amazon.nova-2-lite-v1:0',
              'arn:aws:bedrock:us-east-1::foundation-model/amazon.nova-2-lite-v1:0',
              'arn:aws:bedrock:us-west-2::foundation-model/amazon.nova-2-lite-v1:0',
            ],
          }),
        ]),
      }),
    })
    for (const timeout of [29, 300]) {
      const env = fnByTimeout(t, timeout).Environment.Variables
      expect(env['ASSISTANT_MODEL_ID']).toBe('us.amazon.nova-2-lite-v1:0')
      expect(env['ASSISTANT_ALLOWED_MODELS']).toBe(
        'us.anthropic.claude-opus-5,us.amazon.nova-2-lite-v1:0',
      )
    }
  })

  it('refuses a bad model list at synth time', () => {
    const opus = ASSISTANT_OPUS_5
    expect(() => resolveAssistantModels([], undefined)).toThrow(/at least one/)
    expect(() =>
      resolveAssistantModels([{ ...opus, profileId: 'global.anthropic.claude-opus-5' }], undefined),
    ).toThrow(/global\.\*/)
    expect(() =>
      resolveAssistantModels(
        [{ ...opus, foundationModelId: 'anthropic.claude-haiku-5-5' }],
        undefined,
      ),
    ).toThrow(/not a geo profile/)
    expect(() => resolveAssistantModels([{ ...opus, destinationRegions: [] }], undefined)).toThrow(
      /no destination regions/,
    )
    expect(() => resolveAssistantModels([opus, opus], undefined)).toThrow(/listed twice/)
    expect(() => resolveAssistantModels([opus], 'us.anthropic.claude-haiku-5-5')).toThrow(
      /not in assistantModels/,
    )
    expect(resolveAssistantModels([opus], undefined).defaultModel).toBe(opus.profileId)
  })

  it('accepts the shipped model constants (dotted and versioned ids)', () => {
    const list = [ASSISTANT_KIMI_K3_1, ASSISTANT_OPUS_5, ASSISTANT_NOVA_2_LITE]
    expect(resolveAssistantModels(list, ASSISTANT_KIMI_K3_1.profileId).defaultModel).toBe(
      'us.moonshotai.kimi-k3.1',
    )
  })

  it('exposes a streaming Function URL with in-function auth and CORS left to Hono', () => {
    const t = synth({ corsAllowedOrigins: ['https://pegasus.dolas.dev'] })
    // URL-level CORS would duplicate Access-Control-Allow-Origin next to the
    // Hono middleware's copy, and browsers reject the response.
    t.hasResourceProperties('AWS::Lambda::Url', {
      AuthType: 'NONE',
      InvokeMode: 'RESPONSE_STREAM',
      Cors: Match.absent(),
    })
    // The Hono middleware needs the allowlist on the assistant function itself.
    expect(fnByTimeout(t, 300).Environment.Variables['CORS_ALLOWED_ORIGINS']).toBe(
      'https://pegasus.dolas.dev',
    )
  })

  it('exports the Function URL under a pinned name for the frontend-assets stack', () => {
    const outputs = synth().findOutputs('AssistantUrlExport')
    expect(Object.values(outputs)[0]?.['Export']).toEqual({ Name: 'TestApiAssistant:AssistantUrl' })
  })

  it('is OFF by default: ASSISTANT_ENABLED is absent unless assistantEnabled is set', () => {
    expect(JSON.stringify(synth().findResources('AWS::Lambda::Function'))).not.toContain(
      'ASSISTANT_ENABLED',
    )
    const on = synth({ assistantEnabled: true })
    expect(fnByTimeout(on, 29).Environment.Variables['ASSISTANT_ENABLED']).toBe('true')
    expect(fnByTimeout(on, 300).Environment.Variables['ASSISTANT_ENABLED']).toBe('true')
  })
})

describe('ApiStack — custom events (customEventsEnabled)', () => {
  function synthEnabled() {
    const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } })
    const apiStack = new ApiStack(app, 'TestApiCustomEventsEnabled', {
      env: { account: '111111111111', region: 'us-east-1' },
      customEventsEnabled: true,
    })
    return Template.fromStack(apiStack)
  }

  it('leaves CUSTOM_EVENTS_ENABLED unset on every Lambda by default', () => {
    const fns = synthApiStack().findResources('AWS::Lambda::Function')
    const withFlag = Object.values(fns).filter(
      (fn) => fn.Properties?.Environment?.Variables?.CUSTOM_EVENTS_ENABLED !== undefined,
    )
    if (withFlag.length !== 0) {
      throw new Error(`expected no Lambda to carry CUSTOM_EVENTS_ENABLED, found ${withFlag.length}`)
    }
  })

  it('sets CUSTOM_EVENTS_ENABLED=true on the api Lambda (and its assistant twin) when enabled', () => {
    const fns = synthEnabled().findResources('AWS::Lambda::Function')
    const enabled = Object.values(fns).filter(
      (fn) => fn.Properties?.Environment?.Variables?.CUSTOM_EVENTS_ENABLED === 'true',
    )
    if (enabled.length !== 2) {
      throw new Error(
        `expected exactly 2 Lambdas (api + assistant) with CUSTOM_EVENTS_ENABLED, found ${enabled.length}`,
      )
    }
  })
})

// ---------------------------------------------------------------------------
// Support channel (plans/*/support-channel.md, Phase 1a)
// ---------------------------------------------------------------------------
describe('ApiStack — online payments (paymentsEnabled)', () => {
  type Props = NonNullable<ConstructorParameters<typeof ApiStack>[2]>
  const synth = (props: Partial<Props> = {}) => {
    const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [], env: 'staging' } })
    const stack = new ApiStack(app, 'TestApiPayments', {
      env: { account: '111111111111', region: 'us-east-1' },
      ...props,
    })
    return Template.fromStack(stack)
  }
  const stripeRead = Match.objectLike({
    Action: 'secretsmanager:GetSecretValue',
    Resource: 'arn:aws:secretsmanager:us-east-1:111111111111:secret:pegasus/staging/stripe/*',
  })

  it('is OFF by default: no flag, no Stripe secret grant', () => {
    const t = synth()
    const fns = JSON.stringify(t.findResources('AWS::Lambda::Function'))
    expect(fns).not.toContain('PAYMENTS_ENABLED')
    expect(fns).not.toContain('STRIPE_SECRET_PREFIX')
    expect(JSON.stringify(t.findResources('AWS::IAM::Policy'))).not.toContain('/stripe/')
  })

  it('when enabled: sets the flag, prefix and web URL, and grants READ-ONLY on the prefix', () => {
    const t = synth({ paymentsEnabled: true, paymentsWebUrl: 'https://pegasus-qa.dolas.dev' })
    t.hasResourceProperties('AWS::Lambda::Function', {
      Timeout: 29,
      Environment: {
        Variables: Match.objectLike({
          PAYMENTS_ENABLED: 'true',
          STRIPE_SECRET_PREFIX: 'pegasus/staging/stripe',
          PAYMENTS_WEB_URL: 'https://pegasus-qa.dolas.dev',
        }),
      },
    })
    t.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: Match.objectLike({ Statement: Match.arrayWith([stripeRead]) }),
    })
    // No write actions on Stripe secrets.
    const policies = JSON.stringify(t.findResources('AWS::IAM::Policy'))
    const stripeStatements = policies.split('{"Action"').filter((s) => s.includes('/stripe/'))
    for (const s of stripeStatements) {
      expect(s).not.toMatch(/PutSecretValue|CreateSecret|DeleteSecret/)
    }
  })
})

describe('ApiStack — support channel (supportEnabled)', () => {
  type Props = NonNullable<ConstructorParameters<typeof ApiStack>[2]>
  const synth = (props: Partial<Props> = {}) => {
    const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } })
    const stack = new ApiStack(app, 'TestApiSupport', {
      env: { account: '111111111111', region: 'us-east-1' },
      ...props,
    })
    return Template.fromStack(stack)
  }
  type FnProps = { Timeout: number; Environment?: { Variables?: Record<string, unknown> } }
  /** The API Lambda's env (timeout 29; the assistant twin is 300). */
  const apiEnv = (t: Template): Record<string, unknown> => {
    const fns = Object.values(t.findResources('AWS::Lambda::Function'))
      .map((f) => f['Properties'] as FnProps)
      .filter(
        (p) => p.Timeout === 29 && p.Environment?.Variables?.['COGNITO_JWKS_URL'] !== undefined,
      )
    if (fns.length !== 1) throw new Error(`expected one API Lambda, found ${fns.length}`)
    return fns[0]!.Environment!.Variables!
  }

  it('is OFF by default: no flag, no topic', () => {
    const t = synth()
    expect(JSON.stringify(t.findResources('AWS::Lambda::Function'))).not.toContain('SUPPORT_')
    t.resourceCountIs('AWS::SNS::Topic', 0)
  })

  it('when enabled: sets the flag + admin URL and wires a topic the API may publish to', () => {
    const t = synth({
      supportEnabled: true,
      supportAdminUrl: 'https://admin.pegasus-qa.dolas.dev',
      supportAlertEmail: 'ops@example.com',
    })
    const env = apiEnv(t)
    expect(env['SUPPORT_ENABLED']).toBe('true')
    expect(env['SUPPORT_ADMIN_URL']).toBe('https://admin.pegasus-qa.dolas.dev')
    expect((env['SUPPORT_ALERT_TOPIC_ARN'] as { Ref: string }).Ref).toMatch(/^SupportAlertsTopic/)

    t.hasResourceProperties('AWS::SNS::Topic', { TopicName: 'pegasus-support-alerts' })
    t.hasResourceProperties('AWS::SNS::Subscription', {
      Protocol: 'email',
      Endpoint: 'ops@example.com',
    })
    t.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: Match.objectLike({
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: 'sns:Publish',
            Resource: { Ref: Match.stringLikeRegexp('SupportAlertsTopic') },
          }),
        ]),
      }),
    })
  })

  it('creates the topic without a subscription when no alert email is given', () => {
    const t = synth({ supportEnabled: true })
    t.resourceCountIs('AWS::SNS::Topic', 1)
    t.resourceCountIs('AWS::SNS::Subscription', 0)
  })

  describe('triage worker (Phase 2a)', () => {
    type Fn = { Properties: FnProps & { Handler?: string; ReservedConcurrentExecutions?: number } }
    const triageFns = (t: Template) =>
      Object.entries(t.findResources('AWS::Lambda::Function')).filter(([id]) =>
        id.startsWith('SupportTriageFunction'),
      ) as [string, Fn][]

    it('exists only when support AND the assistant are on', () => {
      expect(triageFns(synth({ supportEnabled: true }))).toHaveLength(0)
      expect(triageFns(synth({ assistantEnabled: true }))).toHaveLength(0)
      const t = synth({ supportEnabled: true })
      expect(apiEnv(t)['SUPPORT_TRIAGE_ENABLED']).toBeUndefined()
    })

    it('when on: a 2-minute worker with no retries, capped concurrency, the API env and an invoke grant', () => {
      const t = synth({ supportEnabled: true, assistantEnabled: true })
      const fns = triageFns(t)
      expect(fns).toHaveLength(1)
      const [id, fn] = fns[0]!
      expect(fn.Properties.Timeout).toBe(120)
      expect(fn.Properties.ReservedConcurrentExecutions).toBe(5)
      const vars = fn.Properties.Environment!.Variables!
      expect(vars['SUPPORT_TRIAGE_ENABLED']).toBe('true')
      expect(vars['SUPPORT_ENABLED']).toBe('true')
      expect(vars['ASSISTANT_MODEL_ID']).toBeDefined()

      t.hasResourceProperties('AWS::Lambda::EventInvokeConfig', {
        FunctionName: { Ref: id },
        MaximumRetryAttempts: 0,
      })

      const env = apiEnv(t)
      expect(env['SUPPORT_TRIAGE_ENABLED']).toBe('true')
      expect(env['SUPPORT_TRIAGE_FUNCTION_NAME']).toEqual({ Ref: id })
      t.hasResourceProperties('AWS::IAM::Policy', {
        PolicyDocument: Match.objectLike({
          Statement: Match.arrayWith([
            Match.objectLike({
              Action: 'lambda:InvokeFunction',
              Resource: { 'Fn::GetAtt': [id, 'Arn'] },
            }),
          ]),
        }),
      })
    })
  })
})

describe('ApiStack — document generation switch (documentGenerationEnabled)', () => {
  const RENDER_ARN =
    'arn:aws:lambda:us-east-1:111111111111:function:pegasus-staging-documents-Render'

  function synth(enabled: boolean | undefined) {
    const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } })
    const env = { account: '111111111111', region: 'us-east-1' }
    const docsStack = new cdk.Stack(app, 'TestDocs', { env })
    const documentRenderFunction = lambda.Function.fromFunctionArn(docsStack, 'Render', RENDER_ARN)
    const apiStack = new ApiStack(app, 'TestApiDocGen', {
      env,
      documentRenderFunction,
      ...(enabled === undefined ? {} : { documentGenerationEnabled: enabled }),
    })
    return Template.fromStack(apiStack)
  }

  const envs = (t: Template) =>
    Object.entries(t.findResources('AWS::Lambda::Function')).map(([id, fn]) => ({
      id,
      vars: (fn.Properties?.Environment?.Variables ?? {}) as Record<string, unknown>,
    }))
  const invokesRender = (t: Template) =>
    JSON.stringify(t.findResources('AWS::IAM::Policy')).includes('pegasus-staging-documents-Render')

  it('is off by default and when false: no flag, no function name, no invoke grant', () => {
    for (const enabled of [undefined, false]) {
      const t = synth(enabled)
      for (const { vars } of envs(t)) {
        expect(vars).not.toHaveProperty('DOCUMENT_GENERATION_ENABLED')
        expect(vars).not.toHaveProperty('DOCUMENT_RENDER_FUNCTION_NAME')
      }
      expect(invokesRender(t)).toBe(false)
    }
  })

  it('sets the flag and render function on the api Lambda ONLY, and lets it invoke', () => {
    const t = synth(true)
    const holders = envs(t).filter((e) => e.vars['DOCUMENT_GENERATION_ENABLED'] === 'true')
    // Not copied to the assistant / support-triage siblings: the api env is near 4 KB.
    expect(holders.map((h) => h.id.replace(/[A-F0-9]{8}$/, ''))).toEqual(['ApiFunction'])
    expect(holders[0]!.vars['DOCUMENT_RENDER_FUNCTION_NAME']).toBe(
      'pegasus-staging-documents-Render',
    )
    expect(invokesRender(t)).toBe(true)
    const docs = JSON.stringify(t.findResources('AWS::IAM::Policy'))
    expect(docs).toContain('lambda:InvokeFunction')
  })
})
