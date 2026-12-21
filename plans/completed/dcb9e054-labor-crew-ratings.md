# Labor crew ratings: mine, company and all companies

**Repo:** pegasus · **Branch:** `feat/labor-crew-ratings` (worktree via `/workstream-start feat labor-crew-ratings <this file>`)

**Status:** approved by Steve 2026-12-21. Implemented; PR pending. Owed after merge: Deploy green, then the EAS build on Steve's go.

## Context

Labor crew cards show a person's own stars plus one average across every company, and only once 3 people have rated. Web shows just that average in the list and no rating in the detail. Steve wants three ratings on both the summary and detail cards, on mobile and web: the user's own, their company's average, and the average across all tenants.

## Decisions (Steve, 2026-12-21)

- Both averages show **from the first rating**, always with the **number of reviews**. This replaces the 3-rater minimum.
- **Accepted consequence:** a single rating is no longer hidden. With one review, the average is that person's stars; subtracting the company figures from the all-companies figures can also reveal another company's rating.
- Ratings given before this change **count too**, including lone ones.
- Comments and raters' identities stay private. No name, comment or company is ever returned.
- Web is **view only**. Ratings are still set in the mobile app, for a crew in the person's own list.

"Company" means ratings by users of the caller's tenant (`CrewLink.tenantId`), whether or not the crew is on the company list. The all-companies figure includes the caller's company, and both include the caller's own rating.

## What users see

```
Summary (mobile card)              Detail (mobile and web)
  Mine           ★★★★☆               My rating        ★★★★☆  (or "Not rated")
  Company        4.5 (2 reviews)     Company average  4.5 ★ · 2 reviews
  All companies  4.1 (9 reviews)     All companies    4.1 ★ · 9 reviews
```

- With no ratings, an average says "No reviews". One rating says "1 review".
- Web list: the single Rating column becomes three: **My rating**, **Company**, **All companies**.

## Changes

**Domain** (`packages/domain/src/labor/index.ts`)

- `aggregateRating` returns the average from 1 rating and null for none. Remove `minCount` and `MIN_RATERS_FOR_AVERAGE`, including the export in `src/index.ts`.

**API** (no migration, no new route)

- `repositories/labor.repository.ts`: `starsByCrew` also selects `link.tenantId`. It stays one query.
- `handlers/labor.ts`: `crewDto` adds `companyAverageRating`, using only rows where `tenantId === who.tenantId`. The filter must be explicit, because these models are not tenant-scoped by the Prisma client.
- `averageRating` keeps its name and all-companies meaning, so installed app builds keep working. They will also start showing it from 1 rating.
- `crewDtos` feeds list, search and detail, so all of them get the field.
- `lib/openapi-spec.ts` (crew schema, near line 4932): add the field and correct the threshold wording.

**Mobile**

- `src/types/labor.ts`: add optional `companyAverageRating`, so the app tolerates an older API.
- New `src/components/CrewRatings.tsx`, holding the three labelled rows, used by both cards.
- `src/components/CrewCard.tsx`: use it in place of the stars and "avg". This also covers the Labor list and `app/labor/assign.tsx`.
- `app/labor/[phone].tsx`: show the averages once, in a Ratings section for every crew. The star picker and comment stay only for crews in my list; otherwise show "Not rated". Remove the two duplicate average lines.
- `app/labor/import.tsx` says the rating "stays private". Reword it: stars count toward the averages, while the comment and nickname stay private.

**Web**

- `api/queries/labor.ts`: add the field.
- `routes/LaborModule.tsx`: three rating columns.
- `labor/CrewDetailDrawer.tsx`: a read-only Ratings section above the header form. It includes my own comment when there is one.

**Docs**

- Update the privacy wording in the `handlers/labor.ts` header and the `CrewRating` comment in `schema.prisma`.
- Update the labor crews entry in `DECISIONS.md` with the new rule and its accepted consequence.
- No SDK change: these routes are for signed-in users only, not API clients.

## Tests (written first)

- **Domain:** no ratings gives null; one rating gives that value with count 1; rounding.
- **API:** two tenants rate the same crew, and each sees its own company average and the same all-companies average. Cover list and detail, a crew only on the company list, one rating, and clearing a rating. Assert no other rater's comment or identity appears in the response. Replace the existing "only from three raters" test.
- **Mobile:** card and detail with all three, with none, with "1 review", when not in my list, and with the field missing.
- **Web:** the three columns and the drawer section, rated and unrated, with no rating inputs.

## Verification

1. Run `npm run typecheck`, `npm run lint` and `npm test` with local Postgres up, so the API tests do not skip. Run the mobile suite too.
2. Run the web app against the local API and check the list and drawer. Check the mobile cards at phone width for wrapping.
3. Review the diff, then open one PR through the merge queue with `/workstream-finish`.

## Release

API and web go live on merge through CI. The mobile change needs a new EAS build (no OTA path), dispatched after the API deploy is green and only on Steve's go.
