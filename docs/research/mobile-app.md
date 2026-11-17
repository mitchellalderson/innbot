# Mobile app: recommended approach

Research note, 2026-11-16. Not built. Online sources were checked on this date.

## Decision

**Build `apps/mobile` with React Native on Expo, not Flutter.**

- **The contract is TypeScript.** `@innbot/shared` (Zod route table, `StreamEvent`, domain types) and the web transport compile into an Expo app unchanged. A Flutter app would re-type about 1,100 lines of schemas in Dart and keep the two in sync by hand or with codegen.
- **Live updates.** Inngest Realtime has no Dart client. The documented subscribers are TypeScript (`inngest/realtime`, `useRealtime`) and Go ([realtime docs](https://www.inngest.com/docs/features/realtime), [subscribing](https://www.inngest.com/docs/reference/typescript/v4/realtime/subscribing)). The TypeScript client uses a WebSocket, so it should run on React Native, though nobody documents that yet. Flutter would need a server bridge or a reimplementation of an undocumented protocol.
- **Clerk support.** `@clerk/expo` is Clerk's maintained SDK ([Expo quickstart](https://clerk.com/docs/expo/getting-started/quickstart)). `clerk_flutter` is `0.0.18-beta`, and its pub.dev page says it is "provided as-is — not officially supported by Clerk" ([pub.dev](https://pub.dev/packages/clerk_flutter), [beta changelog](https://clerk.com/changelog/2025-03-26-flutter-sdk-beta)). Auth is the wrong place for a beta, community-maintained dependency.
- **Team fit.** The team writes TypeScript and React, so the stores, the approval logic and the card components carry over as patterns, and often as code.

Flutter's real advantages are smoother rendering and one strong UI toolkit. They don't outweigh rebuilding the contract, a realtime bridge and beta auth.

### Options compared

| | Expo (RN) | Flutter | Capacitor | PWA |
|---|---|---|---|---|
| Shares `packages/shared` and the API client | Yes, as is | No (Dart port or OpenAPI codegen) | Yes (it is the web app) | Yes |
| Inngest Realtime | TS client, needs a spike on Hermes | No client: SSE/WS bridge | Works (browser) | Works while open |
| Clerk | `@clerk/expo`, maintained; native `AuthView` in beta | `clerk_flutter` beta, community-maintained | No first-party SDK; web Clerk in a WebView has cookie and origin issues | `@clerk/react` works |
| Push | `expo-notifications` + Expo Push or direct FCM/APNs | `firebase_messaging`, mature | Plugin, works | Web Push; iOS only for home-screen installs; no action buttons on iOS |
| Approve from the notification | Categories with action buttons | Yes, via `flutter_local_notifications` | Plugin, more glue | Not on iOS |
| Streaming markdown | Native markdown libraries; heavy re-render risk | Very good | Reuses web rendering | Reuses web rendering |
| Camera and photos | `expo-image-picker` | `image_picker` | Plugin | `<input capture>` only |
| Design tokens | Generate a TS theme from `tokens.css` | Generate a Dart `ThemeData` | Reuses CSS | Reuses CSS |
| Store review risk | Low | Low | Medium: guideline 4.2 for wrapped web apps | None (not in stores) |
| Effort to MVP | ~6–8 weeks | ~10–12 weeks | ~3–4 weeks, but desktop UI on a phone | ~2–3 weeks, weak push |

The web app is a desktop-first three-column layout (spec §7), so wrapping it in Capacitor or shipping it as a PWA gives a cramped phone UI with weak push. A PWA is still worth doing as a cheap stopgap; see phase 0.

## Architecture

```
apps/mobile          Expo (SDK current), expo-router, dev builds (push needs one, not Expo Go)
packages/shared      unchanged: Zod contract, StreamEvent, domain types
packages/client      NEW: the typed API client + realtime Transport, moved out of apps/web/src/lib/api.ts
                     (platform-neutral: fetch + an injected token getter + an injected subscribe)
design-system/       + a build script: tokens.css -> tokens.native.ts (colours, spacing, radii, type)
```

- **Shared code.** Move `serverTransport` and the typed request helper into `packages/client`. The web app and mobile both depend on it, and the move doesn't change the contract. Each platform passes its own `getToken` (`@clerk/react` or `@clerk/expo`) and base URL. The mobile app can't use the Vite proxy, so it calls an absolute API origin.
- **Realtime: primary path.** Use the same `/api/live/token` and `inngest/realtime` `subscribe()` as the web app. Spike it on Hermes first, because it may need polyfills (`TextDecoder`, `ReadableStream`).
- **Realtime: fallback.** If the spike fails, add a thin SSE bridge, `GET /api/live/stream`. It is a Hono `streamSSE` route that subscribes server-side with the same scoped channel and forwards `StreamEvent`s. Read it with `react-native-sse`. The bridge would also serve any future non-TypeScript client.
- **Resyncing.** Realtime has no replay (`events.ts`), so on each foreground or reconnect the app refetches the open conversation and `/tasks`. `run.delta` carries the full text, so a missed delta costs nothing.
- **Background.** The app holds no socket in the background (spec rule 4: the app holds no state). Push carries everything that matters while it is closed.
- **Push.** Use `expo-notifications` with Expo Push Service to start. It uses one API for APNs and FCM: batches of 100, 600 per second, receipts, and an access token for security ([sending](https://docs.expo.dev/push-notifications/sending-notifications/)). Keep the sender behind a `PushProvider` interface so direct FCM/APNs can replace it later.
- **Notification actions.** Register a `approval` category with Approve and Deny buttons through `setNotificationCategoryAsync`. Approve uses `isAuthenticationRequired` so it needs an unlocked device; Deny uses `isDestructive` and doesn't open the app ([notifications SDK](https://docs.expo.dev/versions/latest/sdk/notifications/)). A background task (`expo-task-manager`) posts the action token. Expo documents background action handling for Android only, so on iOS the app may need to open briefly. Verify this in the spike.
- **Streaming and markdown.** Render plain text while `run.delta` streams, throttled to about 10 frames a second, and parse markdown only when `post.created` replaces it. Reasoning sits behind a collapsed row (spec §8.2).

## MVP screens and navigation

Bottom tabs: **Home · Chats · Tasks · Routines · Me**.

1. **Sign in.** Clerk; native `AuthView` once it leaves beta, the hosted flow until then. Includes the workspace switcher.
2. **Home.** The Home conversation, plus a "needs you" count.
3. **Chats.** A list of DMs and channels with unread and working marks. Opens a conversation.
4. **Conversation.** The stream, the activity line, work cards (collapsed; tap for details), and approval, secret-request and "Message from…" cards. The composer has attach (camera, photos, files), send-while-working, and an outbox strip.
5. **Approval sheet.** The full card: who is asking, the effect, why, and the input. It offers Allow once, for this run, for this conversation, Always, and Deny. Tainted runs offer no standing choices. Approving takes a deliberate tap; there is no swipe-to-approve.
6. **Secret request.** A write-only paste field that reads the clipboard only on a tap and shows "Saved" afterwards.
7. **Tasks.** Everything that needs you, across conversations.
8. **Routines.** A list with last result, pause and run now. Editing stays on desktop.
9. **Me.** Notification settings (the global dial, quiet hours, digest), devices and sign out.

Deep links (`innbot://c/:channelId`, `innbot://approval/:id`) open from notifications.

## Server additions

- **Device registration.** Add `POST /devices` with `{ pushToken, platform, appVersion, locale, tz }`, and `DELETE /devices/:id`. Each device row has `orgId` and `userId`, is scoped by `tenantDb`, and is removed on `DeviceNotRegistered` receipts or sign-out. These are additive routes in `api.ts`.
- **Push notifier.** Add an Inngest function `push-notifier`, triggered by the same domain events that feed `bus.publish`: approval requested, run finished, routine result, and secret request. It runs these steps:
  1. Load the user's devices and preferences.
  2. Apply quiet hours and initiative (spec §4.4). Silent: drop. Digest: append to a `push_digest` row. Notify or Interrupt: send. Urgent bypasses quiet hours. During quiet hours, approvals go to the outbox and never push.
  3. Send through `PushProvider` in a `step.run`, keyed for idempotency on `eventId:deviceId`.
  4. A `step.sleep` of about 15 minutes, then a receipts check.

  A `push-digest` cron sends the morning and evening batches and the release when quiet hours end. Payloads hold ids and a short, redacted preview: no secrets, and no tainted content beyond a title.
- **Notification action endpoint.** `POST /api/notify/act` with `{ token, action: "approve" | "deny" }` and no Clerk session. The token is a server-signed JWT (HS256, key in env) with these claims:
  - `approvalId`, `orgId`, `userId` and `deviceId`.
  - `scope: "once"`. Standing scopes are never granted from a notification.
  - `exp` of 10 minutes or the approval's own timeout, whichever is sooner.
  - `jti`, recorded so each token works once.

  The server rechecks that the approval is still pending, writes the ledger with `via: "notification"`, then sends `innbot/approval.answered` exactly as `POST /approvals/:id` does. An expired or used token returns a calm "Open innbot to answer".
- **Live.** Add an absolute `apiBaseUrl` and CORS allowance for the app, and the SSE bridge if needed.

## Phased plan

| Phase | Scope | Effort |
|---|---|---|
| 0 | Optional PWA manifest and Web Push for desktop browsers, a stopgap | 3–5 days |
| 1 | Spikes: `inngest/realtime` on Hermes, `@clerk/expo` with orgs, notification actions on iOS | 1 week |
| 2 | Extract `packages/client`; token generator; Expo app shell, sign-in, Chats, Conversation (read, send, stream), resync | 2–3 weeks |
| 3 | Approval and secret cards, Tasks, uploads (camera and photos to `POST /files`) | 1.5 weeks |
| 4 | Devices, push notifier, digest and quiet hours, action endpoint, deep links | 1.5–2 weeks |
| 5 | Routines, Me, polish; TestFlight and Play internal track; store submission | 1–1.5 weeks |

That is about 7–9 weeks for one engineer, or about 5 with two (server and app in parallel after phase 2).

## Risks and open questions

- **Realtime on React Native is unverified.** The SSE bridge is the fallback, at about 2 days.
- **iOS notification actions in the background.** Expo documents the background task for Android only. iOS may foreground the app for Approve. That is acceptable, but test it.
- **Approving from the lock screen is a security choice.** The proposal: once-only scope, an unlocked device for Approve, single-use short tokens, and every answer in the ledger. Should approvals from tainted runs be push-viewable but never approvable from the notification?
  **Decided (product owner, 2026-11-17): yes, approving from the notification is allowed for tainted runs too**, with the safeguards above (once-only scope, unlocked device, single-use short token, ledgered).
- **App Store review.** Agents that act on the user's behalf need a clear privacy policy and AI disclosure. Sign in with Apple is required if other social logins are offered.
- **Fonts.** Circular and Whyte aren't licensed for innbot (`tokens.css`), so the native app needs a licensed or substitute face.
- **Self-hosted and `AUTH_MODE=none`.** A phone can't reach a loopback-only server. Is mobile Clerk-only, or do we add device pairing (spec "paired devices" is stubbed)?
- **Expo Push dependency.** It is a third-party hop that can see payloads, so keep them minimal and keep the `PushProvider` interface ready to swap for direct FCM/APNs.
- **Unread state per device** (spec §10.4) needs a server-side read cursor keyed by device.
