import { describe, expect, it } from 'vitest'
// The API does not depend on @pegasus/auth (adding a workspace dep touches the
// CDK bundling path), so read the shared list by path: the copies must agree.
import {
  LOCAL_DISPATCH_ROLES as SHARED_LOCAL_DISPATCH,
  OPERATIONS_ROLES as SHARED,
} from '../../../../packages/auth/src/roles'
import { LOCAL_DISPATCH_ROLES, OPERATIONS_ROLES } from './longhaul-read-scope'

describe('OPERATIONS_ROLES', () => {
  it('matches the @pegasus/auth list tenant-web and mobile gate on', () => {
    expect([...OPERATIONS_ROLES].sort()).toEqual([...SHARED].sort())
  })
})

describe('LOCAL_DISPATCH_ROLES', () => {
  it('matches the @pegasus/auth list tenant-web gates the board on', () => {
    expect([...LOCAL_DISPATCH_ROLES].sort()).toEqual([...SHARED_LOCAL_DISPATCH].sort())
  })
})
