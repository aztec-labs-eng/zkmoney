---
title: Anonymous usage metrics
---

# Anonymous usage metrics

Opt-in, privacy-preserving product metrics for the mobile wallet. Everything is off by default;
nothing is collected, queued, persisted, or transmitted until the user turns on **Share anonymous
usage metrics** in Settings → Account & Privacy.

## Where the code lives

| Piece | Path |
| --- | --- |
| Typed event catalogue + wire types | `packages/front-core/src/core/services/metrics/types.ts` |
| Wire schema (zod, `.strict()` everywhere) | `packages/front-core/src/core/services/metrics/schema.ts` |
| Service (queue, batching, retry, opt-in gating) | `packages/front-core/src/core/services/metrics/UsageMetricsService.ts` |
| Anonymous device id provider + store interface | `packages/front-core/src/core/services/metrics/AnonymousDeviceId.ts` |
| No-op implementation (tests/previews/default) | `packages/front-core/src/core/services/metrics/NoopUsageMetricsService.ts` |
| App-wide accessor (`usageMetrics()`) | `packages/front-core/src/core/services/metrics/registry.ts` |
| Coarse failure-reason bucketing | `packages/front-core/src/core/services/metrics/coarseFailureReason.ts` |
| Endpoint constants (per network) | `packages/core/src/constants/index.ts` (`usageMetricsUrlForNetwork`) |
| Keychain slot (native) | `packages/mobile/obsidion/react-native-keys` (`SecureMetricsDeviceId`) |
| Mobile Keychain adapter | `packages/mobile/wallet-mobile/src/platform/metrics/KeychainMetricsDeviceIdStore.ts` |
| Mobile wiring + lifecycle | `packages/mobile/wallet-mobile/src/platform/metrics/setupUsageMetrics.ts`, `app/_layout.tsx` |
| Settings UI | `modules/native-ui/ios/Screens/Settings/AccountPrivacy/`, `app/profile.tsx` |

## Endpoints

- Production (mainnet builds): `POST https://api.zk.money/anon-usage-metrics`
- Staging (testnet builds): `POST https://api.test.zk.money/anon-usage-metrics`
- Sandbox: **no endpoint** — delivery is disabled.
- Dev (`__DEV__`) builds: **no default endpoint**; only `EXPO_PUBLIC_USAGE_METRICS_URL` can point a
  local build anywhere, so local development can never accidentally post to a live tier. Tests
  intercept `fetch` and never reach the network.

Neither host exists in this repo's IaC yet — **the ingestion service is server-side follow-up
work** (see [Remaining work](#remaining-work-server-side--infra)).

## Wire contract (v1)

One `POST` per batch, `Content-Type: application/json`, no auth headers, no cookies
(`credentials: "omit"`):

```json
{
  "schemaVersion": 1,
  "deviceId": "9f2d…-uuid-v4",
  "platform": "ios",
  "osMajorVersion": "18",
  "appVersion": "1.2.3",
  "appBuild": "456",
  "environment": "mainnet | testnet | sandbox",
  "events": [
    {
      "eventId": "uuid-v4",
      "name": "payment_completed",
      "occurredAt": "2026-07-27T12:34:56.000Z",
      "sessionId": "uuid-v4",
      "flowId": "uuid-v4 (optional)",
      "props": {}
    }
  ]
}
```

Client behaviour: max 50 events per batch, max 200 events queued (oldest dropped), events expire
after 7 days, flush is debounced 5s and triggered on record/foreground/background. `2xx` acks the
batch; `408/429/5xx`/network errors retry with exponential backoff (30s base, 30min cap); any
other `4xx` is a permanent rejection and the batch is dropped (no infinite retry). Event ids are
stable across retries, so the server can dedupe on `eventId` (recommended: idempotent upsert keyed
on `eventId`).

The payload is validated against `usageMetricsBatchSchema` (zod, `.strict()`) before every send; a
server implementation should validate with the same schema and reject unknown fields.

## Event catalogue (complete)

| Event | Props | Emitted from |
| --- | --- | --- |
| `app_active` | — | once per session (service-internal, 30min idle rotation) |
| `onboarding_started` | — | `app/onboarding.tsx` fresh creation flow |
| `onboarding_milestone` | `milestone: passkey_created \| tag_claimed` | `app/onboarding.tsx` |
| `account_ready` | — | `app/onboarding.tsx` (registration succeeded) |
| `onboarding_completed` | — | `app/onboarding.tsx` (tutorial finished) |
| `funding_started` | — | deposit flow / receive-from-eth open |
| `funding_route_selected` | `route: wallet_deposit \| manual_transfer \| eth_address \| paylink_claim \| incoming_transfer` | route pickers |
| `funding_instructions_shown` | `route` | deposit address shown (never the address itself) |
| `funding_completed` | — | SIPA deposit reaches `claimed` (route not attributable; correlate via `flowId`) |
| `payment_started` | — | `usePaymentFlow` amount → confirm |
| `payment_submitted` | — | confirm → sending |
| `payment_completed` | — | sending → success |
| `payment_failed` | `reason: user_cancelled \| network \| timeout \| proving \| insufficient_funds \| rejected \| unknown` | → failed |
| `payment_cancelled` | — | sending → amount (user cancel) |
| `paylink_created` | `flavor: direct \| email` | `SendFundsLinkNative` success |
| `paylink_opened` | `flavor` | `ClaimPaylinkNative` confirm sheet shown |
| `paylink_claimed` | `flavor` | `ClaimPaylinkNative` success |

There is deliberately **no** generic `track(name, props)` API: adding an event requires extending
the typed union, the props encoder, and the zod schema. Only enum values and locally generated
UUIDs can appear in `props` — addresses, amounts, tx hashes, contacts, link contents, free text,
and raw error messages are unrepresentable.

"Abandoned" events are not emitted — the client cannot observe abandonment. Derive drop-off
server-side from the absence of the next funnel event with the same `flowId` within 24h.

## Anonymous device identifier

- Random UUID v4, generated on-device with the `uuid` package (CSPRNG-backed), never derived from
  wallet, account, key, hardware, or user data.
- Stored **only** in the iOS Keychain (`SecureMetricsDeviceId` slot:
  `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`, no biometric gate, no iCloud sync). There is
  no fallback store; if the Keychain is unreadable the service **fails closed** and sends nothing.
- Single-flighted read-or-create — concurrent callers can never persist two ids.
- Survives app launches, sessions, wallet changes, logout, and app upgrades. It may be generated
  while metrics are disabled but is never transmitted until they're enabled.
- **Reset**: Settings → "Reset anonymous device identifier" (works while disabled, entirely local)
  generates a guaranteed-different UUID, clears all queued events, and rotates session/flow ids.
  Already-accepted events cannot be retracted, and the UI says so.
- It is a pseudonymous **device-level measurement id**, not a user id, and it does not uniquely
  represent a person.

**Measurement caveat**: iOS Keychain items persist across app uninstall/reinstall, so a reinstall
usually keeps the same id (an over-count of retention, not of devices); conversely a manual reset
makes one device appear as two. Neither is compensated client-side — report metrics as "opted-in
devices", never "users".

## Privacy model

- Default-deny: props are built by a literal-pick encoder (no object spread), typed as closed
  enums, validated against a `.strict()` zod schema before send. Unknown properties fail
  validation.
- The request carries no wallet-auth context: plain `fetch` with only `Content-Type`,
  `credentials: "omit"`, no App-Attest assertion, no account headers, no cookies.
- Logging never prints payloads or the device id (counts and event names only).
- Metrics can never break wallet flows: `record()` is fire-and-forget and swallows all errors;
  delivery failures are silent.
- Kill switch: there is no remote-config framework in the app today; the practical kill switch is
  server-side (return `4xx` → clients drop batches, or simply stop resolving the host). A
  client-side remote kill switch is future work if the oxide env-registry manifest grows a slot
  for it.

## Reporting definitions

All metrics below measure **opted-in devices only** — an unknown, self-selected fraction of the
user base. Devices ≠ people: one person may have several devices, several people may share one,
and identifier resets split a device's history.

| Metric | Definition |
| --- | --- |
| Monthly active opted-in devices | Numerator: distinct `deviceId` with ≥1 `app_active` in the calendar month. Denominator: none (absolute count). Unit: devices. Source: `app_active`. Truth: ingestion DB. Limits: opt-in only; resets inflate; reinstalls carry the id. |
| Onboarding completion rate | Numerator: devices with `onboarding_completed`; denominator: devices with `onboarding_started`; window: same `flowId` (or same device within 24h). Unit: %. Limits: an app killed mid-onboarding restarts the flow without a fresh `onboarding_started`. |
| Activation | Device has `account_ready`. Unit: devices. Source: `account_ready`. Limits: log-ins on a second device don't emit it (creation only). |
| First funding | Device's earliest `funding_completed` or `paylink_claimed`. Unit: devices. Limits: only deposit rails and claims are observable; incoming direct transfers aren't counted client-side today. |
| Time to first funding | `min(funding_completed.occurredAt) − account_ready.occurredAt` per device. Unit: duration. Limits: undefined for devices that imported an already-funded account. |
| Funding-route conversion | Numerator: flows (`flowId`) with `funding_completed`; denominator: flows with `funding_route_selected` for the route; window: 7 days. Limits: `flowId` is in-memory — an app restart between start and completion orphans the completion (undercount). |
| Payment initiation → completion | Numerator: flows with `payment_completed`; denominator: flows with `payment_started`; window: same `flowId`/session. Limits: hand-off sends that complete after the modal closes may miss `payment_completed`. |
| Paylink creation → claim | Numerator: `paylink_claimed` count; denominator: `paylink_created` count, per flavor and period. Limits: **not linkable per-link by design** (that would identify the link); this is a rate of totals. Claims made on the web landing page aren't observed. |
| Repeat payment behaviour | Devices with ≥2 `payment_completed` in ≥2 distinct sessions within 28 days ÷ devices with ≥1 `payment_completed`. Limits: same opt-in/device caveats. |
| Month-1 device retention | Numerator: devices with `app_active` in days 28–34 after their first-ever `app_active`; denominator: new devices (first `app_active`) in the cohort week. Limits: identifier resets look like churn + a new device. |

## Testing

- `packages/front-core/test/services/metrics/` — intercepted-request tests at the fetch boundary
  (exact prod/staging URLs, method, headers, schema-valid body, no identity-bearing context,
  ack/retry/permanent-failure semantics, stable event ids), identifier tests (v4 validity,
  persistence, concurrency, reset, fail-closed), settings/lifecycle tests (default-off, disable
  clears queue, restart restores queue, bounds, TTL, sessions), negative zero-request tests
  (disabled, keychain failure, no-op impl, null endpoint).
- `packages/mobile/wallet-mobile/test/platform/metrics/` — Keychain adapter tests over an injected
  fake backend (never a real Keychain) including fail-closed delivery.
- Tests use a fake in-memory secure store, injected deterministic clocks/UUIDs, and
  `vi.stubGlobal("fetch", …)`; no test contacts a live endpoint.

## Remaining work (server-side / infra)

1. An ingestion service for `POST /anon-usage-metrics` (validate with the shared zod schema,
   dedupe on `eventId`, rate-limit by IP; no auth by design) plus IaC for `api.zk.money` /
   `api.test.zk.money` — neither host exists in `iac/` today.
2. Dashboards implementing the definitions above.
3. Optional: remote kill switch via the oxide env-registry manifest.
4. Optional server-side events where the client can't observe outcomes: paylink expiry,
   claim-from-web, authoritative funding attribution.
