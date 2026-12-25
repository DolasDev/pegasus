import { describe, it, expect } from 'vitest'
import * as cdk from 'aws-cdk-lib'
import { Template, Match } from 'aws-cdk-lib/assertions'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { CompanySiteStack, DEMO_REQUEST_PATH } from '../company-site-stack'

/**
 * Minimal shapes for the synthesised resources these tests read. `any` is
 * forbidden repo-wide (PATTERNS.md), and `findResources` is typed loosely
 * enough that reading a nested property otherwise needs a cast per access.
 */
interface DistributionResource {
  Properties: {
    DistributionConfig: {
      Aliases?: string[]
      CustomErrorResponses?: {
        ErrorCode: number
        ResponseCode: number
        ResponsePagePath: string
      }[]
    }
  }
}

interface ResponseHeadersPolicyResource {
  Properties: {
    ResponseHeadersPolicyConfig: {
      SecurityHeadersConfig: {
        ContentSecurityPolicy: { ContentSecurityPolicy: string }
      }
    }
  }
}

interface FunctionResource {
  Properties: { FunctionCode: string }
}

function synth(attachCustomDomain = false) {
  const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } })
  const stack = new CompanySiteStack(app, 'TestCompanySite', {
    env: { account: '123456789012', region: 'us-east-1' },
    attachCustomDomain,
    demoRequest: {
      fromAddress: 'no-reply@site.example',
      toAddress: 'inbox@site.example',
      configurationSet: 'test-set',
    },
  })
  return Template.fromStack(stack)
}

function resourcesOf<T>(template: Template, type: string): T[] {
  return Object.values(template.findResources(type)) as T[]
}

describe('CompanySiteStack — origin bucket', () => {
  it('keeps the origin bucket private', () => {
    synth().hasResourceProperties('AWS::S3::Bucket', {
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
    })
  })

  it('encrypts the bucket with S3-managed keys', () => {
    synth().hasResourceProperties('AWS::S3::Bucket', {
      BucketEncryption: {
        ServerSideEncryptionConfiguration: Match.arrayWith([
          Match.objectLike({ ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } }),
        ]),
      },
    })
  })

  it('retains the bucket when the stack is deleted', () => {
    synth().hasResource('AWS::S3::Bucket', { DeletionPolicy: 'Retain' })
  })
})

describe('CompanySiteStack — distribution', () => {
  it('serves index.html at the root over HTTPS only', () => {
    synth().hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        DefaultRootObject: 'index.html',
        DefaultCacheBehavior: Match.objectLike({ ViewerProtocolPolicy: 'redirect-to-https' }),
      }),
    })
  })

  /**
   * The regression this guards: FrontendStack maps 403/404 → /index.html with
   * a 200 so the SPA router can take over. Copying that here would turn every
   * missing page into a 200, which is how a *missing* deployed page once
   * passed a status-code check. A static site must keep its 404 a 404.
   */
  it('maps missing objects to a real 404, never a 200 rewrite', () => {
    const template = synth()
    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        CustomErrorResponses: Match.arrayWith([
          Match.objectLike({
            ErrorCode: 403,
            ResponseCode: 404,
            ResponsePagePath: '/404.html',
          }),
          Match.objectLike({
            ErrorCode: 404,
            ResponseCode: 404,
            ResponsePagePath: '/404.html',
          }),
        ]),
      }),
    })

    const responses = resourcesOf<DistributionResource>(
      template,
      'AWS::CloudFront::Distribution',
    ).flatMap((d) => d.Properties.DistributionConfig.CustomErrorResponses ?? [])
    expect(responses).not.toHaveLength(0)
    for (const response of responses) {
      expect(response.ResponseCode).toBe(404)
      expect(response.ResponsePagePath).not.toBe('/index.html')
    }
  })

  it('enforces a self-only CSP rather than reporting it', () => {
    const template = synth()
    template.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
      ResponseHeadersPolicyConfig: Match.objectLike({
        SecurityHeadersConfig: Match.objectLike({
          ContentSecurityPolicy: {
            ContentSecurityPolicy: Match.stringLikeRegexp("default-src 'self'"),
            Override: true,
          },
          StrictTransportSecurity: Match.objectLike({ IncludeSubdomains: true }),
          FrameOptions: { FrameOption: 'DENY', Override: true },
        }),
      }),
    })

    const [policy] = resourcesOf<ResponseHeadersPolicyResource>(
      template,
      'AWS::CloudFront::ResponseHeadersPolicy',
    )
    const csp =
      policy?.Properties.ResponseHeadersPolicyConfig.SecurityHeadersConfig.ContentSecurityPolicy
        .ContentSecurityPolicy
    expect(csp).toContain("script-src 'none'")
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).toContain("form-action 'self'")
  })

  it('uploads the site and invalidates the distribution', () => {
    const template = synth()
    template.resourceCountIs('Custom::CDKBucketDeployment', 1)
    template.hasResourceProperties('Custom::CDKBucketDeployment', {
      DistributionPaths: ['/*'],
    })
  })

  it('publishes the distribution domain for the dolas-infra alias records', () => {
    synth().hasResourceProperties('AWS::SSM::Parameter', {
      Name: '/dolas/pegasus/company/distribution-domain',
    })
  })
})

describe('CompanySiteStack — custom domain', () => {
  it('claims no aliases and adds no redirect function until the domain is ready', () => {
    const template = synth(false)
    template.resourceCountIs('AWS::CloudFront::Function', 0)
    const [distribution] = resourcesOf<DistributionResource>(
      template,
      'AWS::CloudFront::Distribution',
    )
    expect(distribution?.Properties.DistributionConfig.Aliases).toBeUndefined()
  })

  it('serves apex + www and redirects www to the apex once attached', () => {
    const template = synth(true)
    template.resourceCountIs('AWS::CloudFront::Function', 1)
    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        DefaultCacheBehavior: Match.objectLike({
          FunctionAssociations: Match.arrayWith([
            Match.objectLike({ EventType: 'viewer-request' }),
          ]),
        }),
      }),
    })

    const [fn] = resourcesOf<FunctionResource>(template, 'AWS::CloudFront::Function')
    expect(fn?.Properties.FunctionCode).toContain('301')

    const [distribution] = resourcesOf<DistributionResource>(
      template,
      'AWS::CloudFront::Distribution',
    )
    expect(distribution?.Properties.DistributionConfig.Aliases).toHaveLength(2)
  })
})

interface PolicyResource {
  Properties: {
    PolicyDocument: { Statement: { Action: string | string[]; Condition?: unknown }[] }
  }
}

describe('CompanySiteStack — demo request form', () => {
  it('routes the form to its function, uncached, without the viewer Host header', () => {
    synth().hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        CacheBehaviors: [
          Match.objectLike({
            PathPattern: DEMO_REQUEST_PATH,
            AllowedMethods: Match.arrayWith(['POST']),
            CachePolicyId: '4135ea2d-6df8-44a3-9df3-4b5a84be39ad', // CachingDisabled
            OriginRequestPolicyId: 'b689b0a8-53d0-40ab-baf2-68738e2966ac', // AllViewerExceptHostHeader
            ViewerProtocolPolicy: 'https-only',
          }),
        ],
      }),
    })
  })

  it('posts to that path, as the static page does', () => {
    const page = readFileSync(
      resolve(__dirname, '../../../../../apps/company-web/index.html'),
      'utf8',
    )
    expect(page).toMatch(new RegExp(`<form[^>]*action="${DEMO_REQUEST_PATH}"[^>]*>`))
    expect(page).toMatch(/<form[^>]*method="post"[^>]*>/)
  })

  it('keeps requests private and deletes them after the promised 90 days', () => {
    synth().hasResourceProperties('AWS::S3::Bucket', {
      LifecycleConfiguration: { Rules: [Match.objectLike({ ExpirationInDays: 90 })] },
      PublicAccessBlockConfiguration: Match.objectLike({ RestrictPublicBuckets: true }),
    })
  })

  it('may only email our inbox, from our address, and may not read requests back', () => {
    const template = synth()
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: Match.objectLike({
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: 'ses:SendEmail',
            Condition: {
              StringEquals: { 'ses:FromAddress': 'no-reply@site.example' },
              'ForAllValues:StringEquals': { 'ses:Recipients': ['inbox@site.example'] },
            },
          }),
        ]),
      }),
    })
    const actions = resourcesOf<PolicyResource>(template, 'AWS::IAM::Policy')
      .flatMap((policy) => policy.Properties.PolicyDocument.Statement)
      .filter((statement) => JSON.stringify(statement).includes('DemoRequestsBucket'))
      .flatMap((statement) => statement.Action)
    expect(actions.sort()).toEqual(['s3:ListBucket', 's3:PutObject'])
  })

  it('cannot use up the concurrency the product API shares', () => {
    synth().hasResourceProperties('AWS::Lambda::Function', {
      Environment: { Variables: Match.objectLike({ DEMO_REQUESTS_BUCKET: Match.anyValue() }) },
      ReservedConcurrentExecutions: 5,
    })
  })

  it('alarms on failed and crashed requests', () => {
    const template = synth()
    template.resourceCountIs('AWS::CloudWatch::Alarm', 2)
    template.allResourcesProperties('AWS::CloudWatch::Alarm', {
      AlarmActions: [Match.anyValue()],
    })
    template.hasResourceProperties('AWS::Logs::MetricFilter', {
      FilterPattern: '{ $.level = "ERROR" }',
    })
  })
})
