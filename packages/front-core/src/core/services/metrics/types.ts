export const METRICS_SCHEMA_VERSION = 1

export const METRICS_QUEUE_STORAGE_KEY = "@obsidion/usage-metrics/queue"
export const METRICS_ENABLED_STORAGE_KEY = "@obsidion/usage-metrics/enabled"

export type MetricsEnvironment = "mainnet" | "testnet" | "sandbox"
export type MetricsPlatform = "ios" | "android" | "web"

// ── Allowlisted enums ────────────────────────────────────────────────
// Every event property is one of these closed vocabularies (or a locally
// generated UUID). Free-form strings cannot enter a metrics payload.

export const FUNDING_ROUTES = [
  "wallet_deposit",
  "manual_transfer",
  "eth_address",
  "paylink_claim",
  "incoming_transfer",
] as const
export type FundingRoute = (typeof FUNDING_ROUTES)[number]

export const PAYLINK_FLAVORS = ["direct", "email"] as const
export type PaylinkFlavor = (typeof PAYLINK_FLAVORS)[number]

export const ONBOARDING_MILESTONES = ["passkey_created", "tag_claimed"] as const
export type OnboardingMilestone = (typeof ONBOARDING_MILESTONES)[number]

/** Coarse failure buckets — never raw error messages. */
export const METRICS_FAILURE_REASONS = [
  "user_cancelled",
  "network",
  "timeout",
  "proving",
  "insufficient_funds",
  "rejected",
  "unknown",
] as const
export type MetricsFailureReason = (typeof METRICS_FAILURE_REASONS)[number]

// ── Event catalogue ──────────────────────────────────────────────────
// The complete allowlist. Adding an event means extending this union, the
// props encoder, and the wire schema — there is no generic track(name, props).

export type UsageMetricsEvent =
  | { name: "app_active" }
  | { name: "onboarding_started" }
  | { name: "onboarding_milestone"; milestone: OnboardingMilestone }
  | { name: "onboarding_completed" }
  | { name: "account_ready" }
  | { name: "funding_started" }
  | { name: "funding_route_selected"; route: FundingRoute }
  | { name: "funding_instructions_shown"; route: FundingRoute }
  // No route: a detected deposit can't be attributed to a route reliably —
  // correlate with the started flow via flowId instead.
  | { name: "funding_completed" }
  | { name: "payment_started" }
  | { name: "payment_submitted" }
  | { name: "payment_completed" }
  | { name: "payment_failed"; reason: MetricsFailureReason }
  | { name: "payment_cancelled" }
  | { name: "paylink_created"; flavor: PaylinkFlavor }
  | { name: "paylink_opened"; flavor: PaylinkFlavor }
  | { name: "paylink_claimed"; flavor: PaylinkFlavor }

export type UsageMetricsEventName = UsageMetricsEvent["name"]

export const USAGE_METRICS_EVENT_NAMES = [
  "app_active",
  "onboarding_started",
  "onboarding_milestone",
  "onboarding_completed",
  "account_ready",
  "funding_started",
  "funding_route_selected",
  "funding_instructions_shown",
  "funding_completed",
  "payment_started",
  "payment_submitted",
  "payment_completed",
  "payment_failed",
  "payment_cancelled",
  "paylink_created",
  "paylink_opened",
  "paylink_claimed",
] as const satisfies readonly UsageMetricsEventName[]

// ── Queue + wire shapes ──────────────────────────────────────────────

/** Persisted queue entry. The anonymous device id is deliberately NOT stored
 * here — it is attached at send time, so a reset can never leak the old id. */
export interface QueuedMetricsEvent {
  eventId: string
  name: UsageMetricsEventName
  props: Record<string, string>
  /** Epoch ms. */
  occurredAt: number
  sessionId: string
  flowId?: string
}

export interface UsageMetricsWireEvent {
  eventId: string
  name: UsageMetricsEventName
  /** ISO 8601. */
  occurredAt: string
  sessionId: string
  flowId?: string
  props: Record<string, string>
}

export interface UsageMetricsBatch {
  schemaVersion: typeof METRICS_SCHEMA_VERSION
  /** Pseudonymous device-level measurement id (random UUID v4) — not a user id. */
  deviceId: string
  platform: MetricsPlatform
  osMajorVersion: string
  appVersion: string
  appBuild: string
  environment: MetricsEnvironment
  events: UsageMetricsWireEvent[]
}

// ── Service interface ────────────────────────────────────────────────

export interface IUsageMetricsService {
  isEnabled(): Promise<boolean>
  /** Turning off immediately stops collection and deletes all queued events. */
  setEnabled(enabled: boolean): Promise<void>
  /** Replace the anonymous device id; clears the queue and rotates session/flow ids. */
  resetAnonymousDeviceId(): Promise<void>
  /** Fire-and-forget; must never throw or block the caller. */
  record(event: UsageMetricsEvent): void
  notifyAppForeground(): void
  notifyAppBackground(): void
  /** Attempt delivery now (respects backoff-independent forced sends from lifecycle). */
  flush(): Promise<void>
  dispose(): void
}
