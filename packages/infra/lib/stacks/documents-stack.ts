// ---------------------------------------------------------------------------
// DocumentsStack
//
// Owns the S3 bucket used by the document management system and the converter
// Lambda that generates thumbnail/web variants from uploaded originals.
//
// The converter Lambda is triggered by S3 ObjectCreated events. It filters
// for keys containing `/original/` (mid-key segment — S3 prefix filters
// can't match this, so the filter runs in the Lambda itself).
//
// It also owns the document RENDER Lambda (Typst → PDF; apps/api/src/
// lambda-document-render.ts). That one is pure compute over untrusted
// templates, so it runs with NO network (isolated subnets, no NAT, no VPC
// endpoints, a security group with no egress), no DB secret and no S3 grant.
// See plans/completed/typst-render.md K3.
// ---------------------------------------------------------------------------

import * as path from 'path'
import * as cdk from 'aws-cdk-lib'
import * as ec2 from 'aws-cdk-lib/aws-ec2'
import * as lambda from 'aws-cdk-lib/aws-lambda'
import { liveAlias } from '../live-alias'
import * as logs from 'aws-cdk-lib/aws-logs'
import * as nodejs from 'aws-cdk-lib/aws-lambda-nodejs'
import * as s3 from 'aws-cdk-lib/aws-s3'
import * as s3n from 'aws-cdk-lib/aws-s3-notifications'
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager'
import { type Construct } from 'constructs'

export class DocumentsStack extends cdk.Stack {
  public readonly bucket: s3.IBucket
  /**
   * Signed e-sign records (customer portal Phase 2b, plans/completed/esign.md
   * E2): versioned, Object Lock in GOVERNANCE mode with a 3-year default.
   */
  public readonly signedRecordsBucket: s3.IBucket
  /** Synchronously invoked by the API's document generation (Phase 2). */
  public readonly renderFunction: lambda.IFunction

  constructor(scope: Construct, id: string, props: cdk.StackProps = {}) {
    super(scope, id, props)

    const bucket = new s3.Bucket(this, 'DocumentsBucket', {
      bucketName: `pegasus-documents-${cdk.Stack.of(this).account}-${this.region}`,
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      versioned: true,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      cors: [
        {
          allowedMethods: [s3.HttpMethods.PUT, s3.HttpMethods.GET, s3.HttpMethods.HEAD],
          allowedOrigins: ['*'],
          allowedHeaders: ['*'],
          exposedHeaders: ['ETag'],
          maxAge: 3000,
        },
      ],
      lifecycleRules: [
        {
          id: 'transition-to-intelligent-tiering',
          enabled: true,
          transitions: [
            {
              storageClass: s3.StorageClass.INTELLIGENT_TIERING,
              transitionAfter: cdk.Duration.days(90),
            },
          ],
        },
        {
          // Workflow blobs (sdk-feedback/0025) are transient staging bytes — a
          // document about to be uploaded to a partner, or a fetched image on its
          // way into a projection. Expire them so the bucket is not an unbounded
          // dumping ground; this is also the TTL the blob capability advertises.
          id: 'expire-workflow-blobs',
          enabled: true,
          prefix: 'blobs/',
          expiration: cdk.Duration.days(7),
          // Bucket is versioned — reap the noncurrent versions too so an
          // overwrite/delete doesn't leave the bytes lingering past the TTL.
          noncurrentVersionExpiration: cdk.Duration.days(1),
        },
      ],
    })

    this.bucket = bucket

    // ---------------------------------------------------------------------------
    // Signed records (e-sign). A SEPARATE bucket because Object Lock applies to
    // the whole bucket and can never be turned off again: the documents bucket
    // holds drafts, uploads and 7-day blobs that must stay deletable.
    //   - Object Lock GOVERNANCE, default retention 1095 days (D9: 3 years).
    //     The API also sets an explicit retain-until on every put, so a record
    //     knows its own date (and a tenant can later be given longer).
    //     Governance, not Compliance (Steve, 2026-12-04): a principal with
    //     s3:BypassGovernanceRetention can still remove a version, e.g. on a
    //     court order; nothing in the app holds that permission.
    //   - RETAIN on stack delete, like the documents bucket.
    // ---------------------------------------------------------------------------
    const signedRecordsBucket = new s3.Bucket(this, 'SignedRecordsBucket', {
      bucketName: `pegasus-signed-records-${cdk.Stack.of(this).account}-${this.region}`,
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      versioned: true,
      enforceSSL: true,
      objectLockEnabled: true,
      objectLockDefaultRetention: s3.ObjectLockRetention.governance(cdk.Duration.days(1095)),
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      lifecycleRules: [
        {
          id: 'transition-to-intelligent-tiering',
          enabled: true,
          transitions: [
            {
              storageClass: s3.StorageClass.INTELLIGENT_TIERING,
              transitionAfter: cdk.Duration.days(90),
            },
          ],
        },
      ],
    })
    this.signedRecordsBucket = signedRecordsBucket

    // ---------------------------------------------------------------------------
    // Converter Lambda — generates thumb + web variants from uploaded originals
    // ---------------------------------------------------------------------------

    const envName = (this.node.tryGetContext('env') as string | undefined) ?? 'dev'
    const dbSecret = secretsmanager.Secret.fromSecretNameV2(
      this,
      'NeonDatabaseUrl',
      `pegasus/${envName}/database-url`,
    )

    const converterLogGroup = new logs.LogGroup(this, 'ConverterLogGroup', {
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    })

    const converterFn = new nodejs.NodejsFunction(this, 'ConverterFunction', {
      runtime: lambda.Runtime.NODEJS_24_X,
      entry: path.join(__dirname, '../../../../apps/api/src/lambda-document-converter.ts'),
      handler: 'handler',
      environment: {
        NODE_ENV: 'production',
        DATABASE_URL_SECRET_ID: dbSecret.secretName,
        LOG_LEVEL: 'INFO',
        DOCUMENTS_BUCKET_NAME: bucket.bucketName,
      },
      bundling: {
        minify: true,
        sourceMap: true,
        externalModules: ['@aws-sdk/*', 'sharp', '@napi-rs/canvas'],
        nodeModules: ['sharp', '@napi-rs/canvas'],
      },
      memorySize: 1024,
      timeout: cdk.Duration.minutes(5),
      logGroup: converterLogGroup,
    })

    dbSecret.grantRead(converterFn)
    bucket.grantRead(converterFn)
    bucket.grantPut(converterFn)

    // S3 prefix filters only match from the start of the key, so we can't
    // filter on the mid-key `/original/` segment. The Lambda handler itself
    // skips non-original keys (see lambda-document-converter.ts).
    bucket.addEventNotification(
      s3.EventType.OBJECT_CREATED,
      new s3n.LambdaDestination(liveAlias(converterFn)),
    )

    // ---------------------------------------------------------------------------
    // Render Lambda — Typst templates → PDF, sandboxed (no network at all)
    // ---------------------------------------------------------------------------

    // A VPC whose only purpose is to have NO route anywhere. Isolated subnets
    // only: no IGW, no NAT, no endpoints. Lambda logs still reach CloudWatch
    // (the Lambda service ships them, not the function's ENI). The cost is the
    // ENIs only. This is the control that stops a template's `@preview`
    // package import from reaching packages.typst.org — a text lint cannot,
    // because a computed import string dodges it.
    const renderVpc = new ec2.Vpc(this, 'RenderVpc', {
      vpcName: 'pegasus-document-render-vpc',
      ipAddresses: ec2.IpAddresses.cidr('10.30.0.0/16'),
      maxAzs: 2,
      natGateways: 0,
      subnetConfiguration: [
        { name: 'render-isolated', subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
      ],
      // Nothing uses the default SG (the function gets renderSg below), and
      // restricting it needs a custom-resource Lambda this stack can do without.
      restrictDefaultSecurityGroup: false,
    })

    const renderSg = new ec2.SecurityGroup(this, 'RenderSecurityGroup', {
      vpc: renderVpc,
      description: 'Document render Lambda - no inbound, no outbound',
      // CDK then writes its placeholder "disallow all" egress rule
      // (255.255.255.255/32, ICMP 252/86) instead of 0.0.0.0/0.
      allowAllOutbound: false,
      allowAllIpv6Outbound: false,
    })

    const renderLogGroup = new logs.LogGroup(this, 'RenderLogGroup', {
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    })

    const renderAssetsSrc = path.join(__dirname, '../../../../apps/api/src/document-render/assets')

    const renderFn = new nodejs.NodejsFunction(this, 'DocumentRenderFunction', {
      runtime: lambda.Runtime.NODEJS_24_X,
      // The napi binary in nodeModules is the linux-x64-gnu build.
      architecture: lambda.Architecture.X86_64,
      entry: path.join(__dirname, '../../../../apps/api/src/lambda-document-render.ts'),
      handler: 'handler',
      environment: {
        NODE_ENV: 'production',
        LOG_LEVEL: 'INFO',
        DOCUMENT_RENDER_ASSETS_DIR: '/var/task/document-render-assets',
      },
      bundling: {
        minify: true,
        sourceMap: true,
        externalModules: ['@aws-sdk/*', '@myriaddreamin/typst-ts-node-compiler'],
        // napi `.node` binary — esbuild cannot bundle it. Root-resolvable by
        // declaration (root package.json devDependencies + its note).
        nodeModules: ['@myriaddreamin/typst-ts-node-compiler'],
        // Fonts, the `pegasus/` stdlib and the platform templates are read
        // from disk at runtime (document-render/assets.ts); esbuild can't see
        // those reads, so copy them next to index.js.
        commandHooks: {
          beforeBundling: () => [],
          beforeInstall: () => [],
          afterBundling: (_inputDir, outputDir) => [
            `cp -R ${renderAssetsSrc} ${outputDir}/document-render-assets`,
          ],
        },
      },
      vpc: renderVpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      securityGroups: [renderSg],
      // One compile is ~10-100 ms; the child is SIGKILLed at 10 s
      // (RENDER_LIMITS.timeoutMs). 30 s leaves room for a cold start + spawn.
      memorySize: 1024,
      timeout: cdk.Duration.seconds(30),
      logGroup: renderLogGroup,
    })
    this.renderFunction = renderFn

    // ---------------------------------------------------------------------------
    // Outputs
    // ---------------------------------------------------------------------------

    new cdk.CfnOutput(this, 'DocumentsBucketName', {
      value: bucket.bucketName,
      exportName: 'PegasusDocumentsBucketName',
    })
    new cdk.CfnOutput(this, 'DocumentsBucketArn', {
      value: bucket.bucketArn,
      exportName: 'PegasusDocumentsBucketArn',
    })
  }
}
