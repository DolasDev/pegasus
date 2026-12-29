# Demo request form on pegasusmovemanager.com

- **Status:** approved by Steve 2026-12-25, all four defaults accepted.
- **Branch / worktree when approved:** `feat/demo-request-form`, via `scripts/workstream-start.sh feat demo-request-form <this file>`
- **Goal:** a prospect who has watched a video can ask for a demo on the page, without needing an email program.

## Why

"Request a demo" is a `mailto:` link today. It does nothing useful for anyone whose browser has no mail program set up, and we can't tell when that happens. The four videos all end by asking for a demo.

## What the visitor sees

1. "Request a demo" in the hero jumps to a form in the "Talk to us" section, which replaces the "Email us" button there. `admin@dolas.dev` stays visible beside it.
2. Fields: **name, company, work email** (required); **phone, "How does your operation run today?"** (optional).
3. One line under the button: we use these details only to reply about a demo.
4. Submit leads to `/thanks.html`. If something fails, `/demo-error.html` says so and gives the email address.

"Ask for pricing" stays an email link in this version.

## What Steve gets

A plain-text email in one fixed inbox with the visitor's details. Pressing Reply answers the visitor. Each request is also saved for 90 days, so one is not lost if the email fails.

## Decisions for Steve

| #   | Question                                                                                             | Default if you just say "approved"                          |
| --- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| 1   | Which inbox gets the requests?                                                                       | `admin@dolas.dev`                                           |
| 2   | Are the five fields right?                                                                           | As listed above                                             |
| 3   | The privacy policy linked in the footer describes only the driver app. Extend it to cover this form? | Yes, one short section; you read the wording before release |
| 4   | Pay for AWS's bot-blocking firewall?                                                                 | No. Start with the free protections below                   |

## Design

- **No JavaScript.** A native form posts to the relative path `/demo-request`. Same files work on staging and prod.
- **CSP:** `form-action 'none'` becomes `'self'`. Nothing else is loosened.
- **CloudFront:** one new behaviour for `/demo-request`: all methods allowed, no caching, same security headers. The viewer's Host header is not forwarded (confirm the right managed policy in the AWS docs).
- **Handler:** a small dedicated Lambda in `CompanySiteStack` behind a function URL. Not the main API: its request limit is shared with customers and its environment is near the 4 KB cap.
  - The URL is public. AWS's signed CloudFront-to-Lambda access needs the browser to send a hash of the body for POST, which a form without JavaScript can't do.
- **Source:** `apps/api/src/lambda-demo-request.ts`, where the other stacks' handlers live. Never in `apps/company-web`: that whole folder is published.
- **Responses:** always a 303 to `/thanks.html` or `/demo-error.html`. Never 403/404, which the site maps to its 404 page.
- **Storage:** a private S3 bucket. _Changed while building:_ the plan said DynamoDB, which would have added a library. Each request instead claims a numbered key (`requests/<day>/<nn>.json`) that S3 refuses to overwrite, so one write saves it and enforces the cap.
- **Order:** check input, count, save, email. Saved but not emailed: visitor sees thanks, we get an alarm. Not saved: error page and an alarm.
- **Email:** from the environment's existing `no-reply@pegasus[-qa].dolas.dev`, Reply-To set to the visitor. Never sent _to_ the visitor, so the form can't be used to spam others. Never from `pegasusmovemanager.com`, whose mail record forbids sending.

### Spam and abuse

- Hidden trap field, hidden by a class in `styles.css` (inline styles are blocked). Filled in: show the error page (it has our email address, in case autofill ever fills it for a real person), save and send nothing.
- **Hard cap of 50 requests a day**, by the numbered keys. Over it: error page with the email address, plus one alarm. This matters because the form shares its sending account with customer portal sign-in codes.
- Length limits on every field, body size limit, and line breaks stripped from anything reaching Subject or Reply-To.
- At most 5 copies of the function run at once, so a flood can't slow the product. (Changed while building: throttles setting off the account-wide alarm is what we want here.)
- Logs carry a request id and outcome, never the visitor's details.

## Files

- `apps/company-web/`: `index.html`, `styles.css`, new `thanks.html` and `demo-error.html` (both `noindex`)
- `apps/api/src/lambda-demo-request.ts` and its test
- `packages/infra/lib/stacks/company-site-stack.ts` and its test; `packages/infra/bin/app.ts` (sender, inbox)
- `.github/deploy-manifest.json`: add `CompanySiteStack` to the `api` component, otherwise a handler change would never be released; test it as in #1095
- `apps/tenant-web/public/privacy.html`, if decision 3 is yes
- `DECISIONS.md`: the site now has one dynamic path

## Steps

- [ ] 0. (still open: AWS sign-in expired; must be done before merging) **Check email sending is open.** Not verified yet: the AWS sign-in on this computer has expired. Steve runs `! aws sso login --sso-session dolas --use-device-code`; then read the SES account status in staging and prod. If either is still restricted, the inbox must be confirmed once by clicking a link in an email from AWS.
- [x] 1. Handler, tests first: valid, missing or oversized fields, line-break injection, trap field, cap reached, save fails, email fails
- [x] 2. Infrastructure, tests first: new path, CSP, bucket, narrow permissions (send from one address only), alarms to the existing `pegasus-alarms` topic, manifest
- [x] 3. Form and two pages; labels, keyboard, light and dark, phone width
- [x] 4. Local browser test under the real CSP, including the redirect after submit, which some browsers also check against `form-action`
- [ ] 5. PR, merge on Steve's word. Merging releases to staging and then straight to prod, so step 4 has to be thorough
- [ ] 6. Staging: a real submit arrives and Reply goes to the visitor; a trap submit sends nothing; all four videos still play
- [ ] 7. Prod: the same, with one clearly marked test request that Steve confirms receiving

## State at PR time

Steps 1-4 done and tested. Browser test: Chromium only (Safari and Firefox are not installed here). Steps 0, 6 and 7 remain, and Steve reads the privacy wording (section 13 of `privacy.html`) before the merge.

## Risks

- **First email may land in spam.** Step 7 checks it; if so, add a filter in the inbox.
- **A flood could use up the day's 50** and turn real prospects to the email address. The alarm tells us, and the paid firewall is the next step.
- **Cost:** expected to be pennies a month at this volume. The firewall is left out because it has a fixed monthly charge.

## Out of scope

CRM, calendar booking, automatic replies to the visitor, visitor analytics, the pricing link.
