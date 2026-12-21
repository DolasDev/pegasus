# Driver chat — a chat room per driver (mobile + tenant-web)

**Branch:** `feat/driver-chat` · **Goal:** extend move chat with a second room kind: one room per mapped
driver, where that driver and the office (Operations roles) talk about anything that isn't a single order.

**Status:** plan approved 2026-12-19 (Steve, as written: Ops roles only, local_dispatch excluded). Implemented 2026-12-19 on `feat/driver-chat`; see "As built" below.

## Resume here

- Steps 1-7 DONE 2026-12-19: domain, API + OpenAPI, tenant-web, mobile, e2e spec, docs; full typecheck, lint, test green. Plan archived with the implementation commit. Owed: step 8 (land via merge queue, deploy check, `mobile-release` EAS build, staging check).

## What Steve asked for (2026-12-19)

- "Group chats scoped to drivers, not orders" → **same as order chat, with the driver as the subject.** One room
  per driver; the room's people are that driver plus the office.
- **Employees open/own the rooms**; drivers only chat in their own.
- **Who on the office side:** Operations roles and the tenant admin, NOT every employee (narrower than move chat,
  where any non-driver role sees every room).
- **Which drivers:** mapped drivers only: a driver-scoped login with `longhaulDriverId` or
  `localDriverEmployeeId` set (non-zero) in Settings → Users.

## Decisions (defaults; change at approval)

- **D1. Room key:** `entityType: 'driver'`, `entityId` = the driver's `TenantUser.id` (UUID). The legacy
  driver numbers collide across longhaul/local at some tenants (GOTCHAS), and one login may hold both, so
  the login is the subject. **No migration:** `chat_rooms.entity_type/entity_id` are already strings and
  `@@unique([tenantId, entityType, entityId])` already gives one room per driver.
- **D2. Access (driver rooms only; shipment rooms unchanged):**
  - the subject driver: read + post;
  - a caller holding any of `OPERATIONS_ROLES` (`tenant_admin`, `operations_admin`, `long_distance_dispatch`,
    `central_planning_dispatch`; `lib/longhaul-read-scope.ts`): read + post in every driver room;
  - everyone else (other employees, other drivers): 403 `CHAT_FORBIDDEN`.
  - The subject must be a valid driver: same tenant, driver scope, not deactivated, not a service account,
    mapped. Otherwise it's a 404 `CHAT_DRIVER_NOT_FOUND` (to Ops), so no rooms exist for random users.
  - No legacy-DB call anywhere on the driver-room path; `accessCheckedAt` isn't used.
  - **Open:** include `local_dispatch` (`LOCAL_DISPATCH_ROLES`)? Mapped drivers include local ones. Default
    **no**, per "operations roles". Say yes at approval to widen.
- **D3. Rooms are created lazily, like order rooms**, on the first post. An Ops user opens one from tenant-web
  (`/messages` → "Driver chats" → driver picker). A driver sees a pinned **"Dispatch"** row at the top of the
  app's Messages list that opens their own room even before it has a message, so drivers can start a
  conversation.
- **D4. Notifications:** the subject driver always counts as "assigned" (always notified unless muted).
  Ops posters/mentioned users follow, as in move chat. **When the driver posts and no Ops user follows the room
  yet**, every active Ops-role user is notified once, so a driver's first message isn't silently unread.
  After that, normal followers + @mentions apply. Push copy never carries the text (D5 of move chat):
  "New message from <driver>" / "Dispatch sent you a message".
- **D5. Old app builds must not see driver rooms.** Shipped builds read every inbox entry's `entityId` as an
  order number (`messages.tsx`, `inbox.ts`), so a driver room would render `#NaN`. So `GET /inbox` returns
  **shipment rooms only unless the client sends `?types=shipment,driver`**. New web and app builds send it.
  The driver push uses `type: 'chat.message'` with `roomType: 'driver'` and no `orderNum`. Old builds' tap
  handler falls back to `/(drawer)/messages` (verified in `pushNotifications.ts`), which is harmless.
- **D6. The SDK is N/A.** Chat is Cognito-only (refuses API clients), not an integrations/workflows surface.
  Only the OpenAPI spec entries for the chat routes are updated.

## Checklist

1. [x] **Domain** (`packages/domain/src/chat/index.ts` + tests, TDD):
   - `CHAT_ENTITY_TYPES = ['shipment', 'driver']`; `parseChatRoomRef` validates per type (shipment = order num
     as today; driver = UUID).
   - pure `driverRoomAccess(callerRoleNames, callerUserId, subjectUserId, opsRoles)` → `'ops' | 'self' | null`.
   - `chatPushContent` accepts a driver-room variant (no order number).
   - `isMappedDriver({ longhaulDriverId, localDriverEmployeeId })` (0 = unmapped).
2. [x] **API** (`apps/api/src/handlers/chat.ts`, `repositories/chat.repository.ts`), integration tests
       in `handlers/chat.test.ts`. Every place that assumes "employee sees everything" gets a per-type branch:
   - `parseRef` / `orderNumOf`: order-num conversion only for shipment refs.
   - `assertAccess`: driver rooms → D2 (load + validate the subject TenantUser, tenant-scoped).
   - `GET /inbox`: `types` query (D5); `filter=all` lists driver rooms only for Ops callers; driver callers get
     their own driver room; `driverVisibleRooms` passes driver rooms through D2 instead of the legacy check.
   - `POST messages`: recipients for driver rooms = followers ∪ mentioned ∪ {subject} (+ D4 fallback);
     the mention set is restricted to the room's audience (Ops users + subject).
   - `GET /mentionable`: driver room → active Ops users + the subject.
   - `GET /summaries?entityType=driver&ids=`: driver display name (crewMember name / email) from TenantUser, no
     legacy DB; only for callers who may see that room.
   - New `GET /drivers` (Ops only): mapped, active driver logins for the web picker (id, name, which mappings).
   - `/read`, `/membership`, `DELETE /messages/:id`: just pick up the new access check.
   - `lib/push-triggers.ts`: driver-room payload (D5) and dedupe key unchanged in shape.
   - `lib/openapi-spec.ts`: document `types`, `driver` refs, `/drivers`.
3. [x] **tenant-web** (`features/chat/*`, `routes/messages.tsx`, `router.tsx`):
   - route `/messages/driver/$userId`; ConversationList shows driver rooms (driver name, "Driver chat" tag)
     next to shipment rooms; "New driver chat" picker (from `/drivers`), visible only to Ops roles
     (`role-guard.ts`);
   - API calls generalized from `orderNum` to `ChatRoomRef`; inbox requests `types=shipment,driver`;
   - component tests in `chat-page.test.tsx`.
4. [x] **Mobile** (`apps/mobile`):
   - `services/chatService.ts` + `chat/ChatContext.tsx` + `useChatThread.ts` keyed by `ChatRoomRef`, not
     `orderNum` (outbox keys include the room type; keep existing AsyncStorage keys readable for shipment rooms);
   - new screen `app/chat/driver/[userId].tsx` (static segment beats `chat/[orderNum]`), registered in
     `app/_layout.tsx`;
   - Messages: pinned "Dispatch" row (own room via `/me/driver.userId`), inbox requests
     `types=shipment,driver`, `inbox.ts` stops `Number()`-ing non-shipment ids;
   - push tap: `chat.message` + `roomType: 'driver'` → `/chat/driver/<id>`;
   - jest tests beside each.
5. [x] **E2E:** extend the mocked chat browser spec for a driver room; an API acceptance check for 403 to a
       non-Ops employee and to another driver. **As built:** browser spec added (`move-chat.spec.ts`, Ops picker → driver room, run locally: 2 passed). The API acceptance check was dropped: the SKIP_AUTH e2e API has one identity, so it cannot vary roles. The 403 matrix is covered by `apps/api/src/handlers/chat.test.ts` (non-Ops employee and other driver on every route).
6. [x] **Docs:** `dolas/agents/project/DECISIONS.md` (driver room access = Ops only, unlike move chat);
       the header comments in `handlers/chat.ts`, domain `chat/index.ts`, `55-chat-shared.cedar`; note in
       `plans/in-progress/move-chat-api.md` pointing here.
7. [x] Gate: `npm run typecheck`, `npm test`, lint, mobile jest; `/workstream-finish`.
8. [ ] Post-merge (owed): deploy verified; `mobile-release` dispatch for the app side (old builds simply don't
       see driver rooms until then); a staging check: Ops user ↔ mapped driver both ways, non-Ops 403.

## As built (2026-12-19), changes from the plan

- **D4 fallback goes through the Activity feed**, not a bare push: a new notification type
  `chat.driver_message` ("A driver writes to dispatch and nobody has picked it up", default push).
  It is listed in notification preferences for Operations roles only (`me-activity.ts`), so office
  users without the app see it in the bell (web link → `/messages/driver/$userId`).
- **`GET /rooms/driver/:id/messages` checks access before the "no room yet" empty answer**; the
  shipment path keeps its legacy-DB-sparing order.
- **Mobile keys everything on the caller's own id**: the pinned Dispatch row needs driver scope
  (`session.roleNames`) + a mapping; `dispatchEntry` matches `entityId === myUserId`; the drawer
  badge counts only my own driver room; the driver screen says "Driver chat" when it isn't mine.
  Other drivers' rooms (an Operations login's) are not listed in the app; a push still opens them.
- The API acceptance check was dropped (single SKIP_AUTH identity); `chat.test.ts` covers the 403
  matrix, including no-room cases.

## Files

- Modify: `packages/domain/src/chat/index.ts` (+ `__tests__/chat.test.ts`), `packages/domain/src/index.ts`
- Modify: `apps/api/src/handlers/chat.ts`, `handlers/chat.test.ts`, `repositories/chat.repository.ts`,
  `lib/push-triggers.ts`, `lib/openapi-spec.ts`, possibly `lib/longhaul-read-scope.ts` (export only)
- Modify: `apps/tenant-web/src/routes/messages.tsx`, `router.tsx` (**hot file**), `features/chat/components/*`,
  chat API hooks; `AppShell.tsx` only if nav changes (**hot file**, try to avoid)
- Modify: `apps/mobile/src/services/chatService.ts`, `src/chat/*`, `app/(drawer)/messages.tsx`,
  `app/_layout.tsx`, `src/services/pushNotifications.ts`; Create `app/chat/driver/[userId].tsx`
- No Prisma migration. No Cedar change (`55-chat-shared.cedar` already permits all; handler decides).

## Risks

- **Access inversion leaks.** Move chat's rule is "employee ⇒ every room". Each listed branch point must
  check the type, or a sales user reads driver rooms. Tests: a non-Ops employee gets 403/absent on every
  route and in `inbox?filter=all`.
- **Old mobile builds** (D5): covered by the opt-in `types` param; test that the default inbox omits driver rooms.
- **TenantUser isn't auto-tenant-scoped.** Every subject/Ops lookup names `tenantId` (move-chat memory).
- **A driver unmapped later** loses access to their own room (mapped-only rule); history stays. Acceptable;
  Ops still sees it.
- **Mobile outbox migration:** pending offline messages keyed by order num must still send after upgrade.
