import { describe, it } from 'vitest'
import * as cdk from 'aws-cdk-lib'
import { Template, Match } from 'aws-cdk-lib/assertions'
import { FrontendStack } from '../frontend-stack'

function synthFrontendStack() {
  const app = new cdk.App()
  // A concrete env, like staging and prod: the CSP names the documents bucket,
  // whose name holds the account and region.
  const stack = new FrontendStack(app, 'TestFrontend', {
    env: { account: '123456789012', region: 'us-east-1' },
  })
  return Template.fromStack(stack)
}

describe('FrontendStack — S3 bucket', () => {
  it('creates exactly one S3 bucket', () => {
    const template = synthFrontendStack()
    template.resourceCountIs('AWS::S3::Bucket', 1)
  })

  it('blocks all public access', () => {
    const template = synthFrontendStack()
    template.hasResourceProperties('AWS::S3::Bucket', {
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
    })
  })

  it('enables S3-managed server-side encryption', () => {
    const template = synthFrontendStack()
    template.hasResourceProperties('AWS::S3::Bucket', {
      BucketEncryption: {
        ServerSideEncryptionConfiguration: Match.arrayWith([
          Match.objectLike({
            ServerSideEncryptionByDefault: {
              SSEAlgorithm: 'AES256',
            },
          }),
        ]),
      },
    })
  })
})

describe('FrontendStack — CloudFront distribution', () => {
  it('creates exactly one CloudFront distribution', () => {
    const template = synthFrontendStack()
    template.resourceCountIs('AWS::CloudFront::Distribution', 1)
  })

  it('sets index.html as the default root object', () => {
    const template = synthFrontendStack()
    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        DefaultRootObject: 'index.html',
      }),
    })
  })

  it('enforces HTTPS by redirecting HTTP requests', () => {
    const template = synthFrontendStack()
    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        DefaultCacheBehavior: Match.objectLike({
          ViewerProtocolPolicy: 'redirect-to-https',
        }),
      }),
    })
  })

  it('enables compression on the default cache behavior', () => {
    const template = synthFrontendStack()
    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        DefaultCacheBehavior: Match.objectLike({
          Compress: true,
        }),
      }),
    })
  })

  it('serves 403 errors as 200 with index.html for SPA routing', () => {
    const template = synthFrontendStack()
    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        CustomErrorResponses: Match.arrayWith([
          Match.objectLike({
            ErrorCode: 403,
            ResponseCode: 200,
            ResponsePagePath: '/index.html',
          }),
        ]),
      }),
    })
  })

  it('serves 404 errors as 200 with index.html for SPA routing', () => {
    const template = synthFrontendStack()
    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        CustomErrorResponses: Match.arrayWith([
          Match.objectLike({
            ErrorCode: 404,
            ResponseCode: 200,
            ResponsePagePath: '/index.html',
          }),
        ]),
      }),
    })
  })

  it('enables HTTP/2', () => {
    const template = synthFrontendStack()
    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        HttpVersion: 'http2',
      }),
    })
  })

  it('always has a /config.json cache behavior with caching disabled', () => {
    const template = synthFrontendStack()
    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        CacheBehaviors: Match.arrayWith([
          Match.objectLike({
            PathPattern: '/config.json',
            // CACHING_DISABLED managed policy ID
            CachePolicyId: '4135ea2d-6df8-44a3-9df3-4b5a84be39ad',
          }),
        ]),
      }),
    })
  })
})

describe('FrontendStack — ResponseHeadersPolicy', () => {
  it('synthesizes exactly one ResponseHeadersPolicy', () => {
    const template = synthFrontendStack()
    template.resourceCountIs('AWS::CloudFront::ResponseHeadersPolicy', 1)
  })

  it('sets HSTS with a 1-year max-age and includeSubDomains', () => {
    const template = synthFrontendStack()
    template.hasResourceProperties(
      'AWS::CloudFront::ResponseHeadersPolicy',
      Match.objectLike({
        ResponseHeadersPolicyConfig: Match.objectLike({
          SecurityHeadersConfig: Match.objectLike({
            StrictTransportSecurity: Match.objectLike({
              AccessControlMaxAgeSec: 31536000,
              IncludeSubdomains: true,
              Override: true,
            }),
          }),
        }),
      }),
    )
  })

  it('sets X-Content-Type-Options: nosniff', () => {
    const template = synthFrontendStack()
    template.hasResourceProperties(
      'AWS::CloudFront::ResponseHeadersPolicy',
      Match.objectLike({
        ResponseHeadersPolicyConfig: Match.objectLike({
          SecurityHeadersConfig: Match.objectLike({
            ContentTypeOptions: Match.objectLike({
              Override: true,
            }),
          }),
        }),
      }),
    )
  })

  it('sets X-Frame-Options: DENY', () => {
    const template = synthFrontendStack()
    template.hasResourceProperties(
      'AWS::CloudFront::ResponseHeadersPolicy',
      Match.objectLike({
        ResponseHeadersPolicyConfig: Match.objectLike({
          SecurityHeadersConfig: Match.objectLike({
            FrameOptions: Match.objectLike({
              FrameOption: 'DENY',
              Override: true,
            }),
          }),
        }),
      }),
    )
  })

  it('sets Referrer-Policy: strict-origin-when-cross-origin', () => {
    const template = synthFrontendStack()
    template.hasResourceProperties(
      'AWS::CloudFront::ResponseHeadersPolicy',
      Match.objectLike({
        ResponseHeadersPolicyConfig: Match.objectLike({
          SecurityHeadersConfig: Match.objectLike({
            ReferrerPolicy: Match.objectLike({
              ReferrerPolicy: 'strict-origin-when-cross-origin',
              Override: true,
            }),
          }),
        }),
      }),
    )
  })

  it('includes a Content-Security-Policy-Report-Only custom header', () => {
    const template = synthFrontendStack()
    template.hasResourceProperties(
      'AWS::CloudFront::ResponseHeadersPolicy',
      Match.objectLike({
        ResponseHeadersPolicyConfig: Match.objectLike({
          CustomHeadersConfig: Match.objectLike({
            Items: Match.arrayWith([
              Match.objectLike({
                Header: 'Content-Security-Policy-Report-Only',
                Override: true,
                // connect-src must cover BOTH prod and QA API hosts (different
                // parent domains) so the policy stays correct if ever enforced.
                Value: Match.stringLikeRegexp(
                  'connect-src[^;]*https://\\*\\.pegasus-qa\\.dolas\\.dev',
                ),
              }),
            ]),
          }),
        }),
      }),
    )
  })

  // Chat uploads PUT to, and thumbnails load from, presigned documents-bucket
  // URLs. The host is asserted against the presigner in
  // apps/api/src/lib/__tests__/documents-s3-disposition.test.ts.
  it.each(['connect-src', 'img-src'])('lets %s reach the documents bucket', (directive) => {
    synthFrontendStack().hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
      ResponseHeadersPolicyConfig: Match.objectLike({
        CustomHeadersConfig: {
          Items: [
            Match.objectLike({
              Value: Match.stringLikeRegexp(
                `${directive}[^;]*https://pegasus-documents-123456789012-us-east-1\\.s3\\.us-east-1\\.amazonaws\\.com[ ;]`,
              ),
            }),
          ],
        },
      }),
    })
  })
})

describe('FrontendStack — Origin Access Control', () => {
  it('creates an Origin Access Control resource', () => {
    const template = synthFrontendStack()
    template.resourceCountIs('AWS::CloudFront::OriginAccessControl', 1)
  })

  it('configures OAC for S3 origin type', () => {
    const template = synthFrontendStack()
    template.hasResourceProperties('AWS::CloudFront::OriginAccessControl', {
      OriginAccessControlConfig: Match.objectLike({
        OriginAccessControlOriginType: 's3',
        SigningBehavior: 'always',
        SigningProtocol: 'sigv4',
      }),
    })
  })
})

describe('FrontendStack — CloudFormation Outputs', () => {
  it('exports the CloudFront distribution URL', () => {
    const template = synthFrontendStack()
    template.hasOutput('DistributionUrl', {
      Export: { Name: 'PegasusDistributionUrl' },
    })
  })

  it('exports the CloudFront distribution ID', () => {
    const template = synthFrontendStack()
    template.hasOutput('DistributionId', {
      Export: { Name: 'PegasusDistributionId' },
    })
  })

  it('exports the S3 bucket name', () => {
    const template = synthFrontendStack()
    template.hasOutput('SiteBucketName', {
      Export: { Name: 'PegasusSiteBucketName' },
    })
  })
})
