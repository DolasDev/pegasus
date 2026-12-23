# Chat files: send pictures and files in chat, from web and the driver app

**Branch:** `feat/chat-files` (worktree `../pegasus-chat-files`, Postgres port 5465) for Phase 1 (API + web).
Phase 2 (driver app) gets its own branch and PR after Phase 1 is live.
**Goal:** users can attach photos and files to messages in move rooms and driver (Dispatch) rooms.
**Approved:** Steve, 2026-12-22 ("go with your recommendations").
**Status:** Phase 1 built and checked, uncommitted. Waiting for Steve's go to push. Owed after that: staging check, iPhone HEIC.

## Resume here

Phase 1 is built and uncommitted in `../pegasus-chat-files` (`feat/chat-files`, on top of #1082, which merged).
Still owed, in order:

1. Steve's go, then commit, bring in `origin/main`, push and PR. Never commit `apps/e2e/.env.test`, nor the coverage
   floors a local run raises in `apps/api/vitest.config.ts` and `packages/domain/vitest.config.ts`.
2. After deploy: send a photo and a PDF on staging (no test has done a real browser PUT to the bucket), and an iPhone HEIC.

## Decisions

**Steve, 2026-12-22**

- Unblock Android's `CAMERA` permission so "Take photo" works in chat (Phase 2).
- Files sent in a move's chat do NOT appear in that move's Documents tab.
- Limits: 10 files per message, 25 MB each. Photos, PDF, Word, Excel, text, CSV. No video.

**Design**

- **Bytes are `Document` rows** under the existing key layout
  (`{tenant}/{entityType}/{entityId}/{docId}/original/{file}`), so the converter makes thumb/web JPEGs unchanged.
  `entityType = 'chat'`, `entityId = 'shipment-<orderNum>'` or `'driver-<userId>'`. Never `'shipment'`: that would
  put them in the Documents tab and in `lib/tasks/driver-task-facts.ts`.
- **No room id at upload.** The first post creates a move's room, so an upload is reserved against the room ref
  and the caller, after the access check. For a move with no room, check the order exists, as posting does.
- **New table `chat_attachments`** (`ChatAttachment`): `id`, `tenantId`, `messageId`, `documentId` (unique),
  `position`. Written in the message transaction. Clients see the attachment id, never S3 fields.
- **Chat routes are the only way to a chat file.** `ReadDocument`/`UploadDocument` are granted to every principal
  and `handlers/documents.ts` looks up by id alone, so a driver-room photo would be readable tenant-wide. Every
  generic `/:documentId` route (get, download-url, finalize, delete, archive) must 404 for `entityType = 'chat'`.
- **No URLs in messages.** Presigned GETs last 5 minutes and the thread poll fetches only newer messages. Send
  metadata; clients ask for a URL per attachment and ask again while a thumbnail is pending.
- **Reuse `ReadChat` / `PostChat`.** No Cedar changes.
- **Upload on send, not on pick**, to limit abandoned `PENDING_UPLOAD` rows (nothing cleans those up).

**HEIC (corrects what Steve was told in chat)**

The converter lists `image/heic` as transcodable, but installed sharp 0.35.5 reports only `.avif` for its heif
format, with no HEVC decoder. The existing test covers only the MIME list, not a real file. So:

- Driver app sends JPEG (Phase 2).
- Web accepts HEIC but shows it as a downloadable file, not a thumbnail.
- Confirm with a real iPhone HEIC in Phase 1. The same gap affects the Documents feature; report it, don't fix it here.

## API contract

- `POST /api/v1/chat/rooms/:entityType/:entityId/attachments/upload-url` `{ filename, mimeType, sizeBytes }`
  → 201 `{ uploadId, uploadUrl, expiresInSeconds }`. `PostChat` + room access.
- `POST …/messages` gains optional `attachmentUploadIds: string[]` (max 10, no duplicates). `body` may be empty only
  when there is at least one. Before the transaction, for each id: the document is `chat`, in this tenant, for this
  room ref, uploaded by the caller, still `PENDING_UPLOAD`, and `headObject` finds it at the declared size.
  In the transaction: create the rows and set the documents `ACTIVE`. The unique `documentId` settles races.
  - The replay check stays first, so a resend returns the stored message.
  - The existing `P2002` catch assumes a duplicate `clientMessageId`; it must also handle a reused upload (409).
  - Both post paths need this: move rooms and `postToDriverRoom`.
- Message DTO gains `attachments: [{ id, filename, mimeType, sizeBytes, kind: 'image' | 'file' }]` and
  `bodyIsPlaceholder: boolean`.
  - A message with no text gets a server-made `body` ("Photo", "3 photos" or the filename), so shipped app builds
    don't show an empty bubble. New clients hide the body when `bodyIsPlaceholder` is true.
  - The inbox preview uses the same text. `null` still means deleted.
- `GET /api/v1/chat/attachments/:id/url?variant=thumb|web|original` → `{ url, variant, variantStatus?, expiresInSeconds }`.
  - Loads attachment → message → room, then runs `assertAccess`. 404 if the message is deleted.
  - Unlike Documents, never fall back to the original for thumb/web: return `url: null` with `pending` or
    `unavailable`. Originals always use an `attachment` disposition with a sanitized filename.
- `DELETE /messages/:id` also soft-deletes the documents and returns `attachments: []`.
- **Allowed types: an explicit list**, not the Documents prefixes (`image/` admits SVG, `text/` admits HTML):
  jpeg, png, webp, gif, heic, heif, pdf, doc, docx, xls, xlsx, plain text, csv.

## Phase 1: API + web (one PR)

- [x] 1. Domain (`packages/domain/src/chat`): limits, type list, `validateChatAttachment`, empty body allowed only with
      files, `attachmentPlaceholder`. Unit tests.
- [x] 2. `schema.prisma` + migration, `ChatAttachment` in `TENANT_SCOPED_MODELS` (`lib/prisma.ts`).
- [x] 3. `lib/documents-s3.ts`: optional download filename for the `attachment` disposition.
- [x] 4. `handlers/documents.ts`: 404 for chat documents on every `/:documentId` route. Test each one.
- [x] 5. `repositories/chat.repository.ts` + `handlers/chat.ts`: the contract above. Tests in `chat.test.ts`:
      other tenant, other room, other uploader, reused upload, missing object, wrong size, over 10, deleted message,
      driver not on the move, non-Operations user on a driver-room file, replay with files.
- [x] 6. `lib/openapi-spec.ts`.
- [x] 7. Web: `api/queries/chat.ts`, `thread-state.ts`, `useChatThread.ts` (upload then post; retry reuses finished
      uploads), `Composer.tsx` (paperclip, drop, paste, remove, errors), `MessageList.tsx` (thumbnails, file tiles,
      larger view). The S3 PUT is a plain `fetch` with no auth header.
- [x] 8. `packages/infra/lib/stacks/frontend-stack.ts`: add the documents bucket host to `img-src` and `connect-src`
      (report-only today). No snapshot holds this header; asserted in `frontend-stack.test.ts`.
- [x] 9. Extend `apps/e2e/tests/browser/move-chat.spec.ts` (it mocks the chat API).
      Local suite run 2026-12-22 with `WEB_URL` set: 54 passed, 30 skipped, the new spec among the passes.
- [ ] 10. Real-file check of HEIC, JPEG and PDF through the converter.
      Done 2026-12-22 with the real handler and a faked S3: JPEG and PDF give both copies; an HEVC-coded HEIC
      (libheif's sample) fails, "Support for this compression format has not been built in: HEVC". Owed: the same with
      a photo from an actual iPhone.
- [x] 11. Typecheck, lint, tests; DECISIONS / GOTCHAS / PATTERNS; then stop for Steve's go to push.

## Phase 2: driver app (second PR, after Phase 1 is live)

- [ ] `app.json`: take `CAMERA` out of `blockedPermissions`; make the camera text cover chat photos. Check with
      `npx expo config --type introspect --json`. Android 9 and older still can't take photos, because the picker also
      needs the blocked `WRITE_EXTERNAL_STORAGE`; hide the option there.
- [ ] `services/permissions.ts`: camera becomes a real Android permission, asked only from the Take photo tap. It must
      not trigger the existing permission nudges.
- [ ] "+" menu: Take photo, Photo library, File. The Android library picker has no permission gate in our version.
- [ ] Always send JPEG for photos. Verify on iOS HEIC and an Android HEIC; `expo-image-manipulator` isn't installed.
- [ ] Outbox: copy files to durable app storage before queueing (the picker cache can be purged), store `uploadId` once
      uploaded, request a new URL after expiry, read the real byte size (Content-Length is signed), delete copies on
      send, discard and refusal cleanup. Old entries without files must still load.
- [ ] `ChatThreadView.tsx`: thumbnails, file tiles, larger view, pending state.
- [ ] Jest tests; then a store build, and a check on a real iPhone and Android phone.
- [ ] Store privacy forms: check whether chat photos change the declared data.

## Risks

- `feat/warehouse-map-api` changes `schema.prisma`, `lib/prisma.ts` and `openapi-spec.ts`; whichever lands second
  needs a rebase. `feat/warehouse-map-web` changes only `router.tsx`, which this plan doesn't touch.
- The API must be live before either client. All API changes are additive.
- Office users can send files to drivers before the new app build; those drivers see only the placeholder text.

## Out of scope

Video, cleanup of abandoned uploads, copying a chat file into Documents, fixing HEIC in Documents, movemanager desktop.
