import { z } from "zod"

import {
  FUNDING_ROUTES,
  METRICS_FAILURE_REASONS,
  METRICS_SCHEMA_VERSION,
  ONBOARDING_MILESTONES,
  PAYLINK_FLAVORS,
} from "./types.js"

// Wire schema for the anon-usage-metrics batch POST. `.strict()` everywhere:
// unknown properties are a validation failure, not a passthrough — the schema
// is the transport-level allowlist backing the typed event API.

const uuid = z.string().uuid()

const eventBase = {
  eventId: uuid,
  occurredAt: z.string().datetime(),
  sessionId: uuid,
  flowId: uuid.optional(),
}

const noProps = z.object({}).strict()
const routeProps = z.object({ route: z.enum(FUNDING_ROUTES) }).strict()
const flavorProps = z.object({ flavor: z.enum(PAYLINK_FLAVORS) }).strict()

const event = (name: string, props: z.ZodTypeAny) =>
  z.object({ ...eventBase, name: z.literal(name), props }).strict()

export const usageMetricsWireEventSchema = z.discriminatedUnion("name", [
  event("app_active", noProps),
  event("onboarding_started", noProps),
  event("onboarding_milestone", z.object({ milestone: z.enum(ONBOARDING_MILESTONES) }).strict()),
  event("onboarding_completed", noProps),
  event("account_ready", noProps),
  event("funding_started", noProps),
  event("funding_route_selected", routeProps),
  event("funding_instructions_shown", routeProps),
  event("funding_completed", noProps),
  event("payment_started", noProps),
  event("payment_submitted", noProps),
  event("payment_completed", noProps),
  event("payment_failed", z.object({ reason: z.enum(METRICS_FAILURE_REASONS) }).strict()),
  event("payment_cancelled", noProps),
  event("paylink_created", flavorProps),
  event("paylink_opened", flavorProps),
  event("paylink_claimed", flavorProps),
])

export const usageMetricsBatchSchema = z
  .object({
    schemaVersion: z.literal(METRICS_SCHEMA_VERSION),
    deviceId: uuid,
    platform: z.enum(["ios", "android", "web"]),
    osMajorVersion: z.string().regex(/^\d{0,3}$/),
    appVersion: z.string().max(32),
    appBuild: z.string().max(32),
    environment: z.enum(["mainnet", "testnet", "sandbox"]),
    events: z.array(usageMetricsWireEventSchema).min(1).max(50),
  })
  .strict()

export type ValidatedUsageMetricsBatch = z.infer<typeof usageMetricsBatchSchema>
