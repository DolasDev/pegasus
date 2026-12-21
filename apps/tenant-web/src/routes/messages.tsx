import { useNavigate, useParams } from '@tanstack/react-router'
import { MessagesSquare } from 'lucide-react'
import { resolveChatScope } from '@pegasus/domain'
import { usePermissions } from '@/auth/permissions'
import { hasOperationsRole } from '@/auth/role-guard'
import { cn } from '@/lib/utils'
import { driverRoom, shipmentRoom, type ChatRoomKey } from '@/api/queries/chat'
import { DesktopAlertsPrompt } from '@/features/chat/alerts/ChatAlertSettingsCard'
import { ConversationList } from '@/features/chat/components/ConversationList'
import { ConversationPane } from '@/features/chat/components/ConversationPane'

// ---------------------------------------------------------------------------
// /messages, /messages/shipment/$orderNum and /messages/driver/$userId — chat,
// laid out like Teams/Slack: conversations on the left, the open one on the
// right. Below the `md` breakpoint they are two screens (the list, or the open
// conversation with a back arrow). Open to every signed-in user; the API scopes
// what they see (driver rooms: that driver and Operations roles only).
// ---------------------------------------------------------------------------

/** The order number in the URL, or null when it isn't a valid one. */
export function parseOrderParam(raw: string | undefined): number | null {
  if (!raw || !/^[1-9]\d{0,9}$/.test(raw)) return null
  const n = Number(raw)
  return n <= 2147483647 ? n : null
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The room the URL names, or null (none, or not a valid id). */
export function parseRoomParams(params: {
  orderNum?: string
  userId?: string
}): ChatRoomKey | null {
  if (params.userId !== undefined) {
    return UUID.test(params.userId) ? driverRoom(params.userId.toLowerCase()) : null
  }
  const orderNum = parseOrderParam(params.orderNum)
  return orderNum == null ? null : shipmentRoom(orderNum)
}

export function MessagesPage() {
  const params = useParams({ strict: false }) as { orderNum?: string; userId?: string }
  const room = parseRoomParams(params)
  const invalid = (params.orderNum ?? params.userId) !== undefined && room == null
  const navigate = useNavigate()
  const perms = usePermissions()
  const isEmployee = resolveChatScope(perms.roles) === 'employee'
  const isOperations = hasOperationsRole(perms.roles)

  const open = (r: ChatRoomKey) =>
    void (r.entityType === 'driver'
      ? navigate({ to: '/messages/driver/$userId', params: { userId: r.entityId } })
      : navigate({ to: '/messages/shipment/$orderNum', params: { orderNum: r.entityId } }))
  const back = () => void navigate({ to: '/messages' })

  return (
    <div className="-m-6 flex h-[calc(100%+3rem)] min-h-0">
      <aside
        className={cn(
          'w-full shrink-0 flex-col border-r md:flex md:w-80',
          room ? 'hidden' : 'flex',
        )}
      >
        <DesktopAlertsPrompt />
        {!perms.isLoading && (
          <div className="min-h-0 flex-1">
            <ConversationList
              isEmployee={isEmployee}
              isOperations={isOperations}
              selected={room}
              onOpen={open}
            />
          </div>
        )}
      </aside>
      <div className={cn('min-w-0 flex-1', room ? 'block' : 'hidden md:block')}>
        {room ? (
          <ConversationPane
            key={`${room.entityType}/${room.entityId}`}
            room={room}
            myUserId={perms.userId}
            isAdmin={perms.roles.includes('tenant_admin')}
            onBack={back}
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-muted-foreground">
            <MessagesSquare size={40} className="opacity-40" />
            <p className="text-sm">
              {invalid
                ? 'That isn’t a valid conversation link.'
                : 'Pick a conversation, or search an order number.'}
            </p>
          </div>
        )}
      </div>
    </div>
  )
}
