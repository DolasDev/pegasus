import type { Context } from 'hono'
import type { Move } from '@pegasus/domain'
import type { AppEnv } from '../types'
import { Actions } from '../authz/actions'
import { findMoveById } from '../repositories'
import { authorize } from './authz'

/**
 * Per-record `ReadMove` ABAC check. Admin/viewer/sales/etc. pass via their
 * unconditional Cedar policies; a `driver` passes only when their linked crew
 * member is assigned to the move. Returns true iff the principal may read it.
 */
async function canReadMove(c: Context<AppEnv>, move: Move): Promise<boolean> {
  const principal = c.get('principal')
  if (!principal) return false
  const decision = await authorize({
    principal,
    action: Actions.ReadMove,
    resource: {
      type: 'Move',
      id: move.id,
      attrs: { assignedCrewMembers: move.assignedCrewIds ?? [] },
    },
    idToken: c.get('idToken'),
    policyStoreId: c.get('policyStoreId'),
  })
  return decision.allowed
}

/**
 * Fetch a move and apply the per-record `ReadMove` gate in one step. Returns
 * the move when the principal may read it, or null when it is missing OR the
 * principal is denied — callers map both to a 404 so a driver cannot tell a
 * foreign trip apart from a non-existent one.
 */
export async function loadReadableMove(c: Context<AppEnv>, id: string): Promise<Move | null> {
  const move = await findMoveById(c.get('db'), id)
  if (!move || !(await canReadMove(c, move))) return null
  return move
}
