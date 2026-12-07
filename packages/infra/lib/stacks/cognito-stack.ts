// ---------------------------------------------------------------------------
// CognitoStack
//
// Provisions the shared Cognito User Pool used by both the admin portal and
// the tenant-facing web app.
//
// Key design decisions:
//  - Single pool, two app clients. Admins and tenant users live in the same
//    pool, differentiated by the PLATFORM_ADMIN Cognito group. JWTs carry
//    the cognito:groups claim which API middleware reads to enforce access.
//  - MFA is OPTIONAL at the pool level (TOTP only, no SMS). The pre-auth
//    Lambda trigger enforces TOTP for PLATFORM_ADMIN users specifically.
//  - Self-sign-up is disabled. Admin users are created via the guided
//    scripts/create-admin-user.ts script.
//  - SSM parameters at /pegasus/admin/* are kept completely separate from
//    the existing /pegasus/dev/* tenant secrets.
// ---------------------------------------------------------------------------

import * as path from 'path'
import * as cdk from 'aws-cdk-lib'
import * as cognito from 'aws-cdk-lib/aws-cognito'
import * as iam from 'aws-cdk-lib/aws-iam'
import * as lambda from 'aws-cdk-lib/aws-lambda'
import { liveAlias } from '../live-alias'
import * as nodejs from 'aws-cdk-lib/aws-lambda-nodejs'
import * as ssm from 'aws-cdk-lib/aws-ssm'
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager'
import type { Construct } from 'constructs'

// SSM parameters published by dolas-infra holding the branded web domains
// (pegasus[-qa].dolas.dev / admin.pegasus[-qa].dolas.dev). Read at deploy time
// when the corresponding attach*CustomDomain flag is set, so the custom-domain
// URLs can be registered as allowed OAuth callback/logout URLs alongside the
// raw CloudFront ones. Same param names frontend-stack.ts / admin-frontend-
// stack.ts read for the distribution aliases.
const WEB_DOMAIN_NAME_PARAM = '/dolas/pegasus/web/domain-name'
const ADMIN_DOMAIN_NAME_PARAM = '/dolas/pegasus/admin/domain-name'

/**
 * Loopback ports the MoveManager desktop listens on for the Hosted UI redirect
 * (cloud identity I4). The desktop ships the same list; changing it means
 * changing both, and editing the desktop client (see the #518 note below).
 */
export const DESKTOP_LOOPBACK_PORTS = [47615, 47616, 47617] as const

export interface CognitoStackProps extends cdk.StackProps {
  /**
   * CloudFront distributionDomainName token from FrontendStack (e.g. xxx.cloudfront.net, no protocol).
   * When provided, the CloudFront URL is registered as an allowed OAuth callback/logout URL alongside
   * localhost. CDK resolves this cross-stack token via Fn::ImportValue at deploy time.
   */
  readonly tenantDistributionDomain?: string

  /**
   * CloudFront distributionDomainName token from AdminFrontendStack (e.g. xxx.cloudfront.net, no protocol).
   * When provided, the CloudFront URL is registered as an allowed OAuth callback/logout URL alongside
   * localhost. CDK resolves this cross-stack token via Fn::ImportValue at deploy time.
   */
  readonly adminDistributionDomain?: string

  /**
   * When true, the branded tenant web domain (pegasus[-qa].dolas.dev, read from
   * SSM at WEB_DOMAIN_NAME_PARAM) is registered as an allowed tenant OAuth
   * callback/logout URL alongside the raw CloudFront domain. Set for staging /
   * prod where a custom domain is attached; leave false for dev. Without this,
   * sign-out (whose logout_uri is derived from config.json's redirectUri)
   * bounces the browser to the *.cloudfront.net host instead of the brand.
   */
  readonly attachTenantWebCustomDomain?: boolean

  /**
   * When true, the branded admin web domain (admin.pegasus[-qa].dolas.dev, read
   * from SSM at ADMIN_DOMAIN_NAME_PARAM) is registered as an allowed admin OAuth
   * callback/logout URL alongside the raw CloudFront domain. Set for staging /
   * prod; leave false for dev.
   */
  readonly attachAdminWebCustomDomain?: boolean

  /**
   * Verified SES sender address for invite emails (e.g. no-reply@pegasus.dolas.dev).
   * When provided, the user pool sends mail via SES from this address instead of
   * Cognito's generic default sender. The domain part MUST be a verified SES
   * domain identity in this account/region (provisioned by dolas-infra's
   * PegasusSesBootstrapStack) or the pool update fails. When undefined the pool
   * keeps Cognito's default email behavior (dev + un-migrated envs).
   */
  readonly sesFromEmail?: string
}

export class CognitoStack extends cdk.Stack {
  /** The shared Cognito User Pool for all Pegasus auth. */
  public readonly userPool: cognito.UserPool

  /** App client used by the admin portal (OAuth authorization code flow). */
  public readonly adminAppClient: cognito.UserPoolClient

  /**
   * App client used by the tenant-facing web app.
   * OIDC identity providers (Google, GitHub) will be wired up when the main
   * app auth feature is implemented.
   */
  public readonly tenantAppClient: cognito.UserPoolClient

  /**
   * App client used by apps/mobile for SRP-based driver authentication.
   * No client secret — standard practice for mobile clients.
   */
  public readonly mobileAppClient: cognito.UserPoolClient

  /**
   * App client used by the MoveManager desktop (cloud identity I4): password
   * sign-in in-app via InitiateAuth USER_PASSWORD_AUTH; SSO via the Hosted UI in
   * the system browser, Authorization Code + PKCE, loopback redirect. No secret.
   */
  public readonly desktopAppClient: cognito.UserPoolClient

  /**
   * JWKS endpoint URL for the user pool.
   * Injected into the API Lambda so it can verify JWTs without any secret.
   */
  public readonly jwksUrl: string

  /**
   * Cognito Hosted UI base URL (e.g. https://pegasus-123.auth.us-east-1.amazoncognito.com).
   * Injected into frontend config.json at deploy time.
   */
  public readonly hostedUiBaseUrl: string

  constructor(scope: Construct, id: string, props: CognitoStackProps = {}) {
    super(scope, id, props)

    // Construct callback/logout URL arrays from distribution domain tokens.
    // When the domain token is a CloudFormation reference (cross-stack), CDK
    // automatically generates Fn::ImportValue so CloudFormation resolves the
    // real CloudFront hostname before creating/updating the Cognito app client.
    //
    // When a custom domain is attached (staging/prod), the branded host is read
    // from SSM and ALSO registered. The branded URLs are what config.json's
    // redirectUri points at, so they must be allowed or Cognito rejects the
    // post-login callback and post-logout redirect. The CloudFront URLs are kept
    // as harmless fallbacks. dev has no custom domain → CloudFront only.
    const tenantWebDomain = props.attachTenantWebCustomDomain
      ? ssm.StringParameter.valueForStringParameter(this, WEB_DOMAIN_NAME_PARAM)
      : undefined
    const adminWebDomain = props.attachAdminWebCustomDomain
      ? ssm.StringParameter.valueForStringParameter(this, ADMIN_DOMAIN_NAME_PARAM)
      : undefined

    // ⚠ Editing ANY property of the tenant app client below — a callback URL, a
    // logout URL, a token TTL — makes CloudFormation rewrite the
    // AWS::Cognito::UserPoolClient resource, and that resets
    // SupportedIdentityProviders to this template's value (COGNITO only), silently
    // breaking SSO for every tenant. Tenant IdP names are chosen at runtime, so this
    // template can never hold the right list, and omitting the property does not help:
    // UpdateUserPoolClient sets unspecified attributes to their defaults. Upstream bug:
    // aws-cloudformation/cloudformation-coverage-roadmap#676.
    //
    // This bit prod on 2026-07-21 (PR #494 added the logout URLs below; SSO was dead
    // for ~22h). The recovery is in the application, not here:
    // POST /auth/resolve-tenants reconciles the list on every login, so the first
    // sign-in after a deploy repairs it — see reconcileTenantAppClientFromEnv in
    // apps/api/src/lib/cognito-app-client.ts. If you change this client, verify SSO
    // still works after the deploy rather than assuming.
    //
    // /login/signed-out is the middle leg of the wrong-account recovery chain:
    // Cognito returns there after clearing its own session so the SPA can forward
    // the user to their IdP's end-session endpoint (Cognito's /logout does not
    // touch the upstream IdP session). It must be registered here or Cognito
    // rejects the logout_uri. Its own route: apps/tenant-web/src/routes/login.signed-out.tsx
    const tenantCallbackUrls = ['http://localhost:5173/login/callback']
    const tenantLogoutUrls = [
      'http://localhost:5173/login',
      'http://localhost:5173/login/signed-out',
    ]
    if (props.tenantDistributionDomain) {
      tenantCallbackUrls.push(`https://${props.tenantDistributionDomain}/login/callback`)
      tenantLogoutUrls.push(`https://${props.tenantDistributionDomain}/login`)
      tenantLogoutUrls.push(`https://${props.tenantDistributionDomain}/login/signed-out`)
    }
    if (tenantWebDomain) {
      tenantCallbackUrls.push(`https://${tenantWebDomain}/login/callback`)
      tenantLogoutUrls.push(`https://${tenantWebDomain}/login`)
      tenantLogoutUrls.push(`https://${tenantWebDomain}/login/signed-out`)
    }

    const adminCallbackUrls = ['http://localhost:5174/auth/callback']
    const adminLogoutUrls = ['http://localhost:5174/login']
    if (props.adminDistributionDomain) {
      adminCallbackUrls.push(`https://${props.adminDistributionDomain}/auth/callback`)
      adminLogoutUrls.push(`https://${props.adminDistributionDomain}/login`)
    }
    if (adminWebDomain) {
      adminCallbackUrls.push(`https://${adminWebDomain}/auth/callback`)
      adminLogoutUrls.push(`https://${adminWebDomain}/login`)
    }
    // -------------------------------------------------------------------------
    // Pre-Authentication Lambda trigger
    //
    // Created before the pool to avoid circular stack references. The pool ARN
    // (needed for IAM permissions) and pool ID (needed as env var) are added
    // after the pool is constructed.
    // -------------------------------------------------------------------------
    const preAuthFn = new nodejs.NodejsFunction(this, 'PreAuthFunction', {
      functionName: `pegasus-cognito-pre-auth-${this.stackName}`,
      runtime: lambda.Runtime.NODEJS_24_X,
      // Entry point is in apps/api so Lambda code stays alongside app code.
      entry: path.join(__dirname, '../../../../apps/api/src/cognito/pre-auth.ts'),
      handler: 'handler',
      bundling: {
        minify: true,
        sourceMap: true,
        // @aws-sdk/* is available in the Lambda Node.js 20 runtime; exclude
        // from bundle to keep the deployment package small.
        externalModules: ['@aws-sdk/*'],
      },
      memorySize: 128,
      timeout: cdk.Duration.seconds(5),
    })

    // ---------------------------------------------------------------------------
    // Secrets Manager: externally-managed Neon connection string (for Pre-Token Lambda)
    // ---------------------------------------------------------------------------
    const envName = (this.node.tryGetContext('env') as string | undefined) ?? 'dev'
    const dbSecret = secretsmanager.Secret.fromSecretNameV2(
      this,
      'NeonDatabaseUrl',
      `pegasus/${envName}/database-url`,
    )

    // -------------------------------------------------------------------------
    // Pre-Token-Generation Lambda trigger
    //
    // Fires after successful authentication but before the token is securely
    // minted. Injects `custom:tenantId` and `custom:role`.
    // -------------------------------------------------------------------------
    const preTokenFn = new nodejs.NodejsFunction(this, 'PreTokenFunction', {
      functionName: `pegasus-cognito-pre-token-${this.stackName}`,
      runtime: lambda.Runtime.NODEJS_24_X,
      entry: path.join(__dirname, '../../../../apps/api/src/cognito/pre-token.ts'),
      handler: 'handler',
      environment: {
        NODE_ENV: 'production',
        DATABASE_URL_SECRET_ID: dbSecret.secretName,
      },
      bundling: {
        minify: true,
        sourceMap: true,
        externalModules: ['@aws-sdk/*'],
      },
      memorySize: 256,
      timeout: cdk.Duration.seconds(15),
    })

    dbSecret.grantRead(preTokenFn)

    // -------------------------------------------------------------------------
    // Pre-Sign-Up Lambda trigger
    //
    // Fires before a user is created. On PreSignUp_ExternalProvider it links the
    // new federated identity to the person's existing native user in the SAME
    // tenant, so one person keeps one Cognito user and one stable `sub`.
    // Without it Cognito creates a second user (it does not enforce email
    // uniqueness for federated identities), which splits the `sub` and silently
    // breaks audit attribution and driver scoping.
    //
    // Needs DB reach for the same reason as preTokenFn: TenantSsoProvider maps
    // the provider to its owning tenant, and TenantUser is the roster that says
    // whether the email may be linked there at all.
    // -------------------------------------------------------------------------
    const preSignUpFn = new nodejs.NodejsFunction(this, 'PreSignUpFunction', {
      functionName: `pegasus-cognito-pre-sign-up-${this.stackName}`,
      runtime: lambda.Runtime.NODEJS_24_X,
      entry: path.join(__dirname, '../../../../apps/api/src/cognito/pre-sign-up.ts'),
      handler: 'handler',
      environment: {
        NODE_ENV: 'production',
        DATABASE_URL_SECRET_ID: dbSecret.secretName,
      },
      bundling: {
        minify: true,
        sourceMap: true,
        externalModules: ['@aws-sdk/*'],
      },
      memorySize: 256,
      timeout: cdk.Duration.seconds(15),
    })

    dbSecret.grantRead(preSignUpFn)

    // The linking Lambda needs its OWN grant — it is not the API function, and
    // the API never calls these actions (apps/api's cognito-idp grants in
    // api-stack.ts are for its own direct calls only).
    //
    // As with preAuthFn below, the wildcard ARN is deliberate: referencing
    // this.userPool.userPoolArn here would create a CloudFormation circular
    // dependency (UserPool → PreSignUpFunction (trigger) → IAM Policy → UserPool).
    // The role's trust policy already scopes it to this account and region.
    preSignUpFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          // Find the native user to link to (email → the pool's UUID Username).
          'cognito-idp:ListUsers',
          // The link itself.
          'cognito-idp:AdminLinkProviderForUser',
        ],
        resources: [`arn:aws:cognito-idp:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:userpool/*`],
      }),
    )

    // -------------------------------------------------------------------------
    // Custom-Message Lambda trigger
    //
    // Rewrites the AdminCreateUser invite email so the recipient gets a
    // tenant-aware subject + body and a link to the correct login page.
    // Other CustomMessage_* sources (forgot password, resend code, etc.) pass
    // through untouched so Cognito's default emails still go out.
    //
    // Tenant context is supplied by the calling API handler via ClientMetadata.
    // The trigger reads its login URL bases from SSM (cold-start cached) and
    // falls back to env-var URLs in dev where SSM may be empty.
    // -------------------------------------------------------------------------
    const customMessageFn = new nodejs.NodejsFunction(this, 'CustomMessageFunction', {
      functionName: `pegasus-cognito-custom-message-${this.stackName}`,
      runtime: lambda.Runtime.NODEJS_24_X,
      entry: path.join(__dirname, '../../../../apps/api/src/cognito/custom-message.ts'),
      handler: 'handler',
      environment: {
        NODE_ENV: 'production',
        // Dev/CI fallback values used when the SSM parameters are empty.
        // Production deploys overwrite the SSM values, so these fallbacks
        // never appear in real invite emails.
        TENANT_LOGIN_URL_FALLBACK: 'http://localhost:5173',
        ADMIN_LOGIN_URL_FALLBACK: 'http://localhost:5174',
      },
      bundling: {
        minify: true,
        sourceMap: true,
        externalModules: ['@aws-sdk/*'],
      },
      memorySize: 128,
      timeout: cdk.Duration.seconds(5),
    })

    // Grant the trigger read access to the front-end domain-name SSM parameters.
    // String-literal ARNs (no construct refs) preserve the no-circular-dependency
    // rule, mirroring the pre-token Lambda's IAM grant above.
    customMessageFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['ssm:GetParameter'],
        resources: [
          `arn:aws:ssm:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:parameter/dolas/pegasus/web/domain-name`,
          `arn:aws:ssm:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:parameter/dolas/pegasus/admin/domain-name`,
        ],
      }),
    )

    // Grant the pre-token Lambda read access to the admin client ID SSM parameter.
    // The Lambda reads this at cold start to distinguish admin-app from tenant-app
    // token requests via callerContext.clientId.
    //
    // NOTE: We use a string-literal ARN rather than referencing the SSM construct
    // (created later in this stack). Referencing the construct would create a
    // CloudFormation circular dependency:
    //   Lambda → SSM Param → UserPoolClient → UserPool → Lambda (trigger)
    // The literal ARN is safe — the parameter name is a well-known constant.
    preTokenFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['ssm:GetParameter'],
        resources: [
          `arn:aws:ssm:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:parameter/pegasus/admin/cognito-admin-client-id`,
        ],
      }),
    )

    // -------------------------------------------------------------------------
    // Invite-email sender
    //
    // When a verified SES sender is supplied, the pool sends mail via SES from
    // the Pegasus domain (no-reply@pegasus[-qa].dolas.dev) so invites come from
    // the same domain as the apps. The from-address's domain must already be a
    // verified SES domain identity in this account/region (owned by dolas-infra)
    // — Cognito validates it at deploy time. When undefined the pool falls back
    // to Cognito's default sender (dev + envs not yet migrated).
    // -------------------------------------------------------------------------
    const email = props.sesFromEmail
      ? cognito.UserPoolEmail.withSES({
          fromEmail: props.sesFromEmail,
          fromName: 'Pegasus',
          sesRegion: this.region,
          sesVerifiedDomain: props.sesFromEmail.split('@')[1],
        })
      : undefined

    // -------------------------------------------------------------------------
    // User Pool
    // -------------------------------------------------------------------------
    // Each trigger is invoked through its `live` alias (lib/live-alias.ts), so
    // sign-in never runs a half-deployed trigger. CDK's own invoke grant on each
    // alias names this pool's ARN, so CloudFormation can only create it after
    // the pool update that points the triggers at the aliases: tenant sign-ins
    // would fail in between. These grants (any pool in this account, the same
    // scope as the pre-auth Cognito policy below) exist before that update.
    const triggerAliases = {
      preAuthentication: liveAlias(preAuthFn),
      preTokenGeneration: liveAlias(preTokenFn),
      customMessage: liveAlias(customMessageFn),
      preSignUp: liveAlias(preSignUpFn),
    }
    const triggerGrants = Object.values(triggerAliases).map((alias) => {
      alias.addPermission('CognitoInvokeBeforePoolUpdate', {
        principal: new iam.ServicePrincipal('cognito-idp.amazonaws.com'),
        sourceAccount: cdk.Aws.ACCOUNT_ID,
        sourceArn: `arn:aws:cognito-idp:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:userpool/*`,
      })
      return alias.node.findChild('CognitoInvokeBeforePoolUpdate') as lambda.CfnPermission
    })

    this.userPool = new cognito.UserPool(this, 'UserPool', {
      userPoolName: 'pegasus-user-pool',
      // SES sender when migrated; otherwise Cognito's default email behavior.
      ...(email ? { email } : {}),
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      autoVerify: { email: true },
      // -----------------------------------------------------------------------
      // Custom attributes
      //
      // `custom:roles` carries the JSON-encoded Cedar role-group memberships
      // emitted by the pre-token Lambda. AVP IsAuthorizedWithToken reads it
      // directly via the IdentitySource cognitoUserPoolConfiguration mapping.
      //
      // `custom:tenantId` and `custom:role` are intentionally NOT declared
      // here — they are written exclusively as pre-token claim overrides
      // (Cognito allows undeclared `custom:*` claim names in
      // claimsOverrideDetails). We declare `custom:roles` to make its
      // contract explicit and bound the maximum length at the pool level.
      // -----------------------------------------------------------------------
      customAttributes: {
        roles: new cognito.StringAttribute({ minLen: 0, maxLen: 2048, mutable: true }),
      },
      // TOTP MFA is optional at the pool level. The pre-auth trigger enforces
      // it for PLATFORM_ADMIN users. SMS is disabled — no SNS setup required.
      mfa: cognito.Mfa.OPTIONAL,
      mfaSecondFactor: { sms: false, otp: true },
      // Source of truth for the rules surfaced to users by
      // PASSWORD_POLICY_MESSAGE in packages/auth/src/cognito-client.ts —
      // update that sentence if these requirements change.
      passwordPolicy: {
        minLength: 12,
        requireLowercase: true,
        requireUppercase: true,
        requireDigits: true,
        requireSymbols: true,
        tempPasswordValidity: cdk.Duration.days(7),
      },
      lambdaTriggers: {
        ...triggerAliases,
      },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      // RETAIN: user accounts must survive stack updates and accidental
      // `cdk destroy` runs.
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    })
    // On the pool resource only: node.addDependency would also reach the app
    // clients (children of the pool construct), which stay frozen.
    const cfnUserPool = this.userPool.node.defaultChild as cognito.CfnUserPool
    for (const grant of triggerGrants) cfnUserPool.addDependency(grant)

    // Grant the trigger the minimum Cognito API permissions it needs to check
    // group membership and MFA enrollment status.
    //
    // NOTE: We intentionally use a wildcard ARN (scoped to account + region)
    // rather than this.userPool.userPoolArn. Referencing the pool ARN token
    // here creates a CloudFormation circular dependency:
    //   UserPool → PreAuthFunction (trigger) → IAM Policy → UserPool (ARN)
    // The wildcard is safe because the Lambda's execution role is already
    // scoped to this account and region by its IAM role trust policy.
    preAuthFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['cognito-idp:AdminGetUser', 'cognito-idp:AdminListGroupsForUser'],
        resources: [`arn:aws:cognito-idp:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:userpool/*`],
      }),
    )

    // USER_POOL_ID is NOT injected as an env var here. Cognito passes the pool
    // ID on every trigger event (event.userPoolId), which the Lambda reads
    // directly. Injecting it via addEnvironment would create another cycle:
    //   UserPool → PreAuthFunction → env var token → UserPool

    // -------------------------------------------------------------------------
    // PLATFORM_ADMIN group
    // -------------------------------------------------------------------------
    new cognito.CfnUserPoolGroup(this, 'PlatformAdminGroup', {
      userPoolId: this.userPool.userPoolId,
      groupName: 'PLATFORM_ADMIN',
      description: 'Platform administrators with full access to the Pegasus admin portal.',
      // No IAM role — the group is used for JWT claims only, not AWS permissions.
    })

    // -------------------------------------------------------------------------
    // Hosted UI domain
    //
    // Format: https://pegasus-<accountId>.auth.<region>.amazoncognito.com
    // Using the account ID as a suffix guarantees global uniqueness since
    // account IDs are globally unique across all AWS accounts.
    // -------------------------------------------------------------------------
    const hostedUiDomain = this.userPool.addDomain('HostedUiDomain', {
      cognitoDomain: {
        domainPrefix: `pegasus-${cdk.Aws.ACCOUNT_ID}`,
      },
    })

    // -------------------------------------------------------------------------
    // Admin app client
    //
    // Used by apps/admin-web (OAuth authorization code grant, no client secret).
    // Refresh token validity is set to the minimum (1 hour) since the admin
    // portal stores tokens in sessionStorage which is cleared on tab close,
    // making refresh tokens effectively unused.
    // -------------------------------------------------------------------------
    this.adminAppClient = this.userPool.addClient('AdminAppClient', {
      userPoolClientName: 'admin-app-client',
      generateSecret: false,
      preventUserExistenceErrors: true,
      authFlows: {
        // userSrp: ALLOW_USER_SRP_AUTH — required by the Cognito Hosted UI.
        // The Hosted UI uses SRP internally to drive its login form regardless
        // of which flows the SPA uses via the API. Without this, the Hosted UI
        // shows "An error was encountered with the requested page" before the
        // login form even renders.
        userSrp: true,
        // userPassword: ALLOW_USER_PASSWORD_AUTH — retained so the
        // scripts/create-admin-user.ts script can open an auth session with
        // ADMIN_USER_PASSWORD_AUTH to enroll TOTP before MFA is required.
        userPassword: true,
        // adminUserPassword: ALLOW_ADMIN_USER_PASSWORD_AUTH — same reason.
        adminUserPassword: true,
      },
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.EMAIL, cognito.OAuthScope.OPENID, cognito.OAuthScope.PROFILE],
        callbackUrls: [...adminCallbackUrls],
        logoutUrls: [...adminLogoutUrls],
      },
      idTokenValidity: cdk.Duration.hours(1),
      accessTokenValidity: cdk.Duration.hours(1),
      refreshTokenValidity: cdk.Duration.hours(1), // Cognito minimum
      enableTokenRevocation: true,
    })

    // -------------------------------------------------------------------------
    // Tenant app client
    //
    // Used by apps/tenant-web for the tenant SSO login flow.
    //
    // Design decisions:
    //   - generateSecret: false — PKCE-only flow; no client secret in the browser.
    //   - No SRP/password flows — tenant users must authenticate via a registered
    //     IdP through the Hosted UI. Direct username/password login is not
    //     offered to tenant users; that path is reserved for admin accounts.
    //   - idTokenValidity: 8h — matches a typical working day session.
    //   - refreshTokenValidity: 30d — allows silent re-auth across days; the
    //     backend will reject expired ID tokens (exp check in validate-token).
    //
    // Adding a new tenant environment (staging, prod):
    //   Pass the CloudFront domain URL in tenantCallbackUrls / tenantLogoutUrls.
    // -------------------------------------------------------------------------
    this.tenantAppClient = this.userPool.addClient('TenantAppClient', {
      userPoolClientName: 'tenant-app-client',
      generateSecret: false,
      preventUserExistenceErrors: true,
      authFlows: {
        // USER_PASSWORD_AUTH: allows tenant admin users to sign in with
        // email + password directly (no Hosted UI redirect) before their
        // organization's SSO is configured. Regular tenant users still
        // authenticate via the PKCE/SSO flow — this flow is only reachable
        // from the login page when no SSO providers exist for the tenant.
        userPassword: true,
      },
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.EMAIL, cognito.OAuthScope.OPENID, cognito.OAuthScope.PROFILE],
        callbackUrls: [...tenantCallbackUrls],
        logoutUrls: [...tenantLogoutUrls],
      },
      idTokenValidity: cdk.Duration.hours(8),
      accessTokenValidity: cdk.Duration.hours(8),
      refreshTokenValidity: cdk.Duration.days(30),
    })

    // -------------------------------------------------------------------------
    // Mobile app client
    //
    // Used by apps/mobile for driver authentication via SRP (password) and
    // OAuth2 Authorization Code + PKCE (SSO).
    //
    // Design decisions:
    //   - generateSecret: false — public client; no secret in the mobile app.
    //   - authFlows: { userSrp: true, userPassword: true } — userPassword is
    //     the primary password flow (direct REST API call, fast). userSrp is
    //     retained for Hosted UI compatibility during SSO flows.
    //   - oAuth: authorization code grant with PKCE — used for SSO logins.
    //     The mobile app opens the Cognito Hosted UI in a system browser,
    //     passing identity_provider to route directly to the IdP. The callback
    //     deep link (movingapp://auth/callback) returns the authorization code.
    //   - idTokenValidity: 8h / accessTokenValidity: 8h — matches a driver shift.
    //   - refreshTokenValidity: 30d — allows drivers to stay logged in across days.
    //   - enableTokenRevocation: true — consistent with other clients.
    // -------------------------------------------------------------------------
    this.mobileAppClient = this.userPool.addClient('MobileAppClient', {
      userPoolClientName: 'mobile-app-client',
      generateSecret: false,
      authFlows: { userSrp: true, userPassword: true },
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.EMAIL, cognito.OAuthScope.OPENID, cognito.OAuthScope.PROFILE],
        callbackUrls: ['movingapp://auth/callback'],
        logoutUrls: ['movingapp://auth/logout'],
      },
      idTokenValidity: cdk.Duration.hours(8),
      accessTokenValidity: cdk.Duration.hours(8),
      refreshTokenValidity: cdk.Duration.days(30),
      enableTokenRevocation: true,
    })

    // -------------------------------------------------------------------------
    // Desktop app client (cloud identity I4)
    //
    // Used by the MoveManager desktop. SSO sign-in goes through the Cognito
    // Hosted UI in the system browser (RFC 8252: Authorization Code + PKCE,
    // loopback redirect). Password sign-in is in-app: the desktop calls
    // InitiateAuth USER_PASSWORD_AUTH directly, exactly as tenant-web does. The
    // desktop then exchanges its ID token at POST /api/v1/desktop/session for a
    // pegII token for one company.
    //
    //   - generateSecret: false — public client; nothing secret ships in the exe.
    //   - ExplicitAuthFlows pinned to USER_PASSWORD_AUTH + REFRESH_TOKEN_AUTH.
    //     Password sign-in must NOT go through the Hosted UI password page: that
    //     yields TokenGeneration_HostedAuth, which pre-token treats as federated
    //     for any user with a linked identity and resolves to identities[0]'s
    //     tenant instead of the select-tenant choice (the 2026-10-08 QMM live
    //     test failed exactly so; see pre-token.ts). InitiateAuth yields
    //     TokenGeneration_Authentication, where select-tenant wins. CDK renders
    //     NO ExplicitAuthFlows for `authFlows: {}`, and Cognito then applies its
    //     defaults (SRP + CUSTOM + refresh), so the override is load-bearing.
    //   - preventUserExistenceErrors: as the tenant and admin clients — a wrong
    //     email can't be told from a wrong password.
    //   - callbackUrls: Cognito matches callback URLs EXACTLY (no wildcard
    //     port), so three fixed loopback ports are registered; the desktop
    //     listens on the first free one.
    //   - 1h ID/access tokens: the desktop renews silently with the 30d refresh
    //     token.
    //
    // ⚠ Same #494/#518 trap as the tenant client above: ANY later edit to this
    // client resets its SupportedIdentityProviders to COGNITO. SSO IdPs are
    // attached at runtime (apps/api/src/lib/cognito-app-client.ts), and
    // POST /auth/resolve-tenants reconciles this client too. A new client is
    // added rather than editing an existing one; the cognito-stack test pins the
    // other three clients' properties. Editing THIS client (as the password
    // sign-in change did) resets its IdPs once; that's accepted because the
    // desktop always calls resolve-tenants before a sign-in, which re-adds the
    // tenant's providers. Verify with describe-user-pool-client after deploy.
    // -------------------------------------------------------------------------
    this.desktopAppClient = this.userPool.addClient('DesktopAppClient', {
      userPoolClientName: 'desktop-app-client',
      generateSecret: false,
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.EMAIL, cognito.OAuthScope.OPENID, cognito.OAuthScope.PROFILE],
        callbackUrls: DESKTOP_LOOPBACK_PORTS.map((p) => `http://localhost:${p}/callback`),
        logoutUrls: DESKTOP_LOOPBACK_PORTS.map((p) => `http://localhost:${p}/signed-out`),
      },
      idTokenValidity: cdk.Duration.hours(1),
      accessTokenValidity: cdk.Duration.hours(1),
      refreshTokenValidity: cdk.Duration.days(30),
      enableTokenRevocation: true,
      preventUserExistenceErrors: true,
    })
    ;(this.desktopAppClient.node.defaultChild as cognito.CfnUserPoolClient).addPropertyOverride(
      'ExplicitAuthFlows',
      ['ALLOW_USER_PASSWORD_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH'],
    )

    // -------------------------------------------------------------------------
    // JWKS URL
    //
    // This is a public endpoint; no secret is required to fetch it. The API
    // Lambda uses it to verify JWT signatures without network calls after the
    // first request (keys are cached in-process by the jose library).
    // -------------------------------------------------------------------------
    this.jwksUrl = `https://cognito-idp.${this.region}.amazonaws.com/${this.userPool.userPoolId}/.well-known/jwks.json`
    this.hostedUiBaseUrl = hostedUiDomain.baseUrl()

    // -------------------------------------------------------------------------
    // SSM Parameters — /pegasus/admin/* (separate from /pegasus/dev/*)
    // -------------------------------------------------------------------------
    new ssm.StringParameter(this, 'UserPoolIdParam', {
      parameterName: '/pegasus/admin/cognito-user-pool-id',
      stringValue: this.userPool.userPoolId,
      description: 'Pegasus Cognito User Pool ID',
    })

    new ssm.StringParameter(this, 'AdminClientIdParam', {
      parameterName: '/pegasus/admin/cognito-admin-client-id',
      stringValue: this.adminAppClient.userPoolClientId,
      description: 'Pegasus admin portal Cognito app client ID',
    })

    new ssm.StringParameter(this, 'HostedUiDomainParam', {
      parameterName: '/pegasus/admin/cognito-hosted-ui-domain',
      stringValue: hostedUiDomain.baseUrl(),
      description:
        'Pegasus Cognito Hosted UI base URL (e.g. https://pegasus-123.auth.us-east-1.amazoncognito.com)',
    })

    // Tenant app client parameters — used by the API Lambda for ID token audience
    // validation (COGNITO_TENANT_CLIENT_ID) and by the web app build pipeline.
    new ssm.StringParameter(this, 'TenantClientIdParam', {
      parameterName: '/pegasus/tenant/cognito-client-id',
      stringValue: this.tenantAppClient.userPoolClientId,
      description: 'Pegasus tenant app client ID (no secret — PKCE only)',
    })

    new ssm.StringParameter(this, 'MobileClientIdParam', {
      parameterName: '/pegasus/mobile/cognito-client-id',
      stringValue: this.mobileAppClient.userPoolClientId,
      description: 'Pegasus mobile app client ID (no secret — SRP only)',
    })

    new ssm.StringParameter(this, 'DesktopClientIdParam', {
      parameterName: '/pegasus/desktop/cognito-client-id',
      stringValue: this.desktopAppClient.userPoolClientId,
      description: 'Pegasus desktop (MoveManager) app client ID (no secret — PKCE only)',
    })

    new ssm.StringParameter(this, 'JwksUrlParam', {
      parameterName: '/pegasus/cognito/jwks-url',
      stringValue: this.jwksUrl,
      description: 'Pegasus Cognito JWKS endpoint URL for JWT signature verification',
    })

    // -------------------------------------------------------------------------
    // CloudFormation Outputs
    // -------------------------------------------------------------------------
    new cdk.CfnOutput(this, 'UserPoolId', {
      value: this.userPool.userPoolId,
      exportName: 'PegasusCognitoUserPoolId',
    })

    new cdk.CfnOutput(this, 'AdminClientId', {
      value: this.adminAppClient.userPoolClientId,
      exportName: 'PegasusCognitoAdminClientId',
    })

    // ---------------------------------------------------------------------------
    // Pinned cross-stack export for AdminFrontendAssetsStack.
    //
    // Background: the consumer originally took the admin client ID via a
    // construct-level cross-stack reference (cognitoStack.adminAppClient
    // .userPoolClientId), which made CDK auto-generate the output logical ID
    // ExportsOutputRefUserPoolAdminAppClientCD59D22143082BED. That auto ID
    // empirically drifted across CDK minor versions, which CFN reports as
    // "Cannot delete export … as it is in use by pegasus-…-admin-frontend-
    // assets" and blocks every cognito-stack update.
    //
    // Same fix as b88d9c3 for the frontend pair: declare an explicit CfnOutput,
    // pin its logical ID + export name to the previously auto-generated value,
    // and switch the consumer to cdk.Fn.importValue against the same string.
    // CFN sees the export name unchanged, so the next update is a no-op for
    // the export contract.
    // ---------------------------------------------------------------------------
    const adminClientRefExport = new cdk.CfnOutput(this, 'AssetsAdminClientRefExport', {
      value: this.adminAppClient.userPoolClientId,
      exportName: `${this.stackName}:ExportsOutputRefUserPoolAdminAppClientCD59D22143082BED`,
    })
    adminClientRefExport.overrideLogicalId('ExportsOutputRefUserPoolAdminAppClientCD59D22143082BED')

    new cdk.CfnOutput(this, 'TenantClientId', {
      value: this.tenantAppClient.userPoolClientId,
      exportName: 'PegasusCognitoTenantClientId',
    })

    new cdk.CfnOutput(this, 'MobileClientId', {
      value: this.mobileAppClient.userPoolClientId,
      exportName: 'PegasusCognitoMobileClientId',
    })

    new cdk.CfnOutput(this, 'DesktopClientId', {
      value: this.desktopAppClient.userPoolClientId,
      exportName: 'PegasusCognitoDesktopClientId',
    })

    new cdk.CfnOutput(this, 'HostedUiBaseUrl', {
      value: hostedUiDomain.baseUrl(),
      exportName: 'PegasusCognitoHostedUiBaseUrl',
    })

    new cdk.CfnOutput(this, 'JwksUrl', {
      value: this.jwksUrl,
      exportName: 'PegasusCognitoJwksUrl',
    })

    // ---------------------------------------------------------------------------
    // Pinned cross-stack exports for ApiStack + FrontendAssetsStack +
    // AdminFrontendAssetsStack.
    //
    // Same drift problem b88d9c3 / dbda2dd / the apiEndpoint pin already fixed
    // on adjacent edges: every consumer that holds a construct-level reference
    // into CognitoStack (e.g. cognitoStack.userPool.userPoolId) makes CDK
    // auto-generate an output logical ID like
    // ExportsOutputRefUserPool6BA7E5F296FD7236. That ID is not a stable
    // contract — it's a hash of the construct path that has empirically
    // drifted across CDK minor versions, and once it drifts CFN refuses to
    // delete the old export while the consuming stack still imports it,
    // blocking every cognito-stack update.
    //
    // Fix: declare explicit CfnOutputs whose logicalId + exportName are pinned
    // to the previously auto-generated values, and switch every consumer to
    // cdk.Fn.importValue against the same strings. CFN sees the export
    // contract as unchanged, so the next deploy is a no-op for these exports.
    //
    // The four pinned refs:
    //   - UserPool (consumed by api-stack, frontend-assets-stack)
    //   - TenantAppClient (api-stack, frontend-assets-stack)
    //   - MobileAppClient (api-stack)
    //   - HostedUiDomain (api-stack, frontend-assets-stack,
    //                     admin-frontend-assets-stack — Refs the
    //                     UserPoolDomain only; consumers reconstruct the
    //                     full https://…amazoncognito.com URL via Fn::Join)
    //
    // jwksUrl reuses the UserPool ref above — no separate export needed.
    // ---------------------------------------------------------------------------
    const userPoolRefExport = new cdk.CfnOutput(this, 'AssetsUserPoolRefExport', {
      value: this.userPool.userPoolId,
      exportName: `${this.stackName}:ExportsOutputRefUserPool6BA7E5F296FD7236`,
    })
    userPoolRefExport.overrideLogicalId('ExportsOutputRefUserPool6BA7E5F296FD7236')

    const tenantClientRefExport = new cdk.CfnOutput(this, 'AssetsTenantClientRefExport', {
      value: this.tenantAppClient.userPoolClientId,
      exportName: `${this.stackName}:ExportsOutputRefUserPoolTenantAppClientA86A3129C4F3A42A`,
    })
    tenantClientRefExport.overrideLogicalId(
      'ExportsOutputRefUserPoolTenantAppClientA86A3129C4F3A42A',
    )

    const mobileClientRefExport = new cdk.CfnOutput(this, 'AssetsMobileClientRefExport', {
      value: this.mobileAppClient.userPoolClientId,
      exportName: `${this.stackName}:ExportsOutputRefUserPoolMobileAppClient2650C7F34B844422`,
    })
    mobileClientRefExport.overrideLogicalId(
      'ExportsOutputRefUserPoolMobileAppClient2650C7F34B844422',
    )

    // Desktop client (I4): born explicit, so its logical ID + export name are
    // chosen here rather than pinned to a CDK auto-generated hash.
    const desktopClientRefExport = new cdk.CfnOutput(this, 'AssetsDesktopClientRefExport', {
      value: this.desktopAppClient.userPoolClientId,
      exportName: `${this.stackName}:DesktopAppClientRefExport`,
    })
    desktopClientRefExport.overrideLogicalId('DesktopAppClientRefExport')

    const hostedUiDomainRefExport = new cdk.CfnOutput(this, 'AssetsHostedUiDomainRefExport', {
      value: hostedUiDomain.domainName,
      exportName: `${this.stackName}:ExportsOutputRefUserPoolHostedUiDomainE021B0B644BA1D58`,
    })
    hostedUiDomainRefExport.overrideLogicalId(
      'ExportsOutputRefUserPoolHostedUiDomainE021B0B644BA1D58',
    )
  }
}
