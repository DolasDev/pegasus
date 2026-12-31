# Pegasus Mobile — Driver App

A production-ready React Native app built with Expo for truck drivers to manage moving and storage orders.

## Features

### Core Functionality

- **Driver Authentication**: Mock login with AsyncStorage session persistence
- **Order Dashboard**: List view of all assigned orders with status indicators
- **Order Details**: Complete order information including customer, locations, and inventory
- **Status Management**: Update orders through workflow (Pending → In Transit → Delivered)
- **Proof of Delivery**: Camera integration for capturing delivery photos
- **Settings**: Driver profile, app info, and account management
- **To Do** (`app/(drawer)/todo.tsx`): the driver's open tasks from `GET /api/v1/me/tasks`, grouped
  Overdue / Today / Upcoming by order. The API computes them from the driver's itinerary (the last 14
  days) and the order's documents, so a task clears itself: **Mark done** posts the same DONE fact as
  the itinerary's button, and **Upload** opens the document modal with the type preset (BOL or weight
  ticket). **Enter time** (`submit-eta`, N days before an act) opens the trip screen for a trip
  activity, or the itinerary ETA editor with the arrival window on for any other act; only a
  window clears it. **Enter weight** and **Submit** (paperwork) open the shipment screen's forms on
  the To Do, and **Answer** opens an offered trip. The app lists the targets it can open in
  `?supports=` (older builds
  would treat them as mark-done), and an unknown target is a no-op, never mark-done.
  **Later** snoozes until 6 am tomorrow. One load (`src/context/TasksContext.tsx`) feeds the
  screen, the drawer badge (overdue + today) and the Dashboard card, so each refresh is a single
  legacy read; it reloads when the screen gains focus and on pull-to-refresh, never on a timer.
  Hidden until the tenant enables a rule (tenant-web: Settings → App → Operations → Driver To Do), and
  for Operations-only users. **Can't do it** (andon) blocks a task with a reason
  (`src/components/BlockTaskModal.tsx`). The first block notifies the move's dispatcher (type
  `task.blocked`; tapping it opens the order's chat), or every operations user when the move has no
  dispatcher with a Pegasus login (the API's `notifiedVia` says which). A blocked task stays on the
  list, marked, even if snoozed, until it's done or unblocked. If nobody could be told, the app says so.
- **Account** (`app/(drawer)/account.tsx`): the driver's current balance and pending settlements, from
  `GET /api/v1/me/driver/metrics` (the Dashboard's source). It reloads on focus and on pull-to-refresh.
  Never add the two figures: the current balance already includes this month's settlements. Hidden for
  Operations-only users. It also shows what the current balance is made of (`balanceBreakdown`, left
  out when the site hasn't the update), escrow held and the last month-end.
- **Pay detail** (`app/pay-detail.tsx`, opened from Account): the settlements awaiting payout, and this
  month's settlements, advances and deductions, from `GET /api/v1/me/driver/pay-detail`. Read live and
  never kept. Shown when `/me/driver` says `driverPayDetailEnabled` (tenant-web: Settings → App →
  Operations → Driver pay detail, plus a MoveManager with the update). Grouping and labels are in
  `src/utils/pay-detail.ts`; every subtotal is worked out from the rows under it.
- **Activity** (`app/(drawer)/activity.tsx`, header bell): what happened that concerns you, from
  `GET /api/v1/me/activity`: trip and move assignments, @mentions in a move chat, and messages from
  the office, blocked drivers (their dispatcher, else operations users), and messages from the company's automations (SDK
  `notify`, type `workflow.message`, Activity only unless the user picks Push). Every push of those types is now also an Activity row (the API's `notify()`), so a
  dismissed notification isn't lost. Rows on one order group ("2 updates on #4242"). Tapping a row
  opens the same screen as tapping the push (`notificationRoute` in `src/services/pushNotifications.ts`
  is shared by both). Opening the screen clears the bell; tapping a row marks it read. The bell's
  count (`src/context/ActivityContext.tsx`) refreshes on launch, when the app returns to the
  foreground, and when a push arrives, never on a timer. **Settings** on the Activity screen
  (`app/notification-settings.tsx`) chooses, per type, Push / Activity only / Off. Plain chat
  messages (no @mention) stay push-only: Messages has its own unread count.

### UI/UX

- **Trucker-Friendly Design**: High contrast colors, large fonts (18pt+), and touch targets (48px+)
- **Status-Coded**: Color-coded badges (Yellow=Pending, Blue=In Transit, Green=Delivered)
- **Responsive**: Works on all screen sizes (phones and tablets)
- **TypeScript**: Full type safety with complete data schema

## Tech Stack

- **Framework**: React Native with Expo SDK 54
- **Routing**: Expo Router (file-based routing)
- **State Management**: React Context + AsyncStorage
- **Styling**: StyleSheet with design system
- **Permissions**: Camera, Photo Library
- **TypeScript**: Full type safety

## Prerequisites

- Node.js 18+
- npm or yarn
- Expo account (for building)
- EAS CLI (for deployment)

## Getting Started

### Installation

```bash
# Install dependencies
npm install
```

### Running the App

```bash
# Start the development server
npm start

# Run on device
# - Press 'i' for iOS simulator
# - Press 'a' for Android emulator
# - Scan QR code with Expo Go app
```

### Config (`.env`) and running in a browser

`apps/mobile/.env` holds the API URL and Cognito IDs. Don't hand-edit it — it
goes stale (an old one pointed at the pre-split account's API, which 500s on
sign-in). Regenerate it from SSM exactly the way release builds do:

```bash
aws sso login --profile dolas-pegasus-prod-ro   # if the session expired
npm run env:prod                               # → apps/mobile/.env (prod)
```

To use the app **in a browser** (any tailnet device), run:

```bash
npm run dev:web    # then open http://100.69.252.113:8081
```

The deployed API's CORS allowlist rejects the Metro origin, so `dev:web` points
the app at Metro itself and Metro forwards `/api/*` to the real API
(`metro/api-proxy.js`, dev server only). Set `REACT_NATIVE_PACKAGER_HOSTNAME`
to serve on another address. Caveats: it is the **live API with real data**;
SSO sign-in can't complete on web (`movingapp://` redirect); the document
scanner is a no-op stub on web (`metro/document-scanner.web.js`).

### Demo Credentials

Login with any email and password (minimum 4 characters).

Example:

- Email: `driver@test.com`
- Password: `test1234`

## Mock Data

The app includes 4 sample orders with different statuses:

- **Order #12345**: Pending (LA to San Francisco)
- **Order #12346**: In Transit (San Diego to Phoenix)
- **Order #12347**: Delivered (Las Vegas to Reno)
- **Order #12348**: Pending (Oakland to Sacramento)

## Data Schema

### TruckingOrder Interface

```typescript
{
  orderId: string;
  orderNumber: string;
  pickup: LocationData;
  dropoff: LocationData;
  inventory: InventoryItem[];
  customer: CustomerInfo;
  status: 'pending' | 'in_transit' | 'delivered' | 'cancelled';
  proofOfDelivery?: ProofData;
  assignedDriverId: string;
  createdAt: string;
  updatedAt: string;
}
```

See `src/types/index.ts` for complete schema

## Building for Production

### Prerequisites

1. Create Expo account: https://expo.dev
2. Install EAS CLI: `npm install -g eas-cli`
3. Login: `eas login`
4. Configure: `eas build:configure`

### Build Commands

**Preview (Internal Testing):**

```bash
eas build --platform all --profile preview
```

**Production (App Stores):**

```bash
eas build --platform all --profile production
```

### iOS Device Registration

For preview builds, register devices:

```bash
eas device:create
```

See **DEPLOYMENT_GUIDE.md** for complete instructions

## Project Structure

```
minimal-rn-app/
├── app/
│   ├── (auth)/
│   │   ├── login.tsx              # Login screen
│   │   └── _layout.tsx
│   ├── (tabs)/
│   │   ├── index.tsx              # Dashboard (order list)
│   │   ├── settings.tsx           # Settings screen
│   │   └── _layout.tsx            # Tab navigation
│   ├── order/
│   │   ├── [id].tsx               # Order detail screen
│   │   └── _layout.tsx
│   ├── _layout.tsx                # Root layout with auth guard
│   └── +not-found.tsx
├── src/
│   ├── components/
│   │   ├── OrderCard.tsx          # Order list item
│   │   └── StatusBadge.tsx        # Status indicator
│   ├── context/
│   │   └── AuthContext.tsx        # Authentication provider
│   ├── services/
│   │   ├── mockData.ts            # Sample orders
│   │   └── orderService.ts        # Order CRUD operations
│   ├── theme/
│   │   └── colors.ts              # Design system
│   └── types/
│       └── index.ts               # TypeScript interfaces
├── eas.json                       # EAS Build configuration
├── app.json                       # Expo configuration
├── DEPLOYMENT_GUIDE.md            # Complete deployment instructions
└── README.md                      # This file
```

## App Store Submission

### Bundle Identifiers

- **iOS**: `com.movingstorage.driverapp`
- **Android**: `com.movingstorage.driverapp`

### Required Accounts

- **Apple Developer**: $99/year (https://developer.apple.com)
- **Google Play Console**: $25 one-time (https://play.google.com/console)

### Required Assets

- App icon: 1024x1024 PNG
- Screenshots: iPhone 6.7" and Android
- Privacy Policy URL
- App description

## Testing

Run tests:

```bash
npm test
```

Run with coverage:

```bash
npm run test:coverage
```

## Scripts

```bash
npm start          # Start Expo dev server
npm run android    # Run on Android
npm run ios        # Run on iOS
npm run web        # Run in browser (no API access — see dev:web)
npm run dev:web    # Browser against the deployed API, via Metro
npm run env:prod   # Regenerate .env from SSM (prod)
npm test           # Run tests
```

## Troubleshooting

### App Won't Start

```bash
# Clear cache
npx expo start -c
```

### Build Fails

```bash
# Clear EAS cache
eas build --platform [ios|android] --clear-cache
```

### Camera Not Working

Ensure permissions are granted in device settings:

- iOS: Settings → [App Name] → Camera
- Android: Settings → Apps → [App Name] → Permissions

## App Store Compliance

This app meets Apple App Store Guideline 4.2 (Minimum Functionality) requirements:

- Persistent login/logout
- Data display (order list)
- Interactive features (status updates, photo capture)
- Settings and account management
- Clear user value (order management for drivers)

## License

Proprietary - All rights reserved

---

**Version**: 1.0.0
**Last Updated**: December 2025
**Expo SDK**: 54.0.0
