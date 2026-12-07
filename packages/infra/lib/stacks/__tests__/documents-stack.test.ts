import { describe, it, expect } from 'vitest'
import * as cdk from 'aws-cdk-lib'
import { Template, Match } from 'aws-cdk-lib/assertions'
import { DocumentsStack } from '../documents-stack'

function synth() {
  const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } })
  const stack = new DocumentsStack(app, 'TestDocuments', {
    env: { account: '111111111111', region: 'us-east-1' },
  })
  return Template.fromStack(stack)
}

describe('DocumentsStack — bucket', () => {
  it('creates two S3 buckets: documents and signed records', () => {
    synth().resourceCountIs('AWS::S3::Bucket', 2)
  })

  it('blocks all public access', () => {
    synth().hasResourceProperties('AWS::S3::Bucket', {
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
    })
  })

  it('enables server-side encryption with S3-managed keys', () => {
    synth().hasResourceProperties('AWS::S3::Bucket', {
      BucketEncryption: {
        ServerSideEncryptionConfiguration: Match.arrayWith([
          Match.objectLike({
            ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' },
          }),
        ]),
      },
    })
  })

  it('enables versioning', () => {
    synth().hasResourceProperties('AWS::S3::Bucket', {
      VersioningConfiguration: { Status: 'Enabled' },
    })
  })

  it('configures CORS for PUT/GET/HEAD', () => {
    synth().hasResourceProperties('AWS::S3::Bucket', {
      CorsConfiguration: {
        CorsRules: Match.arrayWith([
          Match.objectLike({
            AllowedMethods: Match.arrayWith(['PUT', 'GET', 'HEAD']),
          }),
        ]),
      },
    })
  })

  it('transitions objects to INTELLIGENT_TIERING after 90 days', () => {
    synth().hasResourceProperties('AWS::S3::Bucket', {
      LifecycleConfiguration: {
        Rules: Match.arrayWith([
          Match.objectLike({
            Status: 'Enabled',
            Transitions: Match.arrayWith([
              Match.objectLike({
                StorageClass: 'INTELLIGENT_TIERING',
                TransitionInDays: 90,
              }),
            ]),
          }),
        ]),
      },
    })
  })

  it('expires workflow blobs under blobs/ after 7 days (TTL, sdk-feedback/0025)', () => {
    synth().hasResourceProperties('AWS::S3::Bucket', {
      LifecycleConfiguration: {
        Rules: Match.arrayWith([
          Match.objectLike({
            Status: 'Enabled',
            Prefix: 'blobs/',
            ExpirationInDays: 7,
            NoncurrentVersionExpiration: { NoncurrentDays: 1 },
          }),
        ]),
      },
    })
  })

  it('enforces SSL via a bucket policy', () => {
    synth().hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: 'Deny',
            Condition: { Bool: { 'aws:SecureTransport': 'false' } },
          }),
        ]),
      },
    })
  })

  it('uses RETAIN removal policy on the bucket', () => {
    synth().hasResource('AWS::S3::Bucket', {
      DeletionPolicy: 'Retain',
      UpdateReplacePolicy: 'Retain',
    })
  })

  it('exports the bucket name and ARN', () => {
    const t = synth()
    t.hasOutput('DocumentsBucketName', { Export: { Name: 'PegasusDocumentsBucketName' } })
    t.hasOutput('DocumentsBucketArn', { Export: { Name: 'PegasusDocumentsBucketArn' } })
  })
})

describe('DocumentsStack — converter Lambda', () => {
  it('creates a Lambda function for the converter', () => {
    synth().hasResourceProperties('AWS::Lambda::Function', {
      Runtime: 'nodejs24.x',
      MemorySize: 1024,
      Timeout: 300,
    })
  })

  it('grants the converter Lambda read access to the DB secret', () => {
    synth().hasResourceProperties('AWS::IAM::Policy', {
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

  it('configures S3 event notification on the bucket', () => {
    const t = synth()
    t.hasResourceProperties('Custom::S3BucketNotifications', {
      NotificationConfiguration: {
        LambdaFunctionConfigurations: Match.arrayWith([
          Match.objectLike({
            Events: ['s3:ObjectCreated:*'],
          }),
        ]),
      },
    })
  })

  it('creates a log group for the converter', () => {
    synth().hasResourceProperties('AWS::Logs::LogGroup', {
      RetentionInDays: 30,
    })
  })
})

// The render Lambda compiles UNTRUSTED Typst templates. Its sandbox rests on
// having no network at all (a computed `@preview` import dodges any lint), so
// these assertions are the CI-visible proof of that — CI itself has network.
describe('DocumentsStack — document render Lambda sandbox', () => {
  type Res = { Type: string; Properties: Record<string, unknown> }
  const resources = () => synth().toJSON()['Resources'] as Record<string, Res>
  const ofType = (type: string) => Object.entries(resources()).filter(([, r]) => r.Type === type)

  const renderFn = () => {
    const fns = ofType('AWS::Lambda::Function').filter(
      ([, r]) =>
        (r.Properties['Environment'] as { Variables?: Record<string, string> } | undefined)
          ?.Variables?.['DOCUMENT_RENDER_ASSETS_DIR'] !== undefined,
    )
    if (fns.length !== 1)
      throw new Error(`expected exactly one render function, found ${fns.length}`)
    return fns[0]!
  }

  it('runs on Node 24, x86_64 (matches the vendored linux-x64-gnu binary)', () => {
    const [, fn] = renderFn()
    expect(fn.Properties['Runtime']).toBe('nodejs24.x')
    expect(fn.Properties['Architectures']).toEqual(['x86_64'])
    expect(fn.Properties['Timeout']).toBe(30)
  })

  it('has no secret, no database URL and no bucket name in its environment', () => {
    const [, fn] = renderFn()
    const vars = (fn.Properties['Environment'] as { Variables: Record<string, unknown> }).Variables
    expect(Object.keys(vars).sort()).toEqual([
      'DOCUMENT_RENDER_ASSETS_DIR',
      'LOG_LEVEL',
      'NODE_ENV',
    ])
  })

  it('its role grants nothing beyond logs + VPC ENIs (no S3, no Secrets Manager)', () => {
    const [, fn] = renderFn()
    const roleId = (fn.Properties['Role'] as { 'Fn::GetAtt': [string, string] })['Fn::GetAtt'][0]
    const policies = ofType('AWS::IAM::Policy').filter(([, p]) =>
      (p.Properties['Roles'] as { Ref: string }[]).some((r) => r.Ref === roleId),
    )
    expect(policies).toEqual([])
    const managed = JSON.stringify(resources()[roleId]!.Properties['ManagedPolicyArns'])
    expect(managed).toContain('AWSLambdaBasicExecutionRole')
    expect(managed).toContain('AWSLambdaVPCAccessExecutionRole')
  })

  it('sits in isolated subnets of a VPC with no NAT, no IGW, no endpoints and no routes', () => {
    expect(ofType('AWS::EC2::NatGateway')).toEqual([])
    expect(ofType('AWS::EC2::InternetGateway')).toEqual([])
    expect(ofType('AWS::EC2::VPCEndpoint')).toEqual([])
    expect(ofType('AWS::EC2::Route')).toEqual([])
    const [, fn] = renderFn()
    expect(fn.Properties['VpcConfig']).toBeDefined()
  })

  it("its security group allows no outbound traffic (only CDK's disallow-all placeholder)", () => {
    const [, fn] = renderFn()
    const sgIds = (
      fn.Properties['VpcConfig'] as { SecurityGroupIds: { 'Fn::GetAtt': [string, string] }[] }
    ).SecurityGroupIds.map((g) => g['Fn::GetAtt'][0])
    expect(sgIds).toHaveLength(1)
    const sg = resources()[sgIds[0]!]!
    expect(sg.Properties['SecurityGroupIngress']).toBeUndefined()
    expect(sg.Properties['SecurityGroupEgress']).toEqual([
      {
        CidrIp: '255.255.255.255/32',
        Description: 'Disallow all traffic',
        FromPort: 252,
        IpProtocol: 'icmp',
        ToPort: 86,
      },
    ])
    expect(ofType('AWS::EC2::SecurityGroupEgress')).toEqual([])
  })
})

describe('DocumentsStack — signed-records bucket (e-sign, plans/in-progress/esign.md E2)', () => {
  const signedBucket = (t: Template) => {
    const found = Object.entries(t.findResources('AWS::S3::Bucket')).filter(([id]) =>
      id.startsWith('SignedRecordsBucket'),
    )
    expect(found).toHaveLength(1)
    return found[0]!
  }

  it('is versioned with Object Lock in GOVERNANCE mode, 1095 days by default', () => {
    const [, bucket] = signedBucket(synth())
    expect(bucket.Properties).toMatchObject({
      VersioningConfiguration: { Status: 'Enabled' },
      ObjectLockEnabled: true,
      ObjectLockConfiguration: {
        ObjectLockEnabled: 'Enabled',
        Rule: { DefaultRetention: { Mode: 'GOVERNANCE', Days: 1095 } },
      },
    })
  })

  it('is encrypted, private, retained on stack delete, and has no CORS or expiry', () => {
    const [, bucket] = signedBucket(synth())
    expect(bucket.DeletionPolicy).toBe('Retain')
    expect(bucket.Properties.BucketEncryption).toBeDefined()
    expect(bucket.Properties.PublicAccessBlockConfiguration).toMatchObject({
      BlockPublicAcls: true,
      BlockPublicPolicy: true,
      IgnorePublicAcls: true,
      RestrictPublicBuckets: true,
    })
    expect(bucket.Properties.CorsConfiguration).toBeUndefined()
    const rules = (bucket.Properties.LifecycleConfiguration?.Rules ?? []) as Record<
      string,
      unknown
    >[]
    expect(rules.some((r) => 'ExpirationInDays' in r || 'NoncurrentVersionExpiration' in r)).toBe(
      false,
    )
  })

  it('enforces SSL', () => {
    const t = synth()
    const [id] = signedBucket(t)
    const policies = Object.values(t.findResources('AWS::S3::BucketPolicy')).filter(
      (p) => JSON.stringify(p.Properties.Bucket) === JSON.stringify({ Ref: id }),
    )
    expect(JSON.stringify(policies)).toContain('aws:SecureTransport')
  })
})
