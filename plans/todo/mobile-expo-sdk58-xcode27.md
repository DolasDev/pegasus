# Mobile — upgrade Expo SDK 55 → 58 so iOS builds on Xcode 27 (Apple deadline April 2027)

- **Branch (when started):** `chore/mobile-expo-sdk58` via `scripts/new-worktree.sh chore mobile-expo-sdk58`
- **Goal:** the driver app (`apps/mobile`) builds on an Xcode 27 / iOS 27 SDK EAS image and still
  launches on iOS 27, before Apple stops accepting older-SDK uploads.
- **Filed:** 2026-12-10 (Steve). **Hard deadline:** April 2027. Target: land in Q1 2027.

## Why

Apple accepted iOS 1.1.0 build 7 (2026-12-10) with **warning ITMS-90725**: _"This app was built with
the iOS 26.2 SDK. Starting April 2027, iOS and iPadOS apps must be built with the iOS 27 SDK or later,
included in Xcode 27 or later."_ It is a warning (ASC `buildUploads` → `state.warnings`, `errors: []`),
so nothing is blocked today. From April 2027, **every iOS upload fails** until this lands, including
urgent fixes.

## Current state (verified 2026-12-10, main `fe5f149c`)

- `apps/mobile/package.json`: `expo ~55.0.32`, `react-native 0.83.10`, `react 19.2.0`, all `expo-*`
  packages `~55.x`, `react-native-reanimated 4.2.1`, `react-native-screens ~4.23.0`,
  `react-native-gesture-handler ~2.30.0`, `react-native-safe-area-context ~5.6.2`,
  `@react-native-async-storage/async-storage 2.2.0`, `react-native-document-scanner-plugin ^2.0.4`
  (third-party native module, so it is the most likely to break).
- `apps/mobile/eas.json`: **no `ios.image` pinned** → EAS's `auto` resolves by Expo SDK. SDK 55 =
  `macos-sequoia-15.6-xcode-26.2`, which is where the 26.2 SDK came from. `cli.version` `>=21.0.0 <22.0.0`;
  `node` `24.16.0` on every profile; iOS `resourceClass: m-medium`; `production` has `autoIncrement: true`.
- `app.json` plugins: `expo-router`, `expo-build-properties` (Android minify/shrink only),
  `expo-image-picker`, `expo-secure-store`, `expo-web-browser`, `expo-notifications`, `expo-contacts`,
  `react-native-document-scanner-plugin`. Marketing `version` is `1.1.0`.
- Continuous Native Generation: `apps/mobile/ios` and `apps/mobile/android` are **gitignored**, so EAS
  prebuilds them. There are no native projects to hand-edit.

## What EAS offers (docs.expo.dev/build-reference/infrastructure, modified 2026-11-09)

| Image                           | Xcode   | Alias              |
| ------------------------------- | ------- | ------------------ |
| `macos-tahoe-26.6-xcode-27.2`   | 27.2    | (none)             |
| `macos-tahoe-26.6-xcode-27.1`   | 27.1 RC | `latest`, `sdk-58` |
| `macos-tahoe-26.6-xcode-27.0`   | 27.0    | (none)             |
| `macos-tahoe-26.5-xcode-26.6`   | 26.6    | `sdk-57`           |
| `macos-tahoe-26.4-xcode-26.4`   | 26.4    | `sdk-56`           |
| `macos-sequoia-15.6-xcode-26.2` | 26.2    | `sdk-55`           |

Expo's warning about the Xcode 27 images: _"Apps built on Xcode 27 images, including `latest`, launch on
iOS 27 only if they use the UIKit scene life cycle."_ The scene opt-in
(`expo-build-properties` → `ios.enableSceneSupport`) is documented from SDK 57.

**Decision: do NOT just pin an Xcode 27 image on SDK 55.** It would satisfy Apple's upload check but
risks an app that **does not launch on iOS 27**, and SDK 55 has no scene-support switch. Upgrade the
SDK instead, to the version Expo pairs with Xcode 27 (SDK 58).

## Checklist

- [ ] 0. Re-read the Expo infrastructure page and the SDK 56 / 57 / 58 changelogs. Images and aliases
      move. Confirm SDK 58 is stable (not beta), its RN / React versions, its minimum Node, and the
      `eas-cli` version it needs. Confirm `react-native-document-scanner-plugin` has an SDK 58 / new-RN
      compatible release (or pick a replacement).
- [ ] 1. Worktree: `scripts/new-worktree.sh chore mobile-expo-sdk58`.
- [ ] 2. **SDK 56**: `cd apps/mobile && npx expo install expo@^56.0.0 && npx expo install --fix`;
      apply breaking changes; `npx expo-doctor`; `npm test` (jest, 76 suites / 724 tests on 2026-12-10);
      `npx tsc --noEmit`. Commit.
- [ ] 3. **SDK 57**: same steps. Commit.
- [ ] 4. **SDK 58**: same steps. Commit.
- [ ] 5. Scene life cycle: confirm whether SDK 58's template uses the UIKit scene life cycle by
      default. If not, add `ios.enableSceneSupport: true` to the `expo-build-properties` plugin in
      `app.json`. Check that `expo-router` deep links, `expo-notifications` tap handling and
      `expo-web-browser` / SSO redirects still work under scenes (they hook app-delegate URL and
      notification callbacks).
- [ ] 6. `eas.json`: leave `ios.image` unset (`auto` → `sdk-58` → Xcode 27.1), or pin `"image": "sdk-58"`
      on the store profiles if we want it explicit. Check the exact key against the `eas.json` reference
      first. Bump `cli.version` / `node` if step 0 requires it, and update `mobile-release.yml` if it
      installs a pinned `eas-cli`.
- [ ] 7. Lockfile: the SDK bumps change root `package-lock.json` (hoisted monorepo). Per CLAUDE.md
      "Dependency Management", resolve to ONE version of each package across the repo. Never nest or
      override. Check that tenant-web / admin-web aren't dragged onto a different `react` / `react-dom`
      (mobile pins `react 19.2.0`).
- [ ] 8. Staging build: `gh workflow run mobile-release.yml --ref <branch>` is not allowed for prod
      (the `prod` env is main-only). Use `-f env=staging` with `ios_build=device` and an Android APK.
      Install on a real **iOS 27** device and an Android device.
- [ ] 9. Device regression pass (both platforms): cold start; sign-in (password + SSO); session refresh
      after backgrounding; push notification receipt and tap-through; document scan + upload; itinerary
      (ETA, Arrived, Mark done); trip screen; chat; labor / crew; contacts import; permission prompts;
      To Do list.
- [ ] 10. Bump `app.json` `version` (e.g. `1.2.0`) if 1.1.0 has been App-Store-approved by then.
      Otherwise TestFlight rejects the upload (90062 / 90186, see GOTCHAS). Check with ASC
      `appStoreVersions` first.
- [ ] 11. PR → merge queue. Then prod release from main:
      `gh workflow run mobile-release.yml --ref main -f env=prod -f platform=all -f ios_build=store -f submit=true`.
      Verify the iOS upload via ASC `buildUploads`, not the EAS status: no 90725 warning, `state: COMPLETE`.
      Verify the Android submission lands on the alpha track.
- [ ] 12. Archive this plan to `plans/completed/` in the PR.

## Files expected to change

- `apps/mobile/package.json`, root `package-lock.json`
- `apps/mobile/app.json` (`expo-build-properties` scene support, and maybe `version`)
- `apps/mobile/eas.json` (`cli.version` / `node` / maybe `ios.image`)
- `apps/mobile/**` source and tests touched by SDK 56–58 breaking changes
- maybe `.github/workflows/mobile-release.yml` (eas-cli / node pins)

## Risks

- **Third-party native module** `react-native-document-scanner-plugin` may lag the new RN. Document
  scanning is a core driver flow.
- **Scene life cycle** changes where URL-open and notification callbacks arrive, which can break SSO
  return, deep links and push tap-through. Test it on a device; jest can't catch it.
- **Lockfile churn** in a hoisted monorepo can pull web apps onto new React versions.
- **EAS stored env vars override `.env`** for the `production` environment (see the mobile memory /
  GOTCHAS). The SDK bump doesn't change that, but double-check the staging build hits staging.
- **Android ships the same upgrade**, so it needs the same regression pass, even though only iOS has
  the deadline.
- Existing installs: a native upgrade is a store build (no OTA / expo-updates in this app).
